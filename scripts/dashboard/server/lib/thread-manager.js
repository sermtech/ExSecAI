import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { readAdvancedSettings, ensureDir } from '../../../core/file-ops.js';
import { ChatSessionManager } from './agent-chat.js';
import {
  createThread, readThread, listThreads, updateThread,
  appendThreadEvent, parseFencedTasks, buildTranscript, TERMINAL_STATUSES,
} from './thread-store.js';
import {
  isGitRepo, createWorktree, removeWorktree, mergeWorktree, pruneOrphanWorktrees,
} from './worktree-manager.js';
import { getThreadDiff, getThreadDiffSync } from './thread-diff-service.js';
import { emptyUsage, addUsage } from '../../../core/usage-accumulator.js';
import { emitWorkerFinished } from './worker-events.js';
import { readContextBlock, workspaceMapFor } from './agent-context.js';
import { statsLog, updateDailyCost } from '../../../core/cost-tracking.js';

const PLAN_DIRECTIVE =
  '[Planning Mode]\nProduce a numbered execution plan for the user request below. ' +
  'Do NOT run any tools or write any files. End with one sentence asking for approval.\n\n[User Request]\n';
const PLAN_TASKS_DIRECTIVE =
  '[Planning Mode - Task Breakdown]\nAnalyze the request and produce an execution plan ' +
  'broken into 2-7 independent tasks. First write a short prose rationale. Then output ' +
  'EXACTLY one fenced json block: ```json\n{"tasks":[{"title":"...","prompt":"..."}]}\n``` ' +
  'where each prompt is self-contained (executable without the other tasks\' context). ' +
  'Do NOT run any tools or write any files.\n\n[User Request]\n';
const APPROVAL_PROMPT =
  'The plan you proposed was approved. Proceed to execute it end-to-end, using whatever tools you need.';
const READ_ONLY_TOOLS = ['read', 'grep', 'find', 'ls'];
const DEFAULT_PROMPT_TIMEOUT_MIN = 10;
const DEFAULT_MAX_PARALLEL = 3;
// Bounded wait for an in-flight live-agent turn to finish before a squash-merge
// runs (M7 collision guard). On timeout the merge proceeds anyway.
const DEFAULT_MERGE_WAIT_MS = 60000;
// Statuses a thread reports to the worker-events hub (the General Manager hears them):
// it ended, or it waits on a person to review or resolve it.
const REPORTED_STATUSES = new Set(['needs_review', 'failed', 'done', 'merged', 'stopped', 'conflict']);
const NAME_MAX = 80;
const DETAIL_MAX = 160;
// Statuses where the AGENT is doing something, for the activity badge. See
// workingThreadCounts() for why this is not _slotOccupied's question.
const WORKING_STATUSES = new Set(['planning', 'running']);

/**
 * Orchestrates threads into live Pi agent sessions.
 * Local mode only (worktree mode lands in a later task).
 * The session factory is injected so the manager is testable.
 */
export class ThreadManager {
  constructor({ wsManager, projectRoot, sessionFactory = null, settingsOverride = null, busyRegistry = null, memoryDir = null }) {
    this.wsManager = wsManager;
    this.projectRoot = projectRoot;
    // Where the shared cost ledger lives (MEMORY/events.jsonl + daily_cost.json).
    // Defaults to <projectRoot>/MEMORY so completed threads feed the daily budget
    // and Analytics page. Injectable for tests.
    this.memoryDir = memoryDir || (projectRoot ? path.join(projectRoot, 'MEMORY') : null);
    /**
     * Optional shared WorkspaceBusyRegistry (M7 collision guard). When present,
     * merge() waits for the live agent to be idle, then marks the workspace
     * "merging" so the agent manager queues prompts for the merge window.
     */
    this.busyRegistry = busyRegistry;
    // Default factory: the thread's own model is the manager's `modelSpec` from
    // construction, so the FIRST session is built on it. Building on the
    // Settings default and reloading afterwards failed every thread on a stale
    // default, and ran a thread whose own model was missing on the default
    // because reloadModel's { error } answer went unread (2026-10-18). The
    // factory receives the thread so model/agent plumbing is testable and pinned.
    // A thread WORKS in its worktree/workspace but its shared tools (notify, memory,
    // tasks) read the data root -- see ChatSessionManager's `dataRoot` option.
    this.sessionFactory = sessionFactory || ((cwd, thread) => new ChatSessionManager(cwd, {
      dataRoot: this.projectRoot ?? undefined, modelSpec: thread.model || null,
    }));
    this.settingsOverride = settingsOverride;
    // threadId -> { chatManager, workspaceId, mode, unsubscribe, stepCounter, currentStep, purpose }
    this.live = new Map();
    this.onEvent = null;
    /**
     * Fires 'change' on every persisted thread event. `onEvent` is a SINGLE
     * mutable slot already owned by the threads WebSocket fan-out, so a second
     * consumer (the `workspace-activity` stream topic) cannot take it without
     * displacing the first. An emitter is the shape that admits many listeners.
     */
    this.events = new EventEmitter();
  }

  _settings() {
    return this.settingsOverride || readAdvancedSettings(this.projectRoot);
  }

  _maxParallel() {
    return this._settings().max_parallel_threads ?? DEFAULT_MAX_PARALLEL;
  }

  _ws(workspaceId) {
    const ws = this.wsManager.get(workspaceId);
    if (!ws) throw new Error('Workspace not found');
    return ws;
  }

  _emit(workspaceId, threadId, event) {
    const ws = this._ws(workspaceId);
    const stamped = appendThreadEvent(ws.directory, threadId, event);
    this.onEvent?.(workspaceId, threadId, stamped);
    // Every status transition reaches here via _setStatus, so one emit covers
    // start/finish/fail/merge without a hook per call site.
    this.events.emit('change', workspaceId);
    return stamped;
  }

  _setStatus(workspaceId, threadId, status, extra = {}) {
    const ws = this._ws(workspaceId);
    const thread = updateThread(ws.directory, threadId, { status, ...extra });
    this._emit(workspaceId, threadId, { type: 'status_changed', status });
    if (REPORTED_STATUSES.has(status)) {
      const summary = typeof thread.result?.summary === 'string' ? thread.result.summary.replace(/\s+/g, ' ').trim() : '';
      emitWorkerFinished({
        kind: 'thread', name: (thread.title || threadId).slice(0, NAME_MAX), handle: `thread/${workspaceId}/${threadId}`,
        status, detail: summary.slice(0, DETAIL_MAX),
      });
    }
  }

  /**
   * Create a thread and schedule it. Returns the persisted record immediately;
   * the session runs in the background.
   */
  async delegate(workspaceId, { prompt, title, mode = 'worktree', model = null, planFirst = true, source = 'user', parentId = null, planStyle = 'text', attemptGroup = null }) {
    const ws = this._ws(workspaceId);
    if (mode === 'worktree' && !isGitRepo(ws.directory)) {
      throw new Error('Worktree mode requires the workspace folder to be a git repository');
    }
    const thread = createThread(ws.directory, {
      title,
      prompt,
      mode,
      model: model || ws.model || null,
      agent: ws.agent || null,
      planFirst,
      source,
      parentId,
      planStyle,
      attemptGroup,
    });
    this._setStatus(workspaceId, thread.id, 'queued');
    this._schedule(workspaceId);
    return readThread(ws.directory, thread.id);
  }

  /**
   * Spawn N worktree attempts for the same prompt, each sharing an attemptGroup id.
   * Each attempt gets its own isolated worktree. The user reviews all diffs,
   * merges the winning one, and stops the rest. Only worktree mode is supported
   * (each attempt needs isolation). attempts must be an integer in [2, 4].
   * Default (attempts=1) goes through the regular delegate() path; this method
   * is only called when attempts >= 2 (the route enforces this).
   */
  async delegateAttempts(workspaceId, { prompt, title, mode, model = null, attempts, parentId = null }) {
    if (mode !== 'worktree') {
      throw new Error('delegateAttempts requires mode=worktree; each attempt needs an isolated worktree');
    }
    if (!Number.isInteger(attempts) || attempts < 2 || attempts > 4) {
      throw new Error('attempts must be an integer between 2 and 4 (inclusive)');
    }
    const groupId = 'ag-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const base = (title || prompt.split(/\r?\n/)[0].slice(0, 60).trim());
    const threads = [];
    for (let k = 1; k <= attempts; k++) {
      const t = await this.delegate(workspaceId, {
        prompt,
        title: `${base} (attempt ${k}/${attempts})`,
        mode,
        model,
        planFirst: false,
        parentId,
        attemptGroup: groupId,
      });
      threads.push(t);
    }
    return threads;
  }

  /**
   * Count active threads occupying a parallelism slot. worktreeRunning is global
   * (across all workspaces); localActive is whether this workspace already has a
   * live local thread.
   *
   * A live entry parked in needs_review or conflict KEEPS its session (so review
   * feedback can reuse it) but does NOT occupy a slot -- otherwise a queue of
   * worktree threads would deadlock the moment each finished a turn. We read the
   * thread status to distinguish "still working" from "parked for review".
   */
  _slotOccupied(entry) {
    let thread = null;
    try { thread = readThread(this._ws(entry.workspaceId).directory, this._threadIdOf(entry)); } catch {}
    const parked = thread && (thread.status === 'needs_review' || thread.status === 'conflict');
    return !parked;
  }

  _threadIdOf(entry) {
    for (const [id, e] of this.live) if (e === entry) return id;
    return null;
  }

  /**
   * How many threads are actively WORKING, per workspace id. Feeds the
   * `workspace-activity` stream topic (the Workspaces page badge).
   *
   * This is deliberately NOT `_slotOccupied`, which answers a different
   * question -- "does this hold a parallelism slot" -- and answers YES for
   * `awaiting_approval`, because such a thread still holds a live session. It is
   * not WORKING, though: it is waiting on a human, and a badge that says
   * otherwise tells the owner to go look at a workspace where nothing will
   * happen until they act. Only `planning` and `running` are the agent doing
   * something. Queued threads are excluded for the same reason (owner decision):
   * a queue is a fact about the workspace, not about an agent working in it.
   *
   * @returns {Map<string, number>} workspaceId -> count (workspaces with 0 are absent)
   */
  workingThreadCounts() {
    const counts = new Map();
    for (const [threadId, entry] of this.live) {
      let thread = null;
      try { thread = readThread(this._ws(entry.workspaceId).directory, threadId); }
      catch { continue; } // an unresolvable workspace is not activity to report
      if (!thread || !WORKING_STATUSES.has(thread.status)) continue;
      counts.set(entry.workspaceId, (counts.get(entry.workspaceId) || 0) + 1);
    }
    return counts;
  }

  _runningCounts(workspaceId) {
    let worktreeRunning = 0;
    let localActive = false;
    for (const entry of this.live.values()) {
      if (!this._slotOccupied(entry)) continue;
      if (entry.mode === 'worktree') worktreeRunning++;
      if (entry.mode === 'local' && entry.workspaceId === workspaceId) localActive = true;
    }
    return { worktreeRunning, localActive };
  }

  /**
   * Start queued threads that fit the parallelism budget. Worktree threads
   * obey the global max_parallel_threads cap; local threads serialize per
   * workspace (FIFO by createdAt, with id as a stable tiebreaker).
   */
  _schedule(workspaceId) {
    const ws = this._ws(workspaceId);
    const queued = listThreads(ws.directory)
      .filter(t => t.status === 'queued')
      .sort((a, b) => {
        const c = (a.createdAt || '').localeCompare(b.createdAt || '');
        if (c !== 0) return c;
        return (a.id || '').localeCompare(b.id || '');
      });
    for (const thread of queued) {
      // Race guard: _start sets this.live synchronously before awaiting
      // getOrCreateSession. If a prior delegate() call already registered this
      // thread in this.live (in-flight start), skip it so we don't call
      // _start (and createWorktree) a second time while the first is pending.
      if (this.live.has(thread.id)) continue;
      const { worktreeRunning, localActive } = this._runningCounts(workspaceId);
      if (thread.mode === 'worktree') {
        if (worktreeRunning < this._maxParallel()) {
          this._start(workspaceId, thread).catch(err => this._fail(workspaceId, thread.id, err));
        }
      } else {
        if (!localActive) {
          this._start(workspaceId, thread).catch(err => this._fail(workspaceId, thread.id, err));
        }
      }
    }
  }

  /**
   * Run the schedule pass for every workspace. Called when a worktree slot frees
   * (a thread completes/stops/fails/merges) so a queued worktree thread in ANOTHER
   * workspace does not starve. Worktree parallelism is a global budget, so freeing
   * a slot anywhere must let any workspace's queue advance.
   */
  _scheduleAll() {
    for (const ws of this.wsManager.list()) {
      try { this._schedule(ws.id); }
      catch (err) { console.warn('[ThreadManager] schedule pass failed for', ws.id, err.message); }
    }
  }

  _fail(workspaceId, threadId, err) {
    // Worktree cleanup is intentionally NOT done here. A failure can arrive
    // while the thread holds reviewable committed work (e.g. a requestChanges
    // turn times out on a needs_review thread). Deleting the worktree + branch
    // at that point would silently destroy the agent's output. Boot-time
    // pruneOrphanWorktrees (keeps needs_review/conflict, removes others) is the
    // safe cleanup path and runs on every server restart.
    //
    // The SESSION, unlike the worktree, holds nothing anyone can read later, so
    // it is released here rather than at boot.
    this._clearLive(threadId);

    // If the thread already reached a terminal state, a failure arriving late
    // is not an error in our control flow: skip the illegal failed-transition
    // attempt entirely and just note it at warn level.
    let thread = null;
    try { thread = readThread(this._ws(workspaceId).directory, threadId); } catch {}
    if (thread && TERMINAL_STATUSES.has(thread.status)) {
      console.warn('[ThreadManager] failure arrived after terminal state',
        threadId, `(status=${thread.status}):`, err?.message || err);
      this._scheduleAll();
      return;
    }

    console.error('[ThreadManager] thread failed:', threadId, err?.message || err);
    try {
      this._emit(workspaceId, threadId, { type: 'error', error: err?.message || String(err) });
    } catch (e) {
      console.error('[ThreadManager] failed to emit error event:', e.message);
    }
    // Real tokens were burned before the failure; log the unlogged remainder
    // (watermark-guarded, so a partially-logged thread only adds the delta).
    this._logThreadCost(workspaceId, threadId, 'failed');
    try {
      this._setStatus(workspaceId, threadId, 'failed');
    } catch (e) {
      console.error('[ThreadManager] failed to set failed status:', e.message);
    }
    this._scheduleAll();
  }

  /**
   * Begin executing a thread. Invoked fire-and-forget from _schedule, so
   * awaiting _runPrompt here is fine.
   */
  async _start(workspaceId, thread) {
    const ws = this._ws(workspaceId);
    const extras = {};
    let cwd;
    if (thread.mode === 'worktree') {
      const wt = createWorktree(ws.directory, thread.id);
      cwd = wt.path;
      extras.worktree = wt.path;
      extras.branch = wt.branch;
      extras.baseBranch = wt.baseBranch;
    } else {
      cwd = ws.directory;
    }
    // Register the live session (entry + single subscription, model applied).
    const chatManager = await this._registerLiveSession(workspaceId, thread, cwd, {
      purpose: thread.planFirst ? 'plan' : 'execute',
    });

    const ctx = this._contextPrefix(ws);
    if (thread.planFirst) {
      this._setStatus(workspaceId, thread.id, 'planning', extras);
      const directive = thread.planStyle === 'tasks' ? PLAN_TASKS_DIRECTIVE : PLAN_DIRECTIVE;
      await this._runPrompt(workspaceId, thread.id, ctx + directive + thread.prompt);
    } else {
      this._setStatus(workspaceId, thread.id, 'running', extras);
      await this._runPrompt(workspaceId, thread.id, ctx + thread.prompt);
    }
    // chatManager is registered in this.live; nothing else to return.
    void chatManager;
  }

  /**
   * Build a ChatSessionManager for a thread in `cwd` (on the thread's own model,
   * see the default sessionFactory), register the live-map entry, and attach
   * the single per-thread session subscription. Optionally seed prior conversation (CR3 continue) BEFORE the
   * first getOrCreateSession so agent-bootstrap renders it as a "Prior
   * Conversation" system block. Shared by _start and continueThread to avoid
   * duplicating the subscription wiring. Returns the chatManager.
   */
  async _registerLiveSession(workspaceId, thread, cwd, { purpose, seedTranscript = null } = {}) {
    // Factory receives the thread so the default factory can apply thread.model.
    const chatManager = this.sessionFactory(cwd, thread);
    // agent is a runtime selector; only 'pi' (ChatSessionManager) is supported today.
    const entry = {
      chatManager, workspaceId, mode: thread.mode,
      unsubscribe: null, stepCounter: 0, currentStep: null,
      purpose,
      responseText: null, // last non-empty assistant text of the running response
    };
    this.live.set(thread.id, entry);

    // A thread's conversation is OWNED BY ITS RECORD (.exsecai/threads/<id>/), so
    // the manager gets an EXTERNAL lane: no chat store is read or written. A free
    // manager otherwise created -- or RESUMED -- `<cwd>/CHAT-SESSIONS/chat-*.json`
    // in the worktree, which a merge then committed (CODE-01, 2026-10-27). Same
    // seam as the workspace agent and automation agent steps. Called BEFORE the
    // session boots so the seed lands in the system prompt.
    chatManager.seedPiTranscript(seedTranscript || []);

    // One session subscription per live thread (created here, never per-prompt).
    // _runPrompt drives turns; the handler consults entry.purpose at turn_end
    // time to branch planning vs execution.
    const session = await chatManager.getOrCreateSession();
    entry.unsubscribe = session.subscribe((event) =>
      this._handleSessionEvent(workspaceId, thread.id, entry, event));
    return chatManager;
  }

  /**
   * Revive a FINISHED thread and reply to it (CR3). The reply runs in the
   * thread's worktree (reused if it still exists; a fresh one is created when the
   * mode is worktree but the prior worktree is gone, e.g. after a merge) or the
   * workspace dir for local threads. A fresh session is seeded with the prior
   * conversation rebuilt from disk (events.jsonl + thread.prompt) via
   * buildTranscript, so continue works even with no live session (restart-safe).
   *
   * Live threads must use steer (the existing in-flight path); continue is only
   * for terminal/parked states {needs_review, merged, done, stopped, failed}.
   *
   * CONCURRENCY GUARD: cwd resolution (execFileSync calls inside isGitRepo,
   * removeWorktree, createWorktree, fs.existsSync) is fully synchronous. The
   * status flip to 'running' therefore happens BEFORE the first await, closing
   * the window where two concurrent calls could both pass the CONTINUABLE guard
   * and each create a session. A concurrent second call reads status 'running',
   * fails the guard, and gets the steer-for-live-thread error.
   *
   * The async work (session boot + prompt turn) runs fire-and-forget, mirroring
   * approve/refinePlan/steer. continueThread itself returns after the status flip
   * so the route immediately reads back a 'running' thread (same contract as those
   * commands).
   */
  async continueThread(workspaceId, threadId, text) {
    const msg = (text || '').trim();
    if (!msg) throw new Error('text is required');
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread) throw new Error('Thread not found');
    const CONTINUABLE = new Set(['needs_review', 'merged', 'done', 'stopped', 'failed']);
    if (!CONTINUABLE.has(thread.status)) {
      throw new Error('Use steer for a live thread; continue only revives a finished thread');
    }

    // --- STEP 1: resolve cwd + worktree extras (all synchronous) ---
    // Any throw here (e.g. worktree mode but not a git repo) lands BEFORE the
    // status flip, so the thread stays terminal and the route returns the error.
    const extras = {};
    let cwd;
    if (thread.worktree && fs.existsSync(thread.worktree)) {
      // Reuse the existing worktree (e.g. needs_review still has one).
      cwd = thread.worktree;
    } else if (thread.mode === 'worktree') {
      // The worktree is gone (e.g. merged). Create a fresh one from the CURRENT
      // base (the prior changes already landed -- correct for a merged thread).
      if (!isGitRepo(ws.directory)) {
        throw new Error('Worktree mode requires the workspace folder to be a git repository');
      }
      // Best-effort delete any stale exsecai/<id> branch in our namespace so
      // createWorktree's `worktree add -b` does not collide with a leftover branch.
      try { removeWorktree(ws.directory, threadId); } catch { /* nothing to clean */ }
      const wt = createWorktree(ws.directory, threadId);
      cwd = wt.path;
      extras.worktree = wt.path;
      extras.branch = wt.branch;
      extras.baseBranch = wt.baseBranch;
    } else {
      // Local mode: changes land directly in the workspace dir.
      cwd = ws.directory;
    }

    // --- STEP 2: claim the thread (synchronous, no await before this point) ---
    // Tear down any stale live entry (a parked needs_review may still hold one).
    this._clearLive(threadId);

    // Revive to running (terminal -> running is legal per CR3 transitions). A
    // concurrent second continueThread call now reads status 'running', fails
    // the CONTINUABLE guard above, and is rejected with the steer error.
    this._setStatus(workspaceId, threadId, 'running', extras);

    // Record the user's continue message as a steer event so the client renders
    // it as a user turn in the conversation.
    this._emit(workspaceId, threadId, { type: 'steer', text: msg });

    // --- STEP 3: async work fire-and-forget (never awaited by continueThread) ---
    // Seed the rebuilt transcript, register the live session, then run the reply
    // turn. _onTurnEnd handles running -> needs_review (git) / done on completion.
    // Workspace context.md is NOT re-injected on continue; the prior context is
    // carried in the seeded transcript. This is an accepted limit (lossy seed).
    const transcript = buildTranscript(ws.directory, threadId);
    this._registerLiveSession(workspaceId, thread, cwd, {
      purpose: 'execute',
      seedTranscript: transcript,
    })
      .then(() => this._runPrompt(workspaceId, threadId, msg))
      .catch(err => this._fail(workspaceId, threadId, err));
  }

  /**
   * Single per-thread session event handler. Translates session events into
   * persisted thread events and routes turn_end by entry.purpose ('plan' vs
   * 'execute'). Step ids and currentStep live on the live-map entry so they
   * stay consistent across steer followUp turns sharing this subscription.
   */
  _handleSessionEvent(workspaceId, threadId, entry, event) {
    try {
      const { chatManager } = entry;
      if (event.type === 'message_update' && event.assistantMessageEvent) {
        const ame = event.assistantMessageEvent;
        if (ame.type === 'text_delta') {
          const delta = ame.textDelta || ame.delta || '';
          if (delta) {
            chatManager.setCurrentStreamText(chatManager.getCurrentStreamText() + delta);
            // Ephemeral: onEvent-only, never persisted.
            this.onEvent?.(workspaceId, threadId, {
              ts: new Date().toISOString(), type: 'text_delta', delta, ephemeral: true,
            });
          }
        } else if (ame.type === 'done' && ame.message?.usage) {
          // The Pi SDK reports per-turn usage/cost on the completed assistant
          // message. Accumulate it onto the thread and emit a cost_update so the
          // client chip updates live. Fires once per turn (each 'done' event).
          const ws = this._ws(workspaceId);
          const thread = readThread(ws.directory, threadId);
          if (thread) {
            const cost = addUsage(thread.cost || emptyUsage(), ame.message.usage);
            updateThread(ws.directory, threadId, { cost });
            this._emit(workspaceId, threadId, { type: 'cost_update', cost });
          }
        }
        return;
      }
      if (event.type === 'tool_execution_start') {
        const tool = event.toolName || 'unknown';
        const stepId = `s-${entry.stepCounter++}`;
        entry.currentStep = { stepId, tool };
        this._emit(workspaceId, threadId, { type: 'step_start', stepId, tool });
        return;
      }
      if (event.type === 'tool_execution_end') {
        if (entry.currentStep) {
          this._emit(workspaceId, threadId, { type: 'step_end', stepId: entry.currentStep.stepId, outcome: 'ok' });
          entry.currentStep = null;
        }
        return;
      }
      // A RESPONSE ENDS ON agent_end, NOT turn_end. Pi emits turn_end after EACH
      // model call and agent_end once at the end (the workspace agent chats have
      // followed this since 2026-09-27). Finalizing on the first turn_end stored
      // the opening line ("I'll create that file.") as the result and moved the
      // thread to review while the agent was still writing (CODE-29, 2026-10-27).
      // Each model call's text is still recorded as it ends; the plan / result is
      // the response's LAST non-empty message.
      if (event.type === 'turn_end') {
        const text = chatManager.getCurrentStreamText().trim();
        chatManager.clearCurrentStreamText();
        if (text) {
          this._emit(workspaceId, threadId, { type: 'assistant_message', text });
          entry.responseText = text;
        }
        return;
      }
      if (event.type === 'agent_end') {
        const text = entry.responseText || '';
        entry.responseText = null;
        this._onTurnEnd(workspaceId, threadId, text, { planMode: entry.purpose === 'plan' });
        return;
      }
    } catch (err) {
      console.error('[ThreadManager] event handler error:', err.message);
    }
  }

  /**
   * The thread's first-prompt context: the [Workspaces] block a workspace chat gets, then the
   * workspace context.md block (both from agent-context.js, one reader for both surfaces).
   * A thread with no data root gets no map.
   */
  _contextPrefix(ws) {
    const map = this.projectRoot ? workspaceMapFor(this.projectRoot, ws.id) : '';
    return map + readContextBlock(ws.directory);
  }

  /**
   * Drive one prompt turn through the live session. Does NOT subscribe -- the
   * per-thread subscription is created once in _start. This only: applies
   * plan-mode tool gating (keyed off entry.purpose at call time), sends the
   * prompt (with streamingBehavior:'followUp' if already streaming, so a steer
   * rides the current turn), and enforces the timeout. Resolves when the turn
   * completes (or aborts).
   */
  async _runPrompt(workspaceId, threadId, promptText) {
    const entry = this.live.get(threadId);
    if (!entry) throw new Error(`No live session for thread ${threadId}`);
    const { chatManager } = entry;
    const session = await chatManager.getOrCreateSession();

    // Gate to read-only tools while planning; restore in finally. Keyed off the
    // live entry's purpose at call time (shared subscription, no per-call flag).
    let restoreToolNames = null;
    if (entry.purpose === 'plan') {
      try {
        const prev = session.getActiveToolNames?.() ?? null;
        if (prev) {
          restoreToolNames = prev;
          session.setActiveToolsByName(prev.filter(n => READ_ONLY_TOOLS.includes(n)));
        }
      } catch (err) {
        console.warn('[ThreadManager] tool gating failed:', err.message);
      }
    }

    const promptOptions = {};
    if (session.isStreaming) promptOptions.streamingBehavior = 'followUp';

    let timeoutHandle = null;
    try {
      const timeoutMin = this._settings().chat_prompt_timeout_minutes ?? DEFAULT_PROMPT_TIMEOUT_MIN;
      const timeoutMs = timeoutMin * 60 * 1000;
      const promptPromise = session.prompt(promptText, promptOptions);
      if (timeoutMs > 0) {
        const timeoutPromise = new Promise((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new Error(`Prompt timed out after ${timeoutMin} minutes`)), timeoutMs);
        });
        try {
          await Promise.race([promptPromise, timeoutPromise]);
        } catch (err) {
          if (err.message.includes('timed out')) {
            try { session.abort(); } catch {}
          }
          throw err;
        }
      } else {
        await promptPromise;
      }
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (restoreToolNames) {
        try { session.setActiveToolsByName(restoreToolNames); }
        catch (err) { console.warn('[ThreadManager] tool restore failed:', err.message); }
      }
    }
  }

  _onTurnEnd(workspaceId, threadId, text, { planMode }) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread || TERMINAL_STATUSES.has(thread.status)) return;

    if (planMode && thread.status === 'planning') {
      // Read planStyle from the CURRENT record (thread was re-read fresh above).
      let planTasks = null;
      if (thread.planStyle === 'tasks') {
        planTasks = parseFencedTasks(text);
        if (planTasks) {
          updateThread(ws.directory, threadId, { plan: text, planTasks });
        } else {
          // Clear any stale planTasks from a prior successful plan so the UI
          // does not show an outdated task list after a failed-parse refine.
          updateThread(ws.directory, threadId, { plan: text, planTasks: null });
          this._emit(workspaceId, threadId, {
            type: 'warning',
            warning: 'Task breakdown JSON missing/invalid - showing text plan',
          });
        }
      } else {
        updateThread(ws.directory, threadId, { plan: text });
      }
      this._setStatus(workspaceId, threadId, 'awaiting_approval');
      this._emit(workspaceId, threadId, { type: 'plan_proposed', planText: text, planTasks });
      return;
    }

    if (thread.status === 'running') {
      const cwd = thread.mode === 'worktree' ? thread.worktree : ws.directory;
      // Compute and persist result before transitioning. Guard: never throw out of here.
      const result = this._computeResult(thread, ws.directory, text);
      try {
        updateThread(ws.directory, threadId, { result });
        this._emit(workspaceId, threadId, { type: 'result', ...result });
      } catch (err) {
        console.warn('[ThreadManager] result persist failed:', err.message);
      }
      if (isGitRepo(cwd)) {
        // needs_review: keep the live entry + subscription alive so future
        // review-feedback turns can reuse them. The slot still frees (a parked
        // needs_review entry no longer counts in _runningCounts), so reschedule.
        this._logThreadCost(workspaceId, threadId, 'needs_review');
        this._setStatus(workspaceId, threadId, 'needs_review');
      } else {
        this._logThreadCost(workspaceId, threadId, 'done');
        this._setStatus(workspaceId, threadId, 'done');
        this._clearLive(threadId);
      }
      this._scheduleAll();
    }
  }

  /**
   * Log a thread's not-yet-logged spend into the shared cost ledger when the
   * thread reaches a rest state (needs_review/done/failed). Feeds the daily
   * budget (updateDailyCost) and the Analytics page (statsLog -> events.jsonl,
   * aggregated by parse-events.js as type:'stats' with tokens).
   *
   * WATERMARK: thread.cost is cumulative, but threads can reach a rest state
   * repeatedly (requestChanges: needs_review -> running -> needs_review;
   * continue revives done/failed threads). Logging the cumulative total each
   * time would double-count spend. thread.costLogged persists what was already
   * logged; only the delta above it is written, then the watermark advances.
   * Skips only when NOTHING new accrued (USD and tokens): zero-cost (free)
   * models still log their token deltas so Analytics counts real usage.
   */
  _logThreadCost(workspaceId, threadId, status) {
    if (!this.memoryDir) return;
    let ws = null;
    try { ws = this._ws(workspaceId); } catch { return; }
    const thread = readThread(ws.directory, threadId);
    if (!thread || !thread.cost || !thread.cost.turns) return;
    const logged = thread.costLogged || { input: 0, output: 0, totalUsd: 0 };
    const deltaUsd = thread.cost.totalUsd - (logged.totalUsd || 0);
    const deltaIn = thread.cost.input - (logged.input || 0);
    const deltaOut = thread.cost.output - (logged.output || 0);
    if (deltaUsd <= 0 && deltaIn <= 0 && deltaOut <= 0) return;
    try {
      ensureDir(this.memoryDir); // production MEMORY/ exists; guard fresh roots
      statsLog(
        { tokens: { input: Math.max(0, deltaIn), output: Math.max(0, deltaOut) },
          cost: Math.max(0, deltaUsd), model: thread.model || undefined },
        `thread:${thread.id}`, this.memoryDir, status);
      if (deltaUsd > 0) updateDailyCost(deltaUsd, this.memoryDir).catch(() => {});
      updateThread(ws.directory, threadId, {
        costLogged: { input: thread.cost.input, output: thread.cost.output, totalUsd: thread.cost.totalUsd },
      });
    } catch (err) {
      console.warn('[ThreadManager] cost log failed for thread', threadId, '-', err.message);
    }
  }

  /**
   * Compute a result summary for an execute turn. If the agent produced assistant
   * text this turn, use that text (source 'agent'). Otherwise synthesize from the
   * diff numstat (source 'synthesized').
   *
   * The diff is computed against the SAME source the /diff endpoint uses: a
   * FRESH read of the thread record (so worktree/baseBranch are the current
   * persisted values) is passed to getThreadDiffSync (the sync twin of the /diff route's getThreadDiff), which resolves the cwd to the
   * worktree (worktree mode) or the workspace dir (local mode). Re-reading here
   * guards against a stale `thread` argument missing the worktree fields.
   *
   * Worktree mode runs git inside the same worktree the live agent session is
   * actively using, so getThreadDiff's `git add -A -N` can transiently lose to a
   * concurrent git op holding index.lock at turn_end time. The old code swallowed
   * that throw and reported files:0 even though the change was real (and /diff,
   * run later with the lock gone, showed it). We now retry briefly to ride out a
   * transient lock; only a persistent failure (e.g. non-git local workspace)
   * yields zero counts, and that case is logged rather than silently hidden.
   */
  _computeResult(thread, workspaceDir, assistantText) {
    // Re-read the record fresh so worktree/baseBranch reflect the latest persisted
    // state -- identical to what the /diff route reads (readThread then getThreadDiff).
    const fresh = readThread(workspaceDir, thread.id) || thread;
    let files = 0;
    let added = 0;
    let removed = 0;
    const RETRIES = 8;       // total attempts to ride out a transient index.lock
    const RETRY_DELAY_MS = 75; // ~600ms total budget; real lock windows are brief
    let lastErr = null;
    let gotDiff = false;
    // Synchronous sleep without pinning a CPU core. _onTurnEnd is driven from a
    // sync subscription callback, so we cannot await here; Atomics.wait blocks the
    // calling thread cooperatively for the (small, low-single-digit-ms) lock window.
    const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
    const sleep = (ms) => { Atomics.wait(sleepBuf, 0, 0, ms); };
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      try {
        const diff = getThreadDiffSync(workspaceDir, fresh);
        files = 0; added = 0; removed = 0;
        for (const f of diff.files) {
          files++;
          added += f.added || 0;
          removed += f.removed || 0;
        }
        gotDiff = true;
        break;
      } catch (err) {
        lastErr = err;
        // A locked index is the transient case worth retrying; anything else
        // (non-git workspace, missing worktree) will not recover, so stop early.
        const transient = /index\.lock|another git process/i.test(err?.message || '');
        if (!transient || attempt === RETRIES - 1) break;
        sleep(RETRY_DELAY_MS);
      }
    }
    if (!gotDiff && lastErr) {
      // Do not silently report a false zero: surface the failure at warn level so
      // a persistently broken diff is diagnosable (fail-loud, not fail-silent).
      console.warn('[ThreadManager] result diff failed for thread', thread.id, '-', lastErr.message);
    }
    const trimmed = assistantText ? assistantText.trim() : '';
    if (trimmed) {
      const summary = trimmed.length > 600 ? trimmed.slice(0, 597) + '...' : trimmed;
      return { summary, source: 'agent', files, added, removed };
    }
    const summary = files > 0
      ? `Edited ${files} file(s) (+${added} / -${removed})`
      : 'Completed with no file changes.';
    return { summary, source: 'synthesized', files, added, removed };
  }

  /** Approve a proposed plan and kick execution (fire-and-forget). */
  approve(workspaceId, threadId) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread || thread.status !== 'awaiting_approval') {
      throw new Error('Thread is not awaiting approval');
    }
    // Resuming a parked thread does not re-check max_parallel_threads; brief
    // overshoot is accepted (bounded by concurrent human review actions).
    const entry = this.live.get(threadId);
    if (entry) entry.purpose = 'execute';
    this._setStatus(workspaceId, threadId, 'running');
    this._emit(workspaceId, threadId, { type: 'plan_approved' });
    // APPROVAL_PROMPT carries no plan text; the agent relies on session history
    // (the plan it just proposed) for context.
    this._runPrompt(workspaceId, threadId, APPROVAL_PROMPT)
      .catch(err => this._fail(workspaceId, threadId, err));
  }

  /**
   * Approve a tasks-style plan: spawn one child thread per planTask and finish
   * the parent as 'done'. Children inherit the parent's mode + model, get
   * planFirst:false and parentId. delegate() is awaited sequentially; the
   * scheduler then runs them under the existing queue/cap rules (local children
   * serialize FIFO; worktree children run up to max_parallel_threads).
   */
  async approveTasks(workspaceId, threadId) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread || thread.status !== 'awaiting_approval') throw new Error('Thread is not awaiting approval');
    if (!thread.planTasks || !thread.planTasks.length) throw new Error('Thread has no task breakdown to approve');

    // Race guard: flip to running immediately so a concurrent second call fails
    // the awaiting_approval guard above. awaiting_approval -> running is a legal
    // transition; running -> done (below) and running -> failed (error path) are too.
    this._setStatus(workspaceId, threadId, 'running');
    this._emit(workspaceId, threadId, { type: 'plan_approved', tasks: thread.planTasks.length });

    const children = [];
    try {
      for (const pt of thread.planTasks) {
        const child = await this.delegate(workspaceId, {
          prompt: pt.prompt, title: pt.title, mode: thread.mode,
          model: thread.model, planFirst: false, parentId: threadId,
        });
        children.push(child);
      }
    } catch (err) {
      this._emit(workspaceId, threadId, {
        type: 'error',
        error: `task spawn failed after ${children.length} of ${thread.planTasks.length}: ${err.message}`,
      });
      this._logThreadCost(workspaceId, threadId, 'failed');
      this._setStatus(workspaceId, threadId, 'failed');
      throw err;
    }

    // The parent's live session is no longer needed: its children carry the work.
    this._clearLive(threadId);
    this._logThreadCost(workspaceId, threadId, 'done');
    this._setStatus(workspaceId, threadId, 'done');
    this._scheduleAll();
    return children;
  }

  /** Reject + revise the plan (fire-and-forget re-plan). */
  refinePlan(workspaceId, threadId, feedback) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread || thread.status !== 'awaiting_approval') {
      throw new Error('Thread is not awaiting approval');
    }
    const fb = (feedback || '').trim();
    if (!fb) throw new Error('Feedback is required to refine a plan');
    const entry = this.live.get(threadId);
    if (entry) entry.purpose = 'plan';
    this._setStatus(workspaceId, threadId, 'planning');
    this._emit(workspaceId, threadId, { type: 'plan_rejected', feedback: fb, intent: 'refine' });
    // Feedback prompt carries no original plan; the agent relies on session
    // history (the plan it proposed) for context.
    const promptText = `[Plan Feedback]\n${fb}\n\nRevise the plan. ` + PLAN_DIRECTIVE.split('[User Request]')[0];
    this._runPrompt(workspaceId, threadId, promptText)
      .catch(err => this._fail(workspaceId, threadId, err));
  }

  /** Steer a running thread with a mid-flight instruction (fire-and-forget). */
  steer(workspaceId, threadId, text) {
    const entry = this.live.get(threadId);
    if (!entry) throw new Error('Thread has no live session to steer');
    const msg = (text || '').trim();
    if (!msg) throw new Error('Steer text is required');
    this._emit(workspaceId, threadId, { type: 'steer', text: msg });
    // Do NOT change entry.purpose: a steer rides the existing turn's purpose.
    // While streaming, _runPrompt's followUp merges this into the current
    // response (single agent_end). The steer prompt carries only the instruction; the
    // agent relies on session history for context.
    // Accepted behavior: if the session is idle while status is 'running', the
    // steer turn's end legitimately completes the thread (->needs_review/done).
    this._runPrompt(workspaceId, threadId, msg)
      .catch(err => this._fail(workspaceId, threadId, err));
  }

  /** Abort a thread's live session and mark it stopped. */
  stop(workspaceId, threadId) {
    const entry = this.live.get(threadId);
    if (entry) {
      // ABORT FIRST, THEN RELEASE. The abort stops the turn that is running now;
      // `_clearLive`'s disposal is what releases the session behind it. Keeping
      // both is not redundant -- a stop is the one path where a turn is expected
      // to be in flight, and the abort is what makes the teardown immediate.
      try {
        const session = entry.chatManager.getSession();
        if (session) session.abort();
      } catch (err) {
        console.warn('[ThreadManager] abort failed:', err.message);
      }
      this._clearLive(threadId);
    }
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (thread && !TERMINAL_STATUSES.has(thread.status)) {
      this._logThreadCost(workspaceId, threadId, 'stopped');
      this._setStatus(workspaceId, threadId, 'stopped');
    }
    this._scheduleAll();
  }

  /**
   * Merge a needs_review or conflict worktree thread into its base branch.
   * - success: status merged, worktree + branch removed, live entry cleared.
   * - MERGE_CONFLICT: status conflict, live entry KEPT, error rethrown.
   * - NOTHING_TO_MERGE: the thread produced no changes; calm outcome -- status
   *   done, worktree removed, live entry cleared, no rethrow.
   * Accepting conflict status allows the user to resolve conflicts manually in
   * the workspace, commit, then call merge() again without thread.json surgery.
   */
  async merge(workspaceId, threadId) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread) throw new Error('Thread not found');
    if (thread.status !== 'needs_review' && thread.status !== 'conflict') {
      throw new Error('Thread is not awaiting review');
    }
    if (thread.mode !== 'worktree') {
      throw new Error('Only worktree threads can be merged; local threads already changed the workspace');
    }
    // M7 collision guard: wait (bounded) for any in-flight live-agent turn to
    // finish so the squash-merge never lands on half-written files, then mark
    // the workspace "merging" for the whole git critical section (the agent
    // manager queues prompts while this is set). The finally always clears it.
    if (this.busyRegistry) {
      const waitMs = this._settings().merge_wait_for_agent_ms ?? DEFAULT_MERGE_WAIT_MS;
      await this.busyRegistry.waitForAgentIdle(workspaceId, waitMs);
      this.busyRegistry.beginMerge(workspaceId);
    }
    try {
      // Snapshot the diff BEFORE mergeWorktree destroys the worktree.
      let diffSnapshot = null;
      try { diffSnapshot = await getThreadDiff(ws.directory, thread); } catch { /* best-effort */ }
      try {
        mergeWorktree(ws.directory, thread);
      } catch (err) {
        if (err.code === 'MERGE_CONFLICT') {
          this._setStatus(workspaceId, threadId, 'conflict');
          this._emit(workspaceId, threadId, { type: 'merge_conflict', error: err.message });
          throw err; // live entry KEPT for retry
        }
        if (err.code === 'NOTHING_TO_MERGE') {
          // Calm outcome: review concluded with nothing to land.
          removeWorktree(ws.directory, threadId);
          updateThread(ws.directory, threadId, { status: 'done', mergedDiff: diffSnapshot });
          this._emit(workspaceId, threadId, { type: 'status_changed', status: 'done' });
          this._emit(workspaceId, threadId, { type: 'no_changes' });
          this._clearLive(threadId);
          this._scheduleAll();
          return readThread(ws.directory, threadId);
        }
        throw err;
      }
      updateThread(ws.directory, threadId, { status: 'merged', mergedDiff: diffSnapshot });
      this._emit(workspaceId, threadId, { type: 'status_changed', status: 'merged' });
      this._emit(workspaceId, threadId, { type: 'merged', baseBranch: thread.baseBranch });
      this._clearLive(threadId);
      this._scheduleAll();
      return readThread(ws.directory, threadId);
    } finally {
      if (this.busyRegistry) this.busyRegistry.endMerge(workspaceId);
    }
  }

  /**
   * Send review feedback to a needs_review worktree thread: it goes back to
   * running and addresses the feedback, then stops (returning to needs_review).
   * Requires a live session -- if the server restarted, there is none, so we
   * fail fast rather than silently dropping the request.
   */
  requestChanges(workspaceId, threadId, feedback) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread || thread.status !== 'needs_review') {
      throw new Error('Thread is not awaiting review');
    }
    const fb = (feedback || '').trim();
    if (!fb) throw new Error('Feedback is required to request changes');
    // Resuming a parked thread does not re-check max_parallel_threads; brief
    // overshoot is accepted (bounded by concurrent human review actions).
    const entry = this.live.get(threadId);
    if (!entry) {
      throw new Error('Thread has no live session; restart is not yet supported for review feedback');
    }
    entry.purpose = 'execute';
    this._setStatus(workspaceId, threadId, 'running');
    const promptText = `[Review feedback]\n${fb}\n\nAddress this feedback, then stop.`;
    this._runPrompt(workspaceId, threadId, promptText)
      .catch(err => this._fail(workspaceId, threadId, err));
  }

  /**
   * Mark a local needs_review thread done. Local threads change the workspace
   * in place, so there is nothing to merge -- they need an explicit "Mark done"
   * to leave review. Worktree threads must go through merge() or stop() instead.
   */
  markDone(workspaceId, threadId) {
    const ws = this._ws(workspaceId);
    const thread = readThread(ws.directory, threadId);
    if (!thread || thread.status !== 'needs_review') {
      throw new Error('Thread is not awaiting review');
    }
    if (thread.mode !== 'local') {
      throw new Error('Worktree threads must be merged or stopped, not marked done');
    }
    // Snapshot the diff before transitioning to done. Local threads keep their
    // changes in the workspace; the snapshot captures what was done.
    let diffSnapshot = null;
    try { diffSnapshot = getThreadDiffSync(ws.directory, thread); } catch { /* best-effort */ }
    updateThread(ws.directory, threadId, { status: 'done', mergedDiff: diffSnapshot });
    this._emit(workspaceId, threadId, { type: 'status_changed', status: 'done' });
    this._clearLive(threadId);
    this._scheduleAll();
    return readThread(ws.directory, threadId);
  }

  /**
   * Unsubscribe, DISPOSE THE SESSION, and drop a thread's live entry (no status
   * change).
   *
   * THE DISPOSAL IS WHAT WAS MISSING, and it was missing everywhere: this class
   * contained the string "dispose" zero times, and `stop()`'s `session.abort()`
   * was the closest thing to a teardown anywhere in it. Aborting ends a TURN;
   * it does not end a session. So every thread that ever ran left its Pi session
   * and that session's extension timers alive for the dashboard's whole
   * lifetime -- the same defect `scripts/core/AGENTS.md` records against a bare
   * `session.dispose()`, one level further back.
   *
   * THIS IS THE RIGHT SEAM BECAUSE OF WHAT IT DOES NOT COVER. A thread parked in
   * `needs_review` or `conflict` deliberately KEEPS its session so review
   * feedback can reuse it, and such a thread is never dropped from `this.live`.
   * Disposing on "terminal status" would have killed those; disposing where the
   * entry is discarded cannot.
   *
   * RETURNS THE DISPOSAL PROMISE AND PRODUCTION IGNORES IT. Two of the eight
   * callers (`_fail`, `stop`) are synchronous, and `stop` is a route handler --
   * blocking a request on an SDK teardown buys nothing, because the transition it
   * follows has already happened. Returning the promise rather than dropping it
   * is what lets a test assert the disposal instead of racing it.
   *
   * @returns {Promise<void>} resolves once the session is released
   */
  _clearLive(threadId) {
    const entry = this.live.get(threadId);
    if (!entry) return Promise.resolve();
    if (entry.unsubscribe) { try { entry.unsubscribe(); } catch {} }
    this.live.delete(threadId);
    // A failed teardown must not break the transition that preceded it, but it
    // must not be silent either -- it is the difference between a leak that gets
    // noticed and one that does not.
    return Promise.resolve(entry.chatManager?.disposePiSession?.())
      .catch((err) => console.warn('[ThreadManager] session dispose failed:', err.message));
  }

  /**
   * On server boot, reconcile persisted thread state with the (empty) live map.
   * Threads that were mid-flight when the server died are interrupted; they get
   * failed/stopped with a 'server restart' reason. needs_review/conflict worktree
   * threads keep their worktrees (they hold pending work); all other worktrees in
   * a git workspace are orphans and get pruned.
   */
  recoverOnBoot(workspaceIds) {
    const INTERRUPTED = { queued: 'failed', planning: 'failed', running: 'failed', awaiting_approval: 'stopped' };
    for (const workspaceId of workspaceIds) {
      let ws;
      try { ws = this._ws(workspaceId); } catch { continue; } // unresolvable id -> skip
      const keep = new Set();
      for (const thread of listThreads(ws.directory)) {
        const next = INTERRUPTED[thread.status];
        if (next) {
          try {
            updateThread(ws.directory, thread.id, { status: next });
            appendThreadEvent(ws.directory, thread.id,
              { type: 'status_changed', status: next, reason: 'server restart' });
            // Spend accrued before the crash was persisted per-turn but never
            // reached a rest state; log the unlogged remainder (watermarked).
            this._logThreadCost(workspaceId, thread.id, next);
          } catch (err) {
            console.warn('[ThreadManager] recover failed for', thread.id, err.message);
          }
        } else if ((thread.status === 'needs_review' || thread.status === 'conflict')
                   && thread.mode === 'worktree') {
          keep.add(thread.id);
        }
      }
      if (isGitRepo(ws.directory)) pruneOrphanWorktrees(ws.directory, keep);
    }
  }
}
