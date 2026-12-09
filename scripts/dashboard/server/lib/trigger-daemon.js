/**
 * Trigger daemon -- the event-driven sibling of scheduler.js.
 *
 * The scheduler fires tasks on a CLOCK (cron/RRULE). This daemon fires tasks on
 * EVENTS. It reuses the exact same fire mechanism: write the event payload,
 * flip the task to Pending + Last Run, and spawn `node supervisor.js --task=`.
 *
 * Two source kinds (see docs/plans/2026-06-10-event-triggers-design.md):
 *   - PULL  (email): a poll loop on a timer asks the google-all local store
 *                      whether any mail arrived; only then does it ask Gmail for
 *                      matching messages (docs/plans/2026-10-26-email-trigger-local-store.md).
 *   - PUSH  (webhook): an external service POSTs to /api/triggers/hook/<token>;
 *                      the route calls fireByToken() -- no poll loop.
 *
 * Pure/testable helpers (buildEventPayload, evaluateEmailTrigger,
 * fireTriggerTask) are exported; the daemon wires them to real I/O.
 */

import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { spawn } from 'child_process';
import { parseTaskField } from '../../../core/parse-task.js';
import { atomicWrite, safeReadFile } from '../../../core/file-ops.js';
import { scanEnabledTasks, scanEnabledTasksAsync, resolveTaskPath } from '../../../core/task-scanner.js';
import { parseTriggerConfig, selectNewEvents, triggerStatePath } from '../../../core/trigger-parser.js';
import { supervisorArgv } from '../../../supervisor/roots.js';
import { pollEmail, pollStoreSeq } from '../../../core/trigger-sources/email.js';
import { registerProcess } from './process-registry.js';
import { fireTriggerTask } from '../../../core/task-fire.js';

const MAX_RESULTS = 25;

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/**
 * Build the payload written to _input/event.json and injected into the prompt.
 * `items` is the list of fresh messages (email) or the posted body (webhook).
 */
export function buildEventPayload(type, items, firedAt) {
  const messages = Array.isArray(items) ? items : [items];
  return { type, firedAt, count: messages.length, messages };
}

/**
 * Poll an email source and dedup against seenIds.
 * @returns {Promise<{fresh:Array, nextSeen:string[]}>}
 */
export async function evaluateEmailTrigger({ config, seenIds, pollSource }) {
  const messages = await pollSource(config);
  return selectNewEvents(messages, seenIds);
}

const SUMMARY_MAX = 1500;
const SUMMARY_LINE_MAX = 300;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/**
 * The one message a subscribed worker receives instead of a task run: the task
 * name, then each email's from/subject/snippet (with the count) or the webhook body.
 * Bounded to ~1500 chars; the worker can read the mailbox itself for more.
 */
export function summarizeTriggerPayload(taskName, payload) {
  const head = `[Trigger event] ${taskName}:`;
  let body;
  if (payload.type === 'email') {
    const lines = payload.messages.map((m) => clip(
      `- from ${m.from || '?'} | ${m.subject || '(no subject)'} | ${String(m.snippet || '').replace(/\s+/g, ' ').trim()}`,
      SUMMARY_LINE_MAX));
    body = `${payload.count} new email(s)\n${lines.join('\n')}`;
  } else {
    body = `webhook body ${JSON.stringify(payload.messages.length === 1 ? payload.messages[0] : payload.messages)}`;
  }
  return clip(`${head} ${body}`, SUMMARY_MAX);
}

/** True when a trigger with a timeout has been quiet (no fire) past its window. */
export function timeoutDue({ timeoutMs, armedAt, lastFired, now }) {
  if (!timeoutMs || !armedAt) return false;
  const since = Math.max(Date.parse(armedAt), lastFired ? Date.parse(lastFired) : 0);
  return now - since >= timeoutMs;
}

// ---------------------------------------------------------------------------
// Daemon
// ---------------------------------------------------------------------------

/**
 * Whether a poll may retire the messages it just handed to fire().
 *
 * Only a fire that ACTUALLY happened earns that. fire() returns { skipped }
 * when the task is already running, and advancing the watermark on a skipped
 * fire marks those messages seen forever -- they never fire again. Silent,
 * permanent message loss.
 */
export function mayAdvanceSeenIds(fireResult) {
  return !(fireResult && fireResult.skipped);
}

/**
 * @param {object} [deps] test seams, so a poll can be driven without network
 *   access or a supervisor: `pollEmailSource(config)` replaces the live Gmail
 *   search, `pollStoreSeq(config, afterSeq)` the local-store change check, and
 *   `spawnSupervisor(taskName)` the fire's spawn.
 *   `subscriptions` + `delivery` (given together, lib/trigger-subscriptions.js) turn on
 *   PASS-THROUGH: an email or webhook event for a task with an unexpired subscription
 *   whose worker is live goes to that worker as one message and spawns nothing; the
 *   trigger state advances exactly as a fire's would. A subscription whose worker is no
 *   longer live is removed and the event fires normally. Without them, every event fires.
 */
export function createTriggerDaemon(projectRoot, tasksDir, configDir, deps = {}) {
  const { subscriptions = null, delivery = null } = deps;
  if (Boolean(subscriptions) !== Boolean(delivery)) {
    throw new Error('createTriggerDaemon: subscriptions and delivery must be given together');
  }
  const entries = new Map();   // taskName -> { name, path, config, isRunning, lastFired, error, timer }
  const tokens = new Map();    // webhook token -> taskName
  let enabled = false;
  let sweepTimer = null;       // waitpoint timeout sweep
  /** Bumped by every stop(); an async reload that sees it move does not arm. */
  let stopEpoch = 0;
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);
  const memoryDir = path.join(projectRoot, 'MEMORY');

  const nowIso = () => new Date().toISOString();

  // --- dedup state persistence ---
  const statePath = (taskName) => triggerStatePath(memoryDir, taskName); // the one definition: core/trigger-parser.js
  function loadState(taskName) {
    try {
      const raw = safeReadFile(statePath(taskName));
      if (raw) return JSON.parse(raw);
    } catch { /* ignore */ }
    return { seenIds: [], lastPoll: null, lastFired: null };  // lastSeq absent = never checked the store
  }
  function saveState(taskName, state) {
    fs.mkdirSync(path.dirname(statePath(taskName)), { recursive: true });
    atomicWrite(statePath(taskName), JSON.stringify(state, null, 2));
  }

  // --- real google-all CLI runner (PULL source) ---
  function runGoogleCli(cliArgs) {
    const skillDir = path.join(projectRoot, '.pi', 'skills', 'google-all');
    const args = ['--directory', skillDir, 'run', 'python', '-X', 'utf8', 'google_cli.py', ...cliArgs];
    return new Promise((resolve, reject) => {
      const child = spawn('uv', args, { cwd: skillDir, windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('error', reject);
      child.on('close', (code) => {
        // Fail-fast: a non-zero exit is an error even if partial stdout was
        // emitted -- otherwise a crashed poll looks like a successful empty one.
        if (code !== 0) reject(new Error(`${cliArgs[0]} exited ${code}: ${(stderr || stdout).slice(0, 300)}`));
        else resolve(stdout);
      });
    });
  }

  // Poll Gmail for one config via the real CLI runner (PULL source).
  // Overridable through deps so a test can drive a poll without the network.
  const pollEmailSource = deps.pollEmailSource
    || function pollEmailSource(config) {
      return pollEmail(config, {
        runCli: ({ account, query, maxResults }) => runGoogleCli([
          'gmail-search', '--account', account, '--query', query, '--max-results', String(maxResults),
        ]),
        maxResults: MAX_RESULTS,
      });
    };
  const pollStoreChange = deps.pollStoreSeq
    || function pollStoreChange(config, afterSeq) {
      return pollStoreSeq(config, afterSeq, { runCli: runGoogleCli });
    };

  // --- supervisor spawn (shared fire tail) ---
  const spawnSupervisor = deps.spawnSupervisor || function spawnSupervisor(taskName) {
    const child = spawn('node', supervisorArgv([`--task=${taskName}`]), {
      cwd: projectRoot, stdio: 'pipe', windowsHide: true, env: { ...process.env, EXSECAI_DATA_DIR: projectRoot },
    });
    registerProcess(taskName, child);
    child.stdout.on('data', d => process.stdout.write(`[Trigger:${taskName}] ${d}`));
    child.stderr.on('data', d => process.stderr.write(`[Trigger:${taskName}] ${d}`));
    const entry = entries.get(taskName);
    if (entry) entry.isRunning = true;
    child.on('close', (code) => {
      const e = entries.get(taskName);
      if (e) e.isRunning = false;
      emitter.emit('change');
      console.log(`[Trigger] ${taskName} supervisor exited (code ${code})`);
    });
    child.on('error', (err) => {
      const e = entries.get(taskName);
      if (e) e.isRunning = false;
      console.error(`[Trigger] ${taskName} spawn error: ${err.message}`);
    });
    return child;
  };

  function dropSubscription(taskName, now) {
    subscriptions.unsubscribe(taskName, now)
      .catch((err) => console.error(`[Trigger] could not save the removal of ${taskName}'s subscription: ${err.message}`));
  }

  /**
   * Pass-through: hand the event to the task's subscribed worker. Returns the worker
   * handle when delivered, or null when the event must fire normally (no subscription,
   * or its worker is gone -- in which case the row is removed).
   */
  function deliverToSubscriber(taskName, payload) {
    if (!subscriptions) return null;
    const now = Date.now();
    const sub = subscriptions.active(taskName, now);
    if (!sub) return null;
    if (!delivery.isLive(sub.worker)) {
      console.log(`[Trigger] ${taskName}: subscribed worker ${sub.worker} is not live; subscription removed, firing normally`);
      dropSubscription(taskName, now);
      return null;
    }
    // Not awaited: a chat's delivery waits for its running turn to end. A delivery that
    // FAILS must not lose the event (the poll already marked the mail seen): ITS
    // subscription is dropped (not a newer one made meanwhile) and the event is fired
    // again -- to the newer worker if there is one, else as a task run. This runs in a
    // detached callback, so a failure here is logged as NOT run rather than thrown.
    delivery.deliver(sub.worker, summarizeTriggerPayload(taskName, payload))
      .catch((err) => {
        console.error(`[Trigger] delivery of ${taskName} to ${sub.worker} failed: ${err.message}; firing the event again`);
        if (subscriptions.active(taskName, Date.now())?.worker === sub.worker) dropSubscription(taskName, Date.now());
        try {
          const result = fire(taskName, payload);
          if (result.skipped) console.error(`[Trigger] ${taskName}: the undelivered event was NOT run (${result.skipped})`);
        } catch (fireErr) {
          console.error(`[Trigger] ${taskName}: the undelivered event was NOT run (${fireErr.message})`);
        }
      });
    return sub.worker;
  }

  // --- fire a single task with a payload ---
  function fire(taskName, payload) {
    const entry = entries.get(taskName);
    if (!entry) return { skipped: 'unknown-task' };

    // Before the already-running check: a delivery needs no supervisor slot.
    const worker = deliverToSubscriber(taskName, payload);
    let result = { delivered: worker };
    if (!worker) {
      if (entry.isRunning) return { skipped: 'already-running' };
      result = fireTriggerTask({
        taskName, taskPath: entry.path, tasksDir, payload,
        spawnFn: spawnSupervisor, now: nowIso(),
      });
      if (result.skipped) {
        console.log(`[Trigger] Skipped ${taskName}: ${result.skipped}`);
        return result;
      }
    }
    entry.lastFired = nowIso();
    // Persist lastFired as the single source of truth for the timeout window:
    // any real (non-skipped) fire of THIS task -- email poll or webhook --
    // resets its quiet clock. The waitpoint sweep does not call fire(), so
    // firing a branch task never touches the source task's lastFired.
    const state = loadState(taskName);
    state.lastFired = entry.lastFired;
    saveState(taskName, state);
    console.log(worker
      ? `[Trigger] Delivered ${taskName} to ${worker} (${payload.count} event(s)); no run spawned`
      : `[Trigger] Fired ${taskName} (${payload.count} event(s))`);
    emitter.emit('change');
    return result;
  }

  // --- poll one email task ---
  async function pollEmailTask(taskName) {
    const entry = entries.get(taskName);
    if (!entry || entry.config.type !== 'email') return;
    if (entry.isRunning) return;
    try {
      const state = loadState(taskName);
      // The store is the change detector: no mail stored after lastSeq and no
      // recheck owed means the live query cannot have anything new, so skip it.
      // A state with no lastSeq (armed before the store) reads from 0 and so
      // looks live once. A store error throws to the catch below -- never a
      // silent fallback to live polling.
      const change = await pollStoreChange(entry.config, state.lastSeq ?? 0);
      if (change.count === 0 && !state.recheck) {
        state.lastPoll = nowIso();
        saveState(taskName, state);
        entry.error = null;
        return;
      }
      const { fresh, nextSeen } = await evaluateEmailTrigger({
        config: entry.config,
        seenIds: state.seenIds,
        pollSource: pollEmailSource,
      });
      state.lastPoll = nowIso();
      // Only advance seenIds when the fire ACTUALLY happened. fire() returns
      // { skipped } when the task is already running -- and it can be, because
      // evaluateEmailTrigger above is awaited, so the task may start between
      // this function's isRunning check and the fire. Committing nextSeen on a
      // skipped fire marks those messages seen forever and they never fire
      // again: silent, permanent message loss.
      let advanceSeen = true;
      if (fresh.length > 0) {
        // fire() persists lastFired itself (single source of truth). Re-load
        // state afterward so we don't overwrite that write with our stale copy.
        const result = fire(taskName, buildEventPayload('email', fresh, nowIso()));
        if (result && result.skipped) {
          advanceSeen = false;
          console.log(
            `[Trigger] ${taskName}: holding ${fresh.length} event(s) unseen (${result.skipped})`,
          );
        } else {
          const fresh2 = loadState(taskName);
          state.lastFired = fresh2.lastFired;
          state.armedAt = fresh2.armedAt;
        }
      }
      if (advanceSeen) { // see mayAdvanceSeenIds
        state.seenIds = nextSeen;
        // lastSeq and recheck advance WITH seenIds: a skipped fire that moved
        // lastSeq would make the next poll see no change and never re-present
        // the held message. max(): deleting the newest row lowers max_seq.
        state.lastSeq = Math.max(state.lastSeq ?? 0, change.maxSeq);
        // One more live look on the next poll after any arrival: Gmail's search
        // index can lag a just-arrived message, whose seq is now consumed.
        state.recheck = change.count > 0;
      }
      saveState(taskName, state);
      entry.error = null;
    } catch (err) {
      entry.error = err.message;
      console.error(`[Trigger] Poll failed for ${taskName}: ${err.message}`);
    }
  }

  // --- registration ---
  function registerTask(taskName, taskPath, content) {
    let config;
    try {
      config = parseTriggerConfig(content);
    } catch (err) {
      entries.set(taskName, { name: taskName, path: taskPath, config: null, isRunning: false, error: err.message });
      console.warn(`[Trigger] ${taskName} has an invalid trigger: ${err.message}`);
      return;
    }
    if (!config) return;

    // Status: Paused (or Cancelled) is the arming switch for a trigger task.
    // Register an inert entry so the UI still sees it (visibility-first, exactly
    // like scheduler.js's Paused/Cancelled handling), but do NOT start any email
    // poll timer and do NOT register the webhook token -- a paused trigger must
    // never fire. The timeout sweep also skips paused entries. The user re-arms
    // by flipping Status back to Pending (the dashboard taskWatcher reloadAll's
    // on the file edit; or POST /api/triggers/reload).
    const status = parseTaskField(content, 'Status');
    if (status === 'Paused' || status === 'Cancelled') {
      entries.set(taskName, { name: taskName, path: taskPath, config, isRunning: false, lastFired: null, error: null, timer: null, paused: true });
      console.log(`[Trigger] Registered (paused): ${taskName} | Status: ${status}`);
      return;
    }

    const entry = { name: taskName, path: taskPath, config, isRunning: false, lastFired: null, error: null, timer: null };
    entries.set(taskName, entry);

    // Arm the waitpoint clock once. armedAt is the anchor from which a
    // Trigger Timeout window is measured (max of armedAt and lastFired); persist
    // it now so it survives a daemon restart. Loaded-then-saved so we never
    // reset the clock on a reload of an already-armed trigger.
    const initState = loadState(taskName);
    if (!initState.armedAt) {
      initState.armedAt = nowIso();
      saveState(taskName, initState);
    }
    const armedAt = initState.armedAt;
    // Seed in-memory lastFired from persisted state so getStatus() shows the
    // correct value after a daemon restart (before any in-process fire() call).
    entry.lastFired = initState.lastFired || null;

    if (config.type === 'email') {
      // Prime seen-ids on first run so a fresh trigger doesn't fire on the
      // entire existing backlog -- only on mail that arrives after arming.
      const state = loadState(taskName);
      if (!state.lastPoll) {
        // Store first, then the live query: mail arriving between the two is
        // primed as seen, and its seq (> lastSeq) only causes one harmless look.
        pollStoreChange(config, 0)
          .then(async ({ maxSeq }) => {
            const { nextSeen } = selectNewEvents(await pollEmailSource(config), []);
            // Preserve armedAt: the priming callback rewrites the whole state
            // object, so re-include the arm anchor or the timeout clock resets.
            saveState(taskName, { seenIds: nextSeen, lastSeq: maxSeq, lastPoll: nowIso(), lastFired: null, armedAt });
            console.log(`[Trigger] Armed email trigger ${taskName} (primed ${nextSeen.length} existing ids, store seq ${maxSeq})`);
          })
          .catch(err => { entry.error = err.message; console.warn(`[Trigger] Could not prime ${taskName}: ${err.message}`); });
      }
      entry.timer = setInterval(() => { pollEmailTask(taskName); }, config.pollMs);
      if (entry.timer.unref) entry.timer.unref();
      console.log(`[Trigger] Registered email trigger: ${taskName} | poll ${Math.round(config.pollMs / 1000)}s`);
    } else if (config.type === 'webhook') {
      tokens.set(config.token, taskName);
      console.log(`[Trigger] Registered webhook trigger: ${taskName} | POST /api/triggers/hook/${config.token}`);
    }
  }

  // --- public API ---
  function start() {
    if (enabled) return;
    enabled = true;
    if (!fs.existsSync(tasksDir)) {
      console.log('[Trigger] Tasks directory not found, nothing to register');
      return;
    }
    arm(scanEnabledTasks(tasksDir, configDir));
  }

  // Register the given tasks' triggers and start the waitpoint sweep.
  function arm(tasks) {
    for (const task of tasks) {
      try {
        if (!parseTaskField(task.content, 'Trigger')) continue;
        registerTask(task.name, task.path, task.content);
      } catch (err) {
        console.error(`[Trigger] Error registering ${task.name}: ${err.message}`);
      }
    }
    const n = entries.size;
    console.log(`[Trigger] Daemon started with ${n} trigger task(s)`);

    // Waitpoint sweep: once a minute, fire the On Timeout branch of any trigger
    // that has been quiet past its window, then re-arm it (at most once per
    // quiet window). Runs for both email and webhook triggers.
    sweepTimer = setInterval(() => {
      const now = Date.now();
      for (const entry of entries.values()) {
        const cfg = entry.config;
        if (!cfg || !cfg.timeoutMs) continue;
        if (entry.paused) continue;   // a paused trigger's timeout window is suspended
        if (entry.isRunning) continue;
        const state = loadState(entry.name);
        if (!timeoutDue({ timeoutMs: cfg.timeoutMs, armedAt: state.armedAt, lastFired: state.lastFired, now })) continue;
        let target;
        try {
          target = resolveTaskPath(tasksDir, cfg.onTimeout);
        } catch (err) {
          entry.error = `On Timeout target invalid: ${err.message}`;
          continue;
        }
        if (!fs.existsSync(target)) { entry.error = `On Timeout task "${cfg.onTimeout}" not found`; continue; }
        const fireResult = fireTriggerTask({
          taskName: cfg.onTimeout, taskPath: target, tasksDir,
          payload: { type: 'timeout', firedAt: nowIso(), count: 1,
                     messages: [{ sourceTask: entry.name, armedAt: state.armedAt, timeoutMs: cfg.timeoutMs }] },
          spawnFn: spawnSupervisor, now: nowIso(),
        });
        if (fireResult.skipped) {
          entry.error = `On Timeout skipped (${fireResult.skipped}): ${cfg.onTimeout}`;
          console.warn(`[Trigger] Timeout branch skipped for ${entry.name}: ${fireResult.skipped}`);
          continue; // do not re-arm; retry next sweep
        }
        entry.error = null;
        state.armedAt = nowIso();
        saveState(entry.name, state);
        console.log(`[Trigger] Timeout branch fired: ${entry.name} -> ${cfg.onTimeout}`);
      }
    }, 60 * 1000);
    if (sweepTimer.unref) sweepTimer.unref();

    emitter.emit('change');
  }

  function stop() {
    stopEpoch += 1;
    enabled = false;
    if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
    for (const entry of entries.values()) {
      if (entry.timer) clearInterval(entry.timer);
    }
    entries.clear();
    tokens.clear();
    console.log('[Trigger] Daemon stopped');
    emitter.emit('change');
  }

  function reloadAll() {
    stop();
    start();
  }

  // Runtime reload without blocking the event loop: scan first (async), then swap
  // stop()+arm() in one synchronous step, so triggers are never half-registered.
  // Reloads are serialized; one requested during a run runs once after it.
  let reloading = null;
  let reloadQueued = null;
  async function reloadOnce() {
    const epoch = stopEpoch;
    const exists = await fs.promises.access(tasksDir).then(() => true, () => false);
    const tasks = exists ? await scanEnabledTasksAsync(tasksDir, configDir) : null;
    // A stop() during the scan (shutdown, or a sync reloadAll that re-armed from a
    // newer scan) wins: arming this older scan now would undo it.
    if (epoch !== stopEpoch) return;
    stop();
    enabled = true;
    if (!tasks) {
      console.log('[Trigger] Tasks directory not found, nothing to register');
      return;
    }
    arm(tasks);
  }
  function reloadAllAsync() {
    if (!reloading) {
      reloading = reloadOnce().finally(() => { reloading = null; });
      return reloading;
    }
    if (!reloadQueued) {
      reloadQueued = reloading.catch(() => {}).then(() => {
        reloadQueued = null;
        return reloadAllAsync();
      });
    }
    return reloadQueued;
  }

  /** Fire a webhook-triggered task by its token. Returns true if matched. */
  function fireByToken(token, body) {
    const taskName = tokens.get(token);
    if (!taskName) return { ok: false, reason: 'unknown-token' };
    const result = fire(taskName, buildEventPayload('webhook', body, nowIso()));
    return { ok: !result.skipped, taskName, ...(result.skipped ? { reason: result.skipped } : {}) };
  }

  function getStatus() {
    return {
      enabled,
      triggers: Array.from(entries.values()).map(e => ({
        taskName: e.name,
        type: e.config?.type || 'invalid',
        pollMs: e.config?.pollMs,
        // Never expose the full webhook token (it is the only credential on the
        // /hook endpoint) -- surface only a masked hint to identify the trigger.
        tokenHint: e.config?.type === 'webhook' ? `...${e.config.token.slice(-4)}` : undefined,
        timeoutMs: e.config?.timeoutMs,
        onTimeout: e.config?.onTimeout,
        paused: e.paused || undefined,
        isRunning: !!e.isRunning,
        lastFired: e.lastFired || undefined,
        error: e.error || undefined,
      })),
    };
  }

  /** Poll one email trigger immediately, bypassing its timer. */
  function pollNow(taskName) {
    return pollEmailTask(taskName);
  }

  /** Test/ops seam: mark a task as running without spawning a supervisor. */
  function setRunningForTest(taskName, running) {
    const entry = entries.get(taskName);
    if (entry) entry.isRunning = !!running;
  }

  /** Whether `taskName` is a registered, validly configured trigger task (paused included). */
  function hasTrigger(taskName) {
    return !!entries.get(taskName)?.config;
  }

  return { start, stop, reloadAll, reloadAllAsync, fireByToken, hasTrigger, getStatus, pollNow, setRunningForTest, events: emitter };
}
