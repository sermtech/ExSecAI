import { join } from 'path';
import fs from 'fs';
import {
  bootstrapAgentSession,
  withDeadline,
  SESSION_INIT_DEADLINE_MS,
  resolveDefaultModel,
  resolveSessionModel,
  logModelDiagnostic,
} from './agent-bootstrap.js';
import { parseModelSpec, ModelNotFoundError } from '../../../core/model-catalog.js';
import { AGENT_HARNESSES, legalHarnessesText } from '../../../core/agent-harness.js';
import { disposeAgentSession } from '../../../core/pi-sdk-adapter.js';
import { cleanupAllUploads } from './pdf-uploads.js';
import { cleanupAllBrowserSessions } from '../../../core/browser-cleanup.js';
import { atomicWrite, readJsonFile, readAdvancedSettings } from '../../../core/file-ops.js';
import { createFactoryContext } from '../../../supervisor/factory-context.js';
import { bankChatTurnCost, createSessionCostWatermark } from '../../../core/cost-tracking.js';
import { spawnSubagent as _spawnSubagent, SubagentRegistry, resolveSubagentModel } from '../../../supervisor/subagent.js';
import { createEmittingTraceLogger } from '../../../supervisor/execution-trace.js';
import * as chatStore from './chat-store.js';
import { idleRow, reduceActivity } from './chat-activity.js';
import { createActivityRecorder, isActivityEvent as isAgentActivityEvent, NO_ACTIVITY_REPORTED } from '../../../core/agent-activity.js';
import { createClaudeBackend } from './backends/claude-backend.js';
import { STOP_GRACE_MS, stopConfirmed } from './stop-turn.js';
import { writePiMcpConfig } from './backends/pi-mcp-config.js';
import { writeAppendPromptFile, renderTranscriptForSeed } from './backends/claude-seed.js';
import { loadAgentRole, renderAgentRoleBlock } from '../../../core/agent-role.js';

const MAX_HISTORY = 200;

/**
 * The checks `reloadModel` makes over an already-resolved model, in order.
 * Returns the error message, or null when the spec is usable.
 *
 * Fail fast: an EXPLICIT pick that isn't in the registry must error, NOT
 * silently fall through to default_model -- otherwise a bad/unknown spec
 * resolves to the default, looks "unchanged", and the pick vanishes. A null
 * spec is "reset to default", which correctly uses the default_model/SDK tiers
 * and so is NOT put through the registry check.
 *
 * @param {string|null} modelSpec
 * @param {{ model: any, provider: string, modelId: string, modelRegistry: any }} resolved
 * @returns {string|null}
 */
function modelResolutionError(modelSpec, { model, provider, modelId, modelRegistry }) {
  if (modelSpec && !parseModelSpec(modelSpec, modelRegistry)) {
    return `Model "${modelSpec}" not found in registry`;
  }
  if (!provider || !modelId) return 'No default model configured in settings';
  if (!model) return `Model ${provider}/${modelId} not found in registry`;
  return null;
}

/**
 * ChatSessionManager: encapsulates all mutable chat session state.
 *
 * Single active chat at a time. Messages are persisted per-chat under
 * CHAT-SESSIONS/ via chat-store. The Pi SDK session is re-created from
 * scratch for each chat; prior transcript is seeded via the system
 * prompt (see bootstrapAgentSession `seedMessages`).
 */
export class ChatSessionManager {
  /**
   * @param {string} projectRoot
   * @param {{ claudeFactory?: Function, writeMcpConfig?: Function, spawnSubagent?: Function, tools?: object[]|null,
   *           bootstrap?: Function, disposeSession?: Function, initDeadlineMs?: number, dataRoot?: string, modelSpec?: string|null,
   *           capabilityTools?: boolean, toolChat?: {workspaceId: string, chatId: string}|null, resolveModel?: Function }} [opts]
   *   Injection seams for tests (default to the real Claude backend + mcp-config
   *   writer + the real `spawnSubagent` primitive, `bootstrapAgentSession`,
   *   `disposeAgentSession`, `resolveDefaultModel` (reloadModel's registry lookup)
   *   and SESSION_INIT_DEADLINE_MS), plus `tools`: an explicit Pi
   *   tool set for this manager's sessions.
   *
   *   `tools` exists for AUTOMATION AGENT STEPS, whose access tier decides the
   *   tool set (`core/agent-access.js`). ADDITIVE AND DEFAULT-PRESERVING: absent
   *   means `undefined` reaches `bootstrapAgentSession`, which is exactly what
   *   every pre-existing caller passed, so chat, threads and councils are
   *   byte-identical. It is NOT a permission system -- it replaces only the
   *   built-in set, and `bootstrapAgentSession` spreads the shared writer tools
   *   in separately (see its own `sharedTools` note, and the captures-organizer
   *   incident it records).
   *
   *   `dataRoot`: the app's DATA root, for a chat whose `projectRoot` is somewhere
   *   else (a workspace chat works in its workspace folder, a thread in its
   *   worktree). The shared tools -- notify, memory files, tasks, app_index --
   *   read CONFIG/ and MEMORY/ from it. Absent means projectRoot IS the data root
   *   (the main chat), and no `dataRoot` key reaches the bootstrap.
   *
   *   `modelSpec`: for a `dataRoot` chat only, its own model ("provider/modelId",
   *   the chat or thread record's `model`). Such a chat never reads or writes the
   *   global `chat_model_override` -- that is the MAIN chat's pick, and writing it
   *   from a workspace would retune the main chat. Its override lives in memory;
   *   the owner of the record (workspace-agent-manager#setModel) persists it.
   *   A PINNED manager (a General chat) keeps its Pi model on its chat record
   *   instead, with `chat_model_override` as the default (see _readChatModelOverride).
   */
  constructor(projectRoot, opts = {}) {
    this.projectRoot = projectRoot;
    this._dataRoot = opts.dataRoot ?? undefined;
    this._ownModelSpec = opts.modelSpec ?? null;
    this._resolveModel = opts.resolveModel ?? resolveDefaultModel;
    this._tools = opts.tools ?? undefined;
    // `toolChat` {workspaceId, chatId}: a WORKSPACE agent chat's identity, so its
    // chat_control tool acts on that chat (workspace-agent-manager#defaultBackendFactory).
    // A main chat's identity is `_pinned` instead.
    this._toolChat = opts.toolChat ?? null;
    this._bootstrap = opts.bootstrap ?? bootstrapAgentSession;
    this._disposeSession = opts.disposeSession ?? disposeAgentSession;
    this._stopGraceMs = opts.stopGraceMs ?? STOP_GRACE_MS;
    /** Moved by every stopTurn; see the `stopGeneration` getter. */
    this._stopGen = 0;
    this._initDeadlineMs = opts.initDeadlineMs ?? SESSION_INIT_DEADLINE_MS;
    this._initPromise = null;
    // Bumped by every teardown. An init started under an older generation was
    // cancelled while in flight and must not adopt the session it produces.
    this._initGen = 0;
    this._currentStreamText = '';
    this._forceNewSession = false;
    // undefined = NOTHING QUEUED. Not null: null is a real queued value --
    // "reset to the default" -- and overloading the two dropped every queued
    // reset on the way out. See _applyPendingModel.
    this._pendingModelSpec = undefined;
    this._factoryConfig = null;
    this._factoryCtx = null;

    // --- Two warm lanes: Pi (in-process) and Claude Code (local CLI) ---
    // Each backend is an independent, persistent conversation that stays alive
    // when you switch away. `_lanes[b]` holds that backend's current chat
    // pointers + history; the live session lives in `_agentSession` (Pi) /
    // `_claude` (Claude). `_currentChatId/_currentChatMeta/_messageHistory` are
    // accessors over the ACTIVE lane (below), so existing single-lane code keeps
    // working unchanged. Switching is non-destructive (see setBackend).
    this._backendName = 'pi';
    /** The one chat this manager serves, or null for a free (workspace/thread) manager. See pinChat. */
    this._pinned = null;
    this._lanes = {
      'pi': { chatId: null, meta: null, history: [] },
      'claude-code': { chatId: null, meta: null, history: [] },
    };
    this._agentSession = null;        // Pi live session (Pi lane)
    this._claude = null;              // createClaudeBackend instance (Claude lane)
    this._claudeUnsub = null;         // backend->_emitClaude bridge unsubscribe
    this._claudeSubscribers = new Set(); // manager-level subscribers (survive rebuilds)
    // The Claude lane's RUN activity (core/agent-activity.js): recorded in
    // _emitClaude, reset by promptClaude, taken by the chat bridge when it
    // persists the run's message. The Pi lane's lives in channel-router.js; its
    // snapshot reaches getBackendExtras through setPiActivitySource.
    this._claudeActivity = null;
    this._piActivitySource = null;
    this._mcpConfigPath = null;       // cached --mcp-config path (Pi tools bridge)
    this._claudeFactory = opts.claudeFactory || createClaudeBackend;
    this._writeMcpConfig = opts.writeMcpConfig || writePiMcpConfig;
    // The app-capability tools (council, task, ralph, ...; lib/capabilities/). A CHAT
    // surface opts in -- the main chat (_getDefault) and workspace chats; threads,
    // automation steps and council seats never do (nobody there to tap Confirm).
    this._capabilityTools = opts.capabilityTools === true;

    // --- Subagent observability (chat lane) ---
    // Chat subagents are full agent sessions that can run for 15 minutes each,
    // three per turn, two levels deep. They used to run with a null trace logger
    // and a null registry, so nothing could report their progress or stop them.
    // Both are wired in _buildSubagentOptions; these hold the plumbing.
    // --- Lane activity (the `chat-activity` topic's General project rows) ---
    // One row per CHAT-SESSIONS chat that has something to report (running,
    // error, unread), moved by chat-activity.js#reduceActivity -- the same
    // rules the workspace agent chats use. Fed from both lanes: the Claude
    // bridge (_emitClaude) and the Pi channel-router broadcast
    // (reportPiLaneEvent). In memory, like the workspace rows.
    this._laneActivity = new Map();              // chatId -> non-idle row
    this._laneRunChat = { 'pi': null, 'claude-code': null }; // chat a lane's in-flight turn belongs to
    // The user message that STARTED each lane's in-flight turn (its newest user message
    // when the turn began), so a message typed during the turn is not mistaken for it.
    this._laneTurnRequest = { 'pi': null, 'claude-code': null };
    this._laneActivitySubscribers = new Set();   // manager-level, survive chat switches
    this._mainChatViewers = 0;                   // connected main-chat sockets (routes/realtime/chat.js)
    // Pi lane spend: the SDK session cost is cumulative, so each turn banks the
    // delta since the session was attached (_attachPiSessionForCost).
    this._piCost = createSessionCostWatermark();
    this._subagentSubscribers = new Set(); // manager-level, survive chat switches
    this._subagentRegistry = null;         // lazy: nothing to load until one spawns
    // The Pi session's event stream, owned HERE because the session is born and torn
    // down here (docs/plans/2026-10-16-pi-session-events.md). Listeners survive
    // session replacement; _piSessionUnsub is this manager's own handle on the live one.
    this._piSubscribers = new Set();
    this._piSessionUnsub = null;
    this._spawnSubagent = opts.spawnSubagent || _spawnSubagent;
  }

  /**
   * Register a manager-level listener for General-lane activity rows; the
   * handler receives the row after every real transition. Returns an
   * unsubscribe function.
   */
  onLaneActivity(handler) {
    this._laneActivitySubscribers.add(handler);
    return () => this._laneActivitySubscribers.delete(handler);
  }

  /** Every non-idle General-lane activity row (workspaceId 'general'). */
  getLaneActivityRows() {
    return this._laneActivity.values();
  }

  /**
   * Start with a row the pool already holds for a chat (MainChatPool#runtime): a
   * mark restored at boot, or one outliving an idle release. Emits nothing -- the
   * pool has it already; the next transition (a read) emits as usual.
   */
  seedLaneActivity(row) {
    if (row.state !== 'idle' && !this._laneActivity.has(row.chatId)) this._laneActivity.set(row.chatId, row);
  }

  /**
   * How many main-chat sockets are connected. A turn that ends on the lane
   * the main chat is SHOWING (the active backend) while one is connected is
   * idle, not unread; and a connection arriving reads the active lane's chat.
   */
  setMainChatViewers(count) {
    this._mainChatViewers = count;
    if (count > 0) this._markLaneRead(this._backendName);
  }

  /**
   * A message landed in this pinned chat with no turn behind it (an agent's question, lib/chat-kinds.js
   * agent kind `ask`): mark the chat unread unless someone is viewing it. The mark clears the ordinary way.
   */
  markUnread() {
    const lane = this._backendName;
    const chatId = this._lanes[lane].chatId;
    if (chatId) this._moveLaneRow(lane, chatId, { type: 'ask' }, { viewed: this._mainChatViewers > 0 });
  }

  /** Someone marked this pinned chat read without opening it (MainChatPool#markRead): the `read` transition a viewer causes. */
  markRead() {
    this._markLaneRead(this._backendName);
  }

  _markLaneRead(lane) {
    const chatId = this._lanes[lane].chatId;
    if (chatId) this._moveLaneRow(lane, chatId, { type: 'read' });
  }

  /**
   * Feed one lane event into its activity row. Accepts both event shapes that
   * reach here: the Claude backend's (`tool_start {tool}`, `agent_end`,
   * `error {error}`) and the Pi channel-router broadcast's (`tool_start
   * {toolName, toolInput}`, `agent_end`, `api_error {stopReason, error}`), plus
   * the internal `stopped` (abort / teardown, which emit no terminal event).
   * A turn is keyed by the chat the lane held when it STARTED, so switching
   * the lane's chat mid-turn cannot misfile its end. A lane with no chat
   * record (an external Pi lane seeded from a channel) has nothing to key a
   * row by and reports nothing.
   */
  reportLaneEvent(lane, event) {
    const running = this._laneRunChat[lane];
    this._bankLaneCost(lane, event, running ?? this._lanes[lane].chatId);
    switch (event.type) {
      case 'text_delta':
      case 'tool_start': {
        let chatId = running;
        if (!chatId) {
          chatId = this._lanes[lane].chatId;
          if (!chatId) return;
          this._laneRunChat[lane] = chatId;
          this._laneTurnRequest[lane] = this._lanes[lane].history.findLast((m) => m && m.role === 'user')?.id ?? null;
          this._moveLaneRow(lane, chatId, { type: 'start' });
        }
        if (event.type === 'tool_start') {
          this._moveLaneRow(lane, chatId, {
            type: 'tool', tool: event.tool ?? event.toolName, input: event.input ?? event.toolInput,
          });
        }
        return;
      }
      case 'agent_end': {
        if (!running) return;
        this._laneRunChat[lane] = null;
        const viewed = this._mainChatViewers > 0 && this._backendName === lane && this._lanes[lane].chatId === running;
        this._moveLaneRow(lane, running, { type: 'end' }, { viewed });
        return;
      }
      case 'error':
      case 'api_error': {
        if (!running) return;
        this._laneRunChat[lane] = null;
        // A user abort surfaces on Pi as stopReason 'aborted': a stop, not a failure.
        const next = event.stopReason === 'aborted' ? { type: 'stopped' } : { type: 'error', error: event.error };
        this._moveLaneRow(lane, running, next);
        return;
      }
      case 'stopped': {
        if (!running) return;
        this._laneRunChat[lane] = null;
        this._moveLaneRow(lane, running, { type: 'stopped' });
        return;
      }
      default:
        return; // every other stream event says nothing about activity
    }
  }

  /**
   * Bank a lane turn's spend (core/cost-tracking.js#bankChatTurnCost). Claude
   * reports it on turn_end; Pi reports nothing on the event, so its delta is
   * read from the session at turn_end AND agent_end -- a turn the channel
   * router does not broadcast (a declined interjection) is then banked with the
   * next one rather than lost. A Pi provider that reports no cost banks nothing.
   */
  _bankLaneCost(lane, event, chatId) {
    let cost = 0;
    if (lane === 'claude-code' && event.type === 'turn_end' && typeof event.cost === 'number') cost = event.cost;
    if (lane === 'pi' && (event.type === 'turn_end' || event.type === 'agent_end')) cost = this._piCost.delta();
    if (!(cost > 0)) return;
    bankChatTurnCost({ memoryDir: join(this.projectRoot, 'MEMORY'), workspaceId: 'general', chatId, harness: lane, cost })
      .catch((err) => console.error(`[Chat] banking ${lane} turn cost failed:`, err.message));
  }

  /** Take the cost baseline of a freshly created Pi session (see _piCost). */
  _attachPiSessionForCost(session) {
    this._piCost.attach(session);
  }

  _moveLaneRow(lane, chatId, event, { viewed = false } = {}) {
    const title = this._lanes[lane].chatId === chatId ? (this._lanes[lane].meta?.title ?? null) : null;
    const before = this._laneActivity.get(chatId)
      || idleRow({ workspaceId: 'general', chatId, harness: lane, title });
    const after = reduceActivity(before, event, { now: Date.now(), viewed });
    if (after === before) return;
    if (after.state === 'idle') this._laneActivity.delete(chatId);
    else this._laneActivity.set(chatId, after);
    for (const handler of this._laneActivitySubscribers) {
      try { handler(after); } catch (err) { console.warn('[Chat] lane activity handler error:', err.message); }
    }
  }

  /**
   * Register a manager-level listener for chat subagent trace events
   * (`subtask_spawn` / `subtask_activity` / `subtask_complete` / `subtask_error`).
   * Same shape and lifetime as onClaudeEvent. Returns an unsubscribe function.
   */
  onSubagentEvent(handler) {
    this._subagentSubscribers.add(handler);
    return () => this._subagentSubscribers.delete(handler);
  }

  _emitSubagent(event) {
    for (const handler of this._subagentSubscribers) {
      try { handler(event); } catch (err) { console.warn('[Chat] subagent event handler error:', err.message); }
    }
  }

  /**
   * Register a manager-level listener for the Pi session's SDK events. It hears
   * EVERY session this manager builds, so a teardown (rewind, contamination reset)
   * never leaves it on a dead one -- the 2026-10-16 incident, where the General chat
   * answered upstream and nothing reached the screen. After a teardown it receives
   * one manager-synthesized `{ type: 'session_ended' }`: reset per-run state there,
   * because a torn-down run never delivers its `agent_end`. Returns an unsubscribe.
   */
  onPiEvent(handler) {
    this._piSubscribers.add(handler);
    return () => this._piSubscribers.delete(handler);
  }

  _emitPi(event) {
    for (const handler of [...this._piSubscribers]) {
      try { handler(event); } catch (err) { console.warn('[Chat] pi event handler error:', err.message); }
    }
  }

  /**
   * The shared ledger, created once per manager. Same file the supervisor
   * writes -- deliberately, so the Memory page shows one list of subagents
   * rather than one per process. `load()` also reconciles rows abandoned by a
   * crash; `SubagentRegistry.save()` merges, so the two writers do not erase
   * each other.
   */
  async _getSubagentRegistry() {
    if (!this._subagentRegistry) {
      const reg = new SubagentRegistry(join(this._dataRoot ?? this.projectRoot, 'MEMORY', 'subagent-registry.json'));
      await reg.load();
      this._subagentRegistry = reg;
    }
    return this._subagentRegistry;
  }

  /**
   * Bind this manager to ONE chat for life (the main chat pool, lib/main-chat-pool.js).
   * Its backend lane is the chat's; it never resumes, creates or re-points to another
   * chat, so a turn that ends after any chat lifecycle op can only land in its own chat.
   * The re-pointing ops (resetSession, openChat, forkAtMessage, setBackend) refuse.
   */
  pinChat(chatId) {
    const chat = chatStore.loadChat(this.projectRoot, chatId);
    if (!chat) throw new Error(`Chat not found: ${chatId}`);
    this._pinned = chat.id;
    this._backendName = chat.backend || 'pi';
    const lane = this._lanes[this._backendName];
    lane.chatId = chat.id;
    lane.meta = chat;
    lane.history = chat.messages.slice();
  }

  /** Re-read the pinned chat's metadata (title, pin, archive, Fast) after an edit made elsewhere. */
  refreshPinnedMeta() {
    if (!this._pinned) return;
    const lane = this._lanes[this._backendName];
    const onDisk = chatStore.loadChat(this.projectRoot, this._pinned);
    if (onDisk) lane.meta = onDisk;
  }

  _refuseIfPinned(op) {
    if (this._pinned) throw new Error(`${op} is not allowed on a manager pinned to chat ${this._pinned}`);
  }

  /**
   * A prompt was ACCEPTED for this chat on its lane (the owner's, routes/realtime/chat.js;
   * a delivered note, MainChatPool#deliver): the chat is running from NOW -- through its
   * preparation (memory search, location lookup, factory pipeline, session build) and
   * the Claude hand-off -- until the turn's terminal event. Same flag the first stream
   * event sets (reportLaneEvent), so isRunning, turnRequestMessageId and the activity
   * row all read it, and anything waiting for the chat to be idle (MainChatPool#deliver,
   * the chat_control queue) waits for this turn. Returns false and changes nothing when
   * a turn is already running: that turn keeps its request, and the caller must not end it.
   * @param {string} requestMessageId the user message the turn answers
   */
  beginTurn(requestMessageId) {
    const lane = this._backendName;
    if (this._laneRunChat[lane]) return false;
    const chatId = this._lanes[lane].chatId;
    if (!chatId) throw new Error(`beginTurn: the ${lane} lane has no chat`);
    this._laneRunChat[lane] = chatId;
    this._laneTurnRequest[lane] = requestMessageId;
    this._moveLaneRow(lane, chatId, { type: 'start' });
    return true;
  }

  /**
   * End a turn beginTurn started that no stream event will end: stopped while still
   * being prepared, or its dispatch threw. A no-op once that turn has ended or another
   * one runs. `event` is a reportLaneEvent terminal (`stopped`, or `error` with `error`).
   */
  endTurn(requestMessageId, event) {
    const lane = this._backendName;
    if (!this._laneRunChat[lane] || this._laneTurnRequest[lane] !== requestMessageId) return;
    this.reportLaneEvent(lane, event);
  }

  /** A turn is in flight on either lane (the pool never releases a running chat). */
  isRunning() {
    return !!(this._agentSession?.isStreaming || this._laneRunChat['pi'] || this._laneRunChat['claude-code']);
  }

  /**
   * The id of the user message that started the turn running now (null when no lane
   * reports a turn). chat_control's rewind counts back from it (routes/realtime/chat.js).
   */
  turnRequestMessageId() {
    for (const lane of Object.keys(this._laneRunChat)) {
      if (this._laneRunChat[lane]) return this._laneTurnRequest[lane];
    }
    return null;
  }

  /** Active lane record. */
  get _lane() { return this._lanes[this._backendName]; }
  // Active-lane accessors -- existing code reads/writes these transparently.
  get _currentChatId() { return this._lane.chatId; }
  set _currentChatId(v) { this._lane.chatId = v; }
  get _currentChatMeta() { return this._lane.meta; }
  set _currentChatMeta(v) { this._lane.meta = v; }
  get _messageHistory() { return this._lane.history; }
  set _messageHistory(v) { this._lane.history = v; }

  /**
   * On boot, make the active lane the persisted global backend and load its
   * most-recent chat (each lane resumes its own conversation independently).
   */
  _resumeOrCreateChat() {
    this._backendName = this._readChatBackend();
    this._ensureLaneChat(this._backendName);
  }

  /**
   * Workspace-agent seam: seed the Pi lane with an externally-owned transcript.
   * The workspace agent's source of truth is the agent-store (.exsecai/agent),
   * NOT this manager's chatStore (CHAT-SESSIONS), so it injects the rebuilt
   * transcript here. Marking the lane `external` makes _ensureLaneChat /
   * _ensureActiveChat skip the chatStore resume (which would otherwise clobber
   * this history), so getMessageHistory returns the seed and getOrCreateSession
   * seeds the Pi SDK session with it (restoring conversation context).
   *
   * Must be called BEFORE getOrCreateSession. Opt-in -- main chat / Telegram
   * never call it, so their behavior is unchanged.
   * @param {Array<{role:string, content:string}>} messages
   */
  seedPiTranscript(messages) {
    this._backendName = 'pi';
    const lane = this._lanes.pi;
    lane.external = true;
    lane.history = Array.isArray(messages)
      ? messages.map((m) => ({ role: m.role, content: m.content }))
      : [];
  }

  /**
   * Ensure a given backend's lane has a current chat loaded: resume the most
   * recent non-archived chat OF THAT BACKEND, or create a fresh one. Idempotent.
   */
  _ensureLaneChat(backend) {
    const lane = this._lanes[backend];
    // `external` lanes are seeded by the workspace agent (seedPiTranscript) and
    // must not be overwritten from chatStore.
    if (lane.chatId || lane.external) return;
    if (this._pinned) {
      throw new Error(`chat ${this._pinned} is a ${this._backendName} chat; its manager has no ${backend} lane`);
    }
    const mine = chatStore.listChats(this.projectRoot)
      .filter(c => !c.archived && (c.backend || 'pi') === backend);
    if (mine.length > 0) {
      const chat = chatStore.loadChat(this.projectRoot, mine[0].id);
      if (chat) {
        lane.chatId = chat.id;
        lane.meta = chat;
        lane.history = chat.messages.slice();
        return;
      }
    }
    const fresh = chatStore.createChat(this.projectRoot, { backend });
    lane.chatId = fresh.id;
    lane.meta = fresh;
    lane.history = [];
  }

  /** Ensure the ACTIVE lane has a current chat id + meta + history loaded. */
  _ensureActiveChat() {
    if (!this._currentChatId && !this._lane.external) this._resumeOrCreateChat();
  }

  /**
   * Lazily creates or returns the existing agent session.
   * First call on boot resumes the most recent on-disk chat and seeds
   * its messages into the new Pi SDK session via system prompt.
   */
  async getOrCreateSession() {
    if (this._agentSession) {
      // Drain a spec queued while the PREVIOUS turn was streaming. Every prompt comes
      // through here, so this is where "next turn" happens. Before this, the only
      // drain was at session CREATION (below), which a cached session never reaches --
      // so a queue would have swallowed the change silently, which is worse than the
      // refusal it replaced.
      await this._applyPendingModel();
      return this._agentSession;
    }
    if (this._initPromise) return this._initPromise;

    // The Pi session belongs to the PI lane (it serves web-Pi + Telegram +
    // WhatsApp), so seed it from the Pi lane's transcript regardless of which
    // lane the web UI is currently viewing.
    this._ensureLaneChat('pi');

    const gen = this._initGen;
    const disposeQuietly = (session) => Promise.resolve(this._disposeSession(session)).catch((err) => {
      console.warn('[Chat] dispose of an abandoned session failed:', err.message);
    });
    this._forceNewSession = false;
    const persistedModelSpec = this._readChatModelOverride();
    const boot = this._bootstrap(this.projectRoot, {
      sessionMode: 'create',
      logPrefix: '[Chat]',
      modelSpec: persistedModelSpec,
      seedMessages: this._lanes['pi'].history,
      agentRole: this._agentRoleBlock('pi'),
      subagentOptions: this._buildSubagentOptions(),
      // undefined for every caller but an automation agent step, which is
      // what keeps this byte-identical for chat, threads and councils.
      ...(this._tools !== undefined ? { tools: this._tools } : {}),
      ...(this._capabilityTools ? { capabilityTools: true } : {}),
      toolChatId: this._toolChat?.chatId ?? this._pinned,
      toolWorkspaceId: this._toolChat?.workspaceId ?? null,
      // memory_write scope self/project: the chat's agent, read at each call; a dataRoot chat's own folder is its project.
      toolAgentName: () => this._chatAgent('pi'),
      toolProjectDir: this._dataRoot !== undefined ? this.projectRoot : null,
      ...(this._dataRoot !== undefined ? { dataRoot: this._dataRoot } : {}),
    });

    // The bootstrap is raced against a deadline and NEVER adopted inside the
    // race: a session that arrives after the deadline is disposed, not adopted
    // (the next prompt already started a fresh attempt). Before 2026-09-29 a
    // bootstrap that hung on a busy memory index left this promise cached
    // forever, and every later message awaited it ("Preparing..." for 50+ min).
    const seconds = this._initDeadlineMs / 1000;
    const init = withDeadline(
      boot, this._initDeadlineMs, `chat session did not start within ${seconds}s`,
      { onLate: ({ session }) => { disposeQuietly(session); } },
    ).then(async ({ session }) => {
      if (gen !== this._initGen) {
        await disposeQuietly(session);
        throw new Error('chat session start was cancelled by a session reset');
      }
      this._agentSession = session;
      this._piSessionUnsub = session.subscribe((event) => this._emitPi(event));
      this._attachPiSessionForCost(session);
      if (this._pendingModelSpec !== undefined) {
        const spec = this._pendingModelSpec;
        this._pendingModelSpec = undefined;
        await this.reloadModel(spec).catch(err => {
          console.warn('[Chat] Failed to apply pending model spec:', err.message);
        });
      }
      return session;
    }).catch((err) => {
      // Only clear OUR promise: a teardown may already have replaced it.
      if (this._initPromise === init) this._initPromise = null;
      throw err;
    });
    this._initPromise = init;
    return this._initPromise;
  }

  /** The agent named on `backend`'s chat record, or null (no role, or an external lane with no record). */
  _chatAgent(backend) {
    const lane = this._lanes[backend];
    if (lane.external || !lane.chatId) return null;
    return chatStore.loadChat(this.projectRoot, lane.chatId)?.agent || null;
  }

  /**
   * The role block for `backend`'s chat (role, then the agent's MEMORY.md): its
   * record's `agent`, read FRESH from `AGENTS/<agent>/` at every session start, so an edit to the file reaches
   * existing chats and a long chat never loses its role to the capped seed. null
   * when the chat has no role or the lane is external (no chat-store record).
   * Throws when the named role file is gone or over the cap (core/agent-role.js).
   */
  _agentRoleBlock(backend) {
    const agent = this._chatAgent(backend);
    if (!agent) return null;
    const maxChars = readAdvancedSettings(this.projectRoot).agent_role_max_chars;
    const { body, memory, skills } = loadAgentRole(join(this.projectRoot, 'AGENTS'), agent, { maxChars });
    return renderAgentRoleBlock(agent, body, memory, skills);
  }

  _buildSubagentOptions() {
    const projectRoot = this.projectRoot;
    const dataRoot = this._dataRoot ?? projectRoot;
    // The ledger and registry are the DATA root's: a workspace chat banked its
    // subagents' spend into <workspace>/MEMORY, where the budget never saw it.
    const memoryDir = join(dataRoot, 'MEMORY');
    const chatOutputDir = join(projectRoot, 'CHAT-SESSIONS', 'subagent-output');
    // The subagent works where this chat works; its context comes from the data root.
    const roots = { workDir: projectRoot, dataRoot };
    const getAdvSetting = (key, def) => {
      const s = readAdvancedSettings(dataRoot);
      return s[key] !== undefined ? s[key] : def;
    };
    // ONE logger per manager, not per spawn: `seq` has to increase across the
    // whole chat lane or a client merging three concurrent subagents' events
    // gets three streams all starting at 0.
    const trace = createEmittingTraceLogger('chat', (event) => this._emitSubagent(event));

    const boundSpawnFn = async (goal, context, maxSteps, explicitModel, parentModel) => {
      fs.mkdirSync(chatOutputDir, { recursive: true });
      const modelOverride = resolveSubagentModel({ explicitSpec: explicitModel, parentModel, getAdvancedSetting: getAdvSetting });
      const boundResolveModel = (overrides) => resolveSessionModel(projectRoot, '[ChatSubagent]', overrides, {}, dataRoot);
      const registry = await this._getSubagentRegistry();
      try {
        return await this._spawnSubagent(
          goal, context, chatOutputDir, 'chat', maxSteps,
          boundResolveModel, memoryDir,
          registry, getAdvSetting, trace, modelOverride,
          0, roots
        );
      } finally {
        // In a `finally` so a failed or timed-out subagent is persisted too --
        // those are exactly the rows worth having afterwards. Persisting is
        // non-critical and save() already swallows its own write errors.
        await registry.save();
      }
    };
    // The live session's model, read per spawn: a chat can switch models mid-conversation.
    const getParentModel = () => {
      const model = this._agentSession?.model;
      return model ? { provider: model.provider, id: model.id } : null;
    };
    return { env: 'chat', spawnSubagentFn: boundSpawnFn, getParentModel };
  }

  /** Returns the current session or null if not yet created. */
  getSession() {
    return this._agentSession;
  }

  /** Returns the active chat id (creating a chat if none exists yet). */
  getCurrentChatId() {
    this._ensureActiveChat();
    return this._currentChatId;
  }

  /** Returns { id, title, titleSource, parentChatId, parentMessageId, pinned }. */
  getCurrentChatMeta() {
    this._ensureActiveChat();
    const m = this._currentChatMeta;
    if (!m) return null;
    return {
      id: m.id,
      title: m.title,
      titleSource: m.titleSource,
      parentChatId: m.parentChatId,
      parentMessageId: m.parentMessageId,
      pinned: m.pinned,
      archived: m.archived,
      fastOverride: m.fastOverride ?? null,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  }

  /**
   * Set the per-chat Fast-mode override on the ACTIVE lane's current chat.
   * value: true/false to force on/off, null to inherit the global setting.
   * Persists to chat-store and updates the in-memory lane meta so the very next
   * turn reflects it. Returns the resolved override value (or null if no chat).
   */
  setFastOverride(value) {
    this._ensureActiveChat();
    const chatId = this._currentChatId;
    if (!chatId) return null;
    const updated = chatStore.setFastOverride(this.projectRoot, chatId, value);
    if (this._currentChatMeta) this._currentChatMeta.fastOverride = updated.fastOverride;
    return updated.fastOverride;
  }

  /**
   * Re-reads settings from disk and resolves the model to use.
   * @param {string|null} [modelSpec] - Optional "provider/modelId" Tier-1 override
   */
  async _resolveCurrentModel(modelSpec = null) {
    const { model, provider, modelId, modelRegistry } = await this._resolveModel(this.projectRoot, '[Chat]', modelSpec, {}, this._dataRoot ?? this.projectRoot);
    return { model, provider, modelId, modelRegistry };
  }

  /**
   * `_resolveCurrentModel`, with a configured model the registry lacks turned
   * into reloadModel's `{ error }` answer instead of a throw.
   */
  async _tryResolveModel(modelSpec) {
    try {
      return await this._resolveCurrentModel(modelSpec);
    } catch (err) {
      if (err instanceof ModelNotFoundError) return { error: err.message };
      throw err;
    }
  }

  /** Returns true if the session's current model differs from the given provider/modelId. */
  _modelChanged(provider, modelId) {
    const currentModel = this._agentSession.model;
    return !currentModel
      || currentModel.provider !== provider
      || currentModel.id !== modelId;
  }

  /**
   * Tear down the live Pi session AND release its SDK resources.
   *
   * `_teardownPiSession` drops the reference, which is everything a long-lived
   * dashboard needs -- the next turn simply builds a new session. A SUPERVISOR
   * MUST EXIT, and dropping the reference does not end the session:
   * `disposeAgentSession` is what runs `session_shutdown`, and without it
   * extension timers keep the event loop alive forever. `supervisor.js:1369`
   * carries the same call with the same comment for the same reason.
   *
   * Measured 2026-09-10: an automation agent step finished its work in 5.8s,
   * wrote its result, and the supervisor process was still alive 17 minutes
   * later.
   *
   * THE DASHBOARD CALLS THIS TOO, since 2026-09-11: `thread-manager.js#_clearLive`
   * releases a thread's session when it drops the live entry. A long-lived process
   * does not have to exit, but it does have to stop accumulating -- every thread
   * that ever ran was holding a session and its extension timers until restart.
   */
  async disposePiSession() {
    // Captured BEFORE the teardown, which nulls the field.
    const session = this._agentSession;
    await this._teardownPiSession();
    if (!session) return;
    await this._disposeSession(session);
  }

  /** Tear down ONLY the live Pi session (does not touch the Claude lane). */
  async _teardownPiSession() {
    this.reportLaneEvent('pi', { type: 'stopped' });
    // Unsubscribe BEFORE the abort: nothing the dying session emits from here on --
    // the aborted run's late turn_end included -- may reach a chat that was just
    // rewound, or be persisted into it.
    if (this._piSessionUnsub) {
      this._piSessionUnsub();
      this._piSessionUnsub = null;
    }
    if (this._agentSession) {
      logModelDiagnostic(this._agentSession.model, '[Chat] tearing down session,');
      if (this._agentSession.isStreaming) {
        try { this._agentSession.abort(); } catch (e) {
          console.warn('[Chat] abort error:', e.message);
        }
      }
    }
    this._agentSession = null;
    this._initPromise = null;
    this._initGen++;
    // undefined = NOTHING QUEUED. Not null: null is a real queued value --
    // "reset to the default" -- and overloading the two dropped every queued
    // reset on the way out. See _applyPendingModel.
    this._pendingModelSpec = undefined;
    this._factoryConfig = null;
    this._factoryCtx = null;
    this._currentStreamText = '';
    if (this.projectRoot) {
      cleanupAllUploads(this.projectRoot).catch(() => {});
    }
    cleanupAllBrowserSessions((...args) => console.log('[Chat]', ...args)).catch(() => {});
    this._emitPi({ type: 'session_ended' });
  }

  /** Tear down a specific backend's live session (Pi session or Claude child). */
  async _teardownLane(backend) {
    if (backend === 'claude-code') await this._disposeClaude();
    else await this._teardownPiSession();
  }

  /** Tear down the active lane's live session. */
  async _teardownActiveLane() {
    await this._teardownLane(this._backendName);
  }

  /**
   * "New Session": reset ONLY the active lane (its live session is torn down and
   * a fresh chat created on the SAME backend). The other lane keeps running.
   */
  async resetSession() {
    this._refuseIfPinned('resetSession');
    await this._teardownActiveLane();
    const backend = this._backendName;
    const fresh = chatStore.createChat(this.projectRoot, { backend });
    this._currentChatId = fresh.id;
    this._currentChatMeta = fresh;
    this._messageHistory = [];
    this._lane.external = false; // a fresh chatStore chat re-owns this lane
    this._forceNewSession = true;
  }

  /**
   * Reset the PI lane specifically, regardless of which lane is active. Used by
   * the Telegram/WhatsApp `/new` command -- those channels always drive the Pi
   * session, so they must reset Pi even if the web UI is currently on Claude.
   */
  async resetPiSession() {
    this._refuseIfPinned('resetPiSession');
    await this._teardownPiSession();
    const fresh = chatStore.createChat(this.projectRoot, { backend: 'pi' });
    const lane = this._lanes['pi'];
    lane.chatId = fresh.id;
    lane.meta = fresh;
    lane.history = [];
    lane.external = false; // a fresh chatStore chat re-owns this lane
    this._forceNewSession = true;
  }

  /**
   * A chat was deleted from disk. If any lane still points at it, tear down that
   * lane's session and clear its pointers so it re-initializes lazily (rather
   * than re-creating the deleted file via a stale saveChat). Returns whether the
   * Pi lane was torn down (so the caller can reset the channelRouter subscription).
   */
  async evictChat(chatId) {
    this._refuseIfPinned('evictChat');
    let piTornDown = false;
    for (const backend of Object.keys(this._lanes)) {
      const lane = this._lanes[backend];
      if (lane.chatId === chatId) {
        // Only a genuinely-live Pi session needs a channelRouter re-subscribe.
        if (backend === 'pi' && this._agentSession) piTornDown = true;
        await this._teardownLane(backend);
        lane.chatId = null;
        lane.meta = null;
        lane.history = [];
        lane.external = false;
      }
    }
    return { piTornDown };
  }

  /**
   * Open an existing chat by id. Activates that chat's backend lane (the OTHER
   * lane keeps running). If the target lane currently holds a different live
   * chat, that lane's session is torn down so it re-seeds/resumes for this chat.
   */
  async openChat(chatId) {
    this._refuseIfPinned('openChat');
    const chat = chatStore.loadChat(this.projectRoot, chatId);
    if (!chat) throw new Error(`Chat not found: ${chatId}`);
    const targetBackend = chat.backend || 'pi';
    const lane = this._lanes[targetBackend];
    if (lane.chatId && lane.chatId !== chat.id) {
      await this._teardownLane(targetBackend);
    }
    this._backendName = targetBackend;
    lane.chatId = chat.id;
    lane.meta = chat;
    lane.history = chat.messages.slice();
    lane.external = false; // a real chatStore chat re-owns this lane
    this._forceNewSession = true;
  }

  /**
   * Rewind the current chat at messageId, in place. Returns {
   *   current, rewoundPrompt, rewoundImages
   * } from chat-store. After this call the manager is aligned with the
   * truncated current chat and the session is torn down.
   */
  async rewindAtMessage(messageId) {
    this._ensureActiveChat();
    const result = chatStore.rewindChat(this.projectRoot, this._currentChatId, messageId);
    await this._realignAfterRewrite(result.current);
    return result;
  }

  /** Undo the current chat's last rewind (chatStore.undoRewind); returns the restored chat. */
  async undoRewind() {
    this._ensureActiveChat();
    const current = chatStore.undoRewind(this.projectRoot, this._currentChatId);
    await this._realignAfterRewrite(current);
    return current;
  }

  /** The chat's transcript was rewritten on disk: drop the session and re-seed from `chat`. */
  async _realignAfterRewrite(chat) {
    await this._teardownActiveLane();
    this._currentChatMeta = chat;
    this._messageHistory = chat.messages.slice();
    this._forceNewSession = true;
  }

  /**
   * Fork from messageId: creates a branch chat containing messages up to
   * and including the target, then switches the manager to it. The original
   * chat is untouched.
   */
  async forkAtMessage(messageId) {
    this._refuseIfPinned('forkAtMessage');
    this._ensureActiveChat();
    const { fork } = chatStore.forkChat(this.projectRoot, this._currentChatId, messageId);
    await this._teardownActiveLane();
    this._currentChatId = fork.id;
    this._currentChatMeta = fork;
    this._messageHistory = fork.messages.slice();
    this._forceNewSession = true;
    return fork;
  }

  /**
   * Re-reads settings and updates the session model if changed.
   * @param {string|null} [modelSpec] - Optional "provider/modelId" Tier-1 override
   * Returns { changed: boolean, provider?: string, modelId?: string, error?: string }
   */
  /**
   * Apply a model spec parked by `reloadModel` while a turn was streaming.
   *
   * Silent no-op in all three "not yet" cases -- nothing queued, no session, still
   * streaming -- because it runs on the hot path of every prompt. A spec left queued is
   * retried on the next prompt rather than dropped.
   *
   * "Nothing queued" is `undefined`, never a falsy test. `null` is a REAL queued
   * value here -- it is what a reset-to-default parks -- and while the two shared
   * a sentinel this early return silently swallowed every queued reset: the
   * override was cleared on disk and the picker said Default while the live
   * session kept answering on the old pinned model, until something tore the
   * session down. Reachable two ways: resetting mid-answer (the model picker is
   * not disabled while streaming), and an agent calling `settings_set` from
   * inside its own turn, which is the case chat-settings.js exists for.
   */
  async _applyPendingModel() {
    if (this._pendingModelSpec === undefined) return;
    if (!this._agentSession || this._agentSession.isStreaming) return;
    const spec = this._pendingModelSpec;
    this._pendingModelSpec = undefined;
    try {
      await this.reloadModel(spec);
    } catch (err) {
      // A queued model that no longer resolves must not break the prompt the user is
      // sending right now; it is already persisted, so the next session picks it up.
      console.warn(`[Chat] Queued model "${spec}" could not be applied: ${err.message}`);
    }
  }

  async reloadModel(modelSpec = null) {
    // PARK the spec: either there is no live session to retune, or one is
    // mid-turn. Both cases validate NOW and persist NOW, then hand the spec to
    // the next session build -- the session check happens before the resolve so
    // a turn that ends during it is still treated as streaming, as before.
    //
    // A RESET (null) is legal here and must not be refused. The no-session case
    // used to return 'No active session' for null, BEFORE the persist -- so the
    // stale pin survived on disk and the next connect handed it straight back
    // to the client in chat_history, which is why "reset to default" looked
    // like it did nothing even across a refresh. And no session is the state
    // the picker is used in most: before the first message, and right after
    // new_session/open_chat/rewind tear the lane down.
    //
    // A STREAMING session QUEUES rather than refuses. The caller that most wants
    // this is an agent calling `settings_set` from inside its own turn, so the
    // session is ALWAYS streaming and a refusal made the feature unusable:
    // observed live on 2026-08-03, the agent tried twice, was refused twice, and
    // fell back to editing advanced-settings.json by hand -- which writes the
    // value and never reaches the running session. Validating here rather than at
    // apply time is what refuses a bad spec NOW instead of failing invisibly a
    // turn later.
    //
    // A PINNED manager's null means "follow the default" (`chat_model_override`), so
    // that is what a reset is checked and resolved against; a free manager's null
    // falls through to default_model as before.
    const asked = modelSpec ?? (this._pinned ? this._readGlobalModelOverride() : null);
    if (!this._agentSession || this._agentSession.isStreaming) {
      const pending = await this._tryResolveModel(asked);
      if ('error' in pending) return { changed: false, error: pending.error };
      const pendingError = modelResolutionError(asked, pending);
      if (pendingError) return { changed: false, error: pendingError };
      this._pendingModelSpec = modelSpec;
      this._persistChatModelOverride(modelSpec);
      return { changed: true, pending: true, provider: pending.provider, modelId: pending.modelId };
    }

    const resolved = await this._tryResolveModel(asked);
    if ('error' in resolved) return { changed: false, error: resolved.error };
    const error = modelResolutionError(asked, resolved);
    if (error) return { changed: false, error };
    const { model, provider, modelId } = resolved;

    // Persist the override intent BEFORE the unchanged early-return. Otherwise a
    // pick (or a reset-to-null) that resolves to the SAME model the live session
    // already runs never gets written -- the bug that made the picker unable to
    // switch or clear a pin (the live override==default==big-pickle state).
    this._persistChatModelOverride(modelSpec);

    if (!this._modelChanged(provider, modelId)) return { changed: false };

    await this._agentSession.setModel(model);
    logModelDiagnostic(model, `[Chat] Model reloaded: ${provider}/${modelId},`);
    return { changed: true, provider, modelId };
  }

  /** Returns the message history array. */
  getMessageHistory() {
    this._ensureActiveChat();
    return this._messageHistory;
  }

  /** Returns the current buffered stream text. */
  getCurrentStreamText() {
    return this._currentStreamText;
  }

  /**
   * Appends a message to history, capping at MAX_HISTORY, and persists
   * to the current chat file. Throws if disk write fails (fail-fast).
   */
  appendToHistory(msg) {
    this.appendHistoryForBackend(this._backendName, msg);
  }

  /**
   * Append a message to a SPECIFIC backend's lane history, independent of which
   * lane is currently active. channelRouter/Telegram/WhatsApp (always Pi) and
   * the Claude bridge (always Claude) use this so a turn that completes after
   * the user has switched lanes still persists to the lane that produced it.
   */
  appendHistoryForBackend(backend, msg) {
    this._ensureLaneChat(backend);
    const lane = this._lanes[backend];
    lane.history.push(msg);
    if (lane.history.length > MAX_HISTORY) {
      lane.history.splice(0, lane.history.length - MAX_HISTORY);
    }
    // An `external` lane (workspace agent) is owned by the agent-store, not the
    // chatStore -- it has no chatStore chatId, so persistence belongs to its
    // owner. Skip the chatStore write rather than calling saveChat with a null id.
    if (lane.external) return;
    this._saveLane(lane);
  }

  /**
   * Persist a lane's history onto its chat AS IT IS ON DISK NOW, so a rename, pin or
   * Fast toggle made elsewhere since this manager loaded the chat is not overwritten
   * with its stale copy. A chat deleted meanwhile is not written back: the write is
   * dropped and logged (chat-store refuses it with CHAT_NOT_FOUND).
   */
  _saveLane(lane) {
    const onDisk = chatStore.loadChat(this.projectRoot, lane.chatId);
    try {
      lane.meta = chatStore.saveChat(this.projectRoot, {
        ...(onDisk || lane.meta),
        id: lane.chatId,
        messages: lane.history,
      });
    } catch (err) {
      if (err.code !== 'CHAT_NOT_FOUND') throw err;
      console.warn(`[Chat] dropped a write to deleted chat ${lane.chatId}`);
    }
  }

  /**
   * Attach a finished run's activity record (core/agent-activity.js) to the
   * assistant message that run persisted, by id, and save the chat. The id is the
   * one the caller just appended -- never "the last assistant message", which may
   * belong to an earlier run when this one persisted none.
   */
  attachActivityToMessage(backend, messageId, record) {
    const lane = this._lanes[backend];
    const msg = lane?.history.find((m) => m.id === messageId);
    if (!msg) throw new Error(`attachActivityToMessage: no message ${messageId} in the ${backend} lane`);
    msg.activity = record;
    if (lane.external) return;
    this._saveLane(lane);
  }

  /** Sets the current stream text buffer. */
  setCurrentStreamText(text) {
    this._currentStreamText = text;
  }

  /** Clears the current stream text buffer. */
  clearCurrentStreamText() {
    this._currentStreamText = '';
  }

  /** Set per-session factory config overrides. */
  setFactoryConfig(config) {
    this._factoryConfig = config;
  }

  /** Get per-session factory config (null = use system defaults). */
  getFactoryConfig() {
    return this._factoryConfig;
  }

  /**
   * Get or lazily create the factory context for this session.
   * @param {function} [emitEvent] - Optional event emitter
   * @returns {object} Factory context
   */
  getFactoryContext(emitEvent) {
    if (!this._factoryCtx) {
      this._factoryCtx = createFactoryContext(this._dataRoot ?? this.projectRoot, emitEvent || /** @type {any} */ (() => {}));
    } else if (emitEvent) {
      // Update the emitEvent callback (it may change per-prompt)
      this._factoryCtx.emitEvent = /** @type {any} */ (emitEvent);
    }
    return this._factoryCtx;
  }

  /**
   * Persist the Pi model pick. A `dataRoot` chat keeps it in memory (its record's owner
   * persists it); a PINNED manager (a General chat) writes its chat record's `model`
   * (per chat, owner 2026-10-21; null = follow `chat_model_override`); a free main
   * manager writes the global `chat_model_override`.
   */
  _persistChatModelOverride(modelSpec) {
    if (this._dataRoot !== undefined) { this._ownModelSpec = modelSpec; return; }
    if (this._pinned) { this._saveOwnModel('pi', modelSpec); return; }
    try {
      const configPath = join(this.projectRoot, 'CONFIG', 'advanced-settings.json');
      const config = readJsonFile(configPath, {});
      config.chat_model_override = modelSpec;
      atomicWrite(configPath, JSON.stringify(config, null, 2) + '\n');
    } catch (err) {
      console.warn('[Chat] Failed to persist chat model override:', err.message);
    }
  }

  /**
   * The Pi model this manager runs: a `dataRoot` chat's own; a pinned chat's OWN
   * `model`, else the global default `chat_model_override` (mirrors _readChatClaudeModel).
   */
  _readChatModelOverride() {
    if (this._dataRoot !== undefined) return this._ownModelSpec;
    const own = this._pinned ? this._lanes['pi'].meta?.model : null;
    return own || this._readGlobalModelOverride();
  }

  /** The global `chat_model_override` (CONFIG/advanced-settings.json): the General Pi default. */
  _readGlobalModelOverride() {
    const configPath = join(this.projectRoot, 'CONFIG', 'advanced-settings.json');
    return readJsonFile(configPath, {}).chat_model_override || null;
  }

  /**
   * Write the pinned chat's own `model` onto its record (null = follow the lane's
   * global default). Refuses a chat that is not on `backend`: a model name belongs
   * to one harness. Throws on a failed write -- the pick must not look applied.
   * A model the record already holds is NOT written: a save bumps `updatedAt`, which
   * moves the chat in the sidebar and makes it "active" for hours, and a new global
   * default retunes every chat that follows it (MainChatPool#setDefaultPiModel ->
   * reloadModel(null)) without anything of theirs changing.
   */
  _saveOwnModel(backend, model) {
    const lane = this._lanes[backend];
    if (lane.chatId !== this._pinned) {
      throw new Error(`chat ${this._pinned} is a ${this._backendName} chat; it has no ${backend === 'pi' ? 'Pi' : 'Claude'} model to set`);
    }
    const onDisk = chatStore.loadChat(this.projectRoot, lane.chatId);
    if (onDisk && onDisk.model === model) { lane.meta = onDisk; return; }
    lane.meta = chatStore.saveChat(this.projectRoot, {
      ...(onDisk || lane.meta),
      id: lane.chatId,
      model,
      messages: lane.history,
    });
  }

  // ===================================================================
  // Backend switching: Pi (in-process) <-> Claude Code (local CLI)
  // ===================================================================

  /** Persist a key into CONFIG/advanced-settings.json (shared global settings). */
  _persistAdvSetting(key, value) {
    try {
      const configPath = join(this.projectRoot, 'CONFIG', 'advanced-settings.json');
      const config = readJsonFile(configPath, {});
      config[key] = value;
      atomicWrite(configPath, JSON.stringify(config, null, 2) + '\n');
    } catch (err) {
      console.warn(`[Chat] Failed to persist ${key}:`, err.message);
    }
  }

  /** The default/global backend for new chats (current header toggle). */
  _readChatBackend() {
    return readAdvancedSettings(this.projectRoot).chat_backend === 'claude-code' ? 'claude-code' : 'pi';
  }

  /**
   * The Claude model this manager runs: a pinned chat's OWN `model` (per chat, owner
   * 2026-10-21), else the global default `chat_claude_model`.
   */
  _readChatClaudeModel() {
    const own = this._pinned ? this._lanes['claude-code'].meta?.model : null;
    return own || readAdvancedSettings(this.projectRoot).chat_claude_model || null;
  }

  /** Name of the backend that owns the active chat ('pi' | 'claude-code'). */
  getActiveBackendName() {
    this._ensureActiveChat();
    return this._backendName;
  }

  /** The model to show for the active backend (Claude model when in Claude mode). */
  getActiveModelOverride() {
    return this._backendName === 'claude-code'
      ? this._readChatClaudeModel()
      : this._readChatModelOverride();
  }

  /**
   * Register a manager-level listener for normalized Claude backend events.
   * Survives chat switches / child rebuilds (the bridge is re-attached in
   * ensureClaude). Returns an unsubscribe function.
   */
  onClaudeEvent(handler) {
    this._claudeSubscribers.add(handler);
    return () => this._claudeSubscribers.delete(handler);
  }

  _emitClaude(event) {
    this.reportLaneEvent('claude-code', event);
    let wrapped = null;
    if (isAgentActivityEvent(event)) {
      const reported = this._claude?.capabilities?.activity ?? NO_ACTIVITY_REPORTED;
      if (!this._claudeActivity) this._claudeActivity = createActivityRecorder({ harness: 'claude-code', reported });
      const wire = this._claudeActivity.apply(event);
      if (wire) wrapped = { type: 'activity', harness: 'claude-code', reported, event: wire };
    }
    for (const ev of wrapped ? [event, wrapped] : [event]) {
      for (const handler of this._claudeSubscribers) {
        try { handler(ev); } catch (err) { console.warn('[Chat] claude event handler error:', err.message); }
      }
    }
  }

  /** The Claude lane's running activity record, null outside a run. */
  claudeActivitySnapshot() {
    return this._claudeActivity?.snapshot() ?? null;
  }

  /** The Claude run's record filtered by `level` (core SAVE_LEVELS), then reset. */
  takeClaudeActivity(level) {
    const recorder = this._claudeActivity;
    this._claudeActivity = null;
    return recorder ? recorder.finish(level) : null;
  }

  /** Where the Pi lane's running activity snapshot comes from (the real ChannelRouter, wired in index.js). */
  setPiActivitySource(fn) {
    this._piActivitySource = fn;
  }

  /**
   * Backend/model fields appended to every chat_history payload so the client
   * renders the right control, plus `runActivity`: the ACTIVE lane's running
   * activity record (null outside a run), so every chat_history -- connect, open,
   * rewind, lane switch -- says what the run on screen has done so far.
   */
  getBackendExtras() {
    const chatBackend = this.getActiveBackendName();
    const runActivity = chatBackend === 'claude-code'
      ? this.claudeActivitySnapshot()
      : (this._piActivitySource ? this._piActivitySource() : null);
    return {
      chatBackend,
      chatClaudeModel: chatBackend === 'claude-code' ? this.getActiveModelOverride() : null,
      runActivity,
    };
  }

  /**
   * Lazily build the Claude backend for the active chat. cwd = projectRoot
   * (parity with Pi), resumes the chat's native session_id, bridges Pi tools
   * via the stdio MCP server, and persists session_id onto the chat on the
   * first turn so reopening the chat resumes it.
   */
  ensureClaude() {
    if (this._claude) return this._claude;
    this._ensureLaneChat('claude-code');
    const lane = this._lanes['claude-code'];
    if (!this._mcpConfigPath) {
      try {
        this._mcpConfigPath = this._writeMcpConfig({
          projectRoot: this.projectRoot,
          ...(this._capabilityTools ? { capabilityTools: true } : {}),
          chatId: this._pinned,
        });
      } catch (err) {
        console.warn('[Chat] Failed to write Pi MCP config (Claude runs without Pi tools):', err.message);
        this._mcpConfigPath = null;
      }
    }
    const chatId = lane.chatId;
    const sessionId = lane.meta?.claudeSessionId || null;
    // Post-rewind/fork re-seed: a lane with history but NO native session id must
    // start a FRESH Claude session seeded with the truncated transcript (native
    // --resume is all-or-nothing). A normal reopened chat has a session id and
    // resumes it, so it skips the seed. The claude-backend guard drops the append
    // file once the fresh session captures its own id.
    // Computed even when a session id IS stored: the backend guard withholds the
    // file while that id is live, so a healthy resume is unchanged -- but if the
    // CLI refuses the id (its transcript was deleted, or the project directory
    // moved and orphaned it), the backend drops the id and respawns, and this is
    // the only thing that carries the conversation across.
    // The role rides EVERY launch (rolePrompt), and leads the fresh-session
    // seed: the CLI records the system prompt at a conversation's first request
    // and reuses it on resume until a compaction, which re-renders it from this
    // launch's flags -- without the role there, a compacted chat lost it.
    const role = this._agentRoleBlock('claude-code');
    const appendSystemPromptFile = lane.history.length
      ? writeAppendPromptFile([role, renderTranscriptForSeed(lane.history)].filter(Boolean).join('\n\n'))
      : null;
    this._claude = this._claudeFactory({
      cwd: this.projectRoot,
      projectRoot: this.projectRoot,
      model: this._readChatClaudeModel(),
      sessionId,
      mcpConfigPath: this._mcpConfigPath,
      appendSystemPromptFile,
      rolePrompt: role,
      onSessionId: (sid) => this._persistClaudeSessionId(chatId, sid),
      // A refused --resume means this chat record names a conversation that no
      // longer exists. Clear it, or every later turn repeats the same failure.
      onSessionLost: () => this._persistClaudeSessionId(chatId, null),
    });
    this._claudeUnsub = this._claude.subscribe((ev) => this._emitClaude(ev));
    return this._claude;
  }

  /** Drive one Claude turn. User message is persisted by the caller (chat.js). */
  async promptClaude(text, images) {
    this._ensureLaneChat('claude-code');
    this._claudeActivity = null; // a new run starts its activity afresh
    const backend = this.ensureClaude();
    await backend.prompt({ text: text || '', images: images && images.length ? images : undefined });
  }

  /**
   * A counter every stopTurn moves. The chat socket reads it when a prompt
   * arrives and again after each slow preparation step (the screen read, the
   * factory pipeline), so a Stop pressed while the turn is still being
   * PREPARED is honoured instead of the turn starting afterwards.
   */
  get stopGeneration() {
    return this._stopGen;
  }

  /**
   * Stop the active lane's turn -- the ONE stop entry point the chat socket
   * calls, whatever the harness. Claude: the backend's interrupt (kill as its
   * own fallback); force disposes the child. Pi: abort, and
   * drop the SDK's own steering/follow-up queue, which its abort() leaves
   * intact (those messages are already in the transcript, so they are counted
   * as cancelled rather than handed back). A pi abort that does not settle in
   * the grace period, or a `force` stop, disposes the session; the next prompt
   * builds a fresh one.
   * Synchronous up to the escalation, so the caller can answer the client at
   * once: `done` settles when the stop is confirmed or the session disposed.
   * @param {{force?: boolean}} [opts]
   * @returns {{cancelled: number, done: Promise<void>}}
   */
  stopTurn({ force = false } = {}) {
    this._stopGen++;
    if (this.getActiveBackendName() === 'claude-code') {
      // The backend interrupts over stdin and kills by itself if the CLI does
      // not end the turn (claude-backend.js#interruptTurn); force skips that.
      return { cancelled: 0, done: force ? this._disposeClaude() : this.abortClaude() };
    }
    const session = this._agentSession;
    if (!session) return { cancelled: 0, done: Promise.resolve() };
    const { steering, followUp } = session.clearQueue();
    let settling;
    try { settling = Promise.resolve(session.abort()); } catch (err) { settling = Promise.reject(err); }
    const done = (async () => {
      if (!force && await stopConfirmed(settling, this._stopGraceMs)) return;
      if (!force) console.warn(`[Chat] stop not confirmed in ${this._stopGraceMs}ms; disposing the pi session`);
      // Only the session we stopped: a rewind or reset may have replaced it.
      if (this._agentSession === session) await this.disposePiSession();
    })();
    return { cancelled: steering.length + followUp.length, done };
  }

  /**
   * Stop the in-flight Claude turn (the child, its context and its session_id
   * survive an interrupt). Resolves when the CLI has ended the turn.
   */
  abortClaude() {
    const stopping = this._claude ? this._claude.abort() : Promise.resolve();
    // An aborted claude turn emits no terminal event (see claude-backend#abort).
    this.reportLaneEvent('claude-code', { type: 'stopped' });
    return stopping;
  }

  /**
   * Persist + apply a new Claude model. Respawns the child with --resume.
   *
   * A PINNED manager (a General chat, lib/main-chat-pool.js) writes the chat record's
   * `model` -- per chat, so chat X's pick never retunes chat Y; null clears it back
   * to the global default. An unpinned manager writes the global `chat_claude_model`.
   */
  async setClaudeModel(spec) {
    const model = spec || null;
    if (this._pinned) {
      this._saveOwnModel('claude-code', model);
    } else {
      this._persistAdvSetting('chat_claude_model', model);
    }
    await this.applyClaudeModel();
    return { changed: true, model };
  }

  /** Hand the live Claude child the model this chat now resolves to (respawns it on the next turn). */
  async applyClaudeModel() {
    if (this._claude) await this._claude.setModel(this._readChatClaudeModel());
  }

  /** A pinned chat's own model on its lane (Pi or Claude), null when it follows that lane's global default. */
  ownModel() {
    return this._pinned ? (this._lanes[this._backendName].meta?.model ?? null) : null;
  }

  /**
   * Switch the active backend (warm swap). The current lane keeps running; the
   * target lane is made active and resumes its own conversation. Persists the
   * global default. Returns { chatId, backend }.
   */
  async setBackend(name) {
    if (!AGENT_HARNESSES.includes(name)) {
      throw new Error(`Invalid backend: ${name} (expected ${legalHarnessesText()})`);
    }
    this._refuseIfPinned('setBackend');
    this._ensureActiveChat();
    if (name === this._backendName) {
      return { chatId: this._currentChatId, backend: name };
    }
    // WARM SWAP: do NOT tear down the current lane's live session -- it keeps
    // running. Just make the target lane active and ensure it has its own
    // conversation loaded (resumes where it left off, or a fresh chat). The
    // target lane's live session is created lazily on its next prompt (or is
    // already alive from earlier use).
    this._persistAdvSetting('chat_backend', name);
    this._backendName = name;
    this._ensureLaneChat(name);
    if (this._mainChatViewers > 0) this._markLaneRead(name);
    return { chatId: this._currentChatId, backend: name };
  }

  /** Persist the native Claude session_id onto its chat record (for --resume). */
  _persistClaudeSessionId(chatId, sid) {
    try {
      const lane = this._lanes['claude-code'];
      if (lane.chatId === chatId && lane.meta) {
        lane.meta = chatStore.saveChat(this.projectRoot, {
          ...(chatStore.loadChat(this.projectRoot, chatId) || lane.meta),
          id: chatId,
          claudeSessionId: sid,
          messages: lane.history,
        });
      } else {
        const chat = chatStore.loadChat(this.projectRoot, chatId);
        if (chat) chatStore.saveChat(this.projectRoot, { ...chat, claudeSessionId: sid });
      }
    } catch (err) {
      console.warn('[Chat] Failed to persist Claude session id:', err.message);
    }
  }

  /** Unsubscribe the bridge and dispose the Claude child (tree-kill). */
  async _disposeClaude() {
    this.reportLaneEvent('claude-code', { type: 'stopped' });
    if (this._claudeUnsub) {
      try { this._claudeUnsub(); } catch { /* noop */ }
      this._claudeUnsub = null;
    }
    if (this._claude) {
      const c = this._claude;
      this._claude = null;
      try { await c.dispose(); } catch (err) { console.warn('[Chat] Claude dispose error:', err.message); }
    }
  }
}

/**
 * How a MAIN chat's manager is built (lib/main-chat-pool.js): it is a chat surface, so
 * it gets the app-capability tools (lib/capabilities/). Exported so a test pins it --
 * losing it would silently strip every capability from the chat.
 */
export const MAIN_CHAT_MANAGER_OPTIONS = Object.freeze({ capabilityTools: true });
