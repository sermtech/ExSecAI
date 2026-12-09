import { Cron } from 'croner';
import { EventEmitter } from 'events';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { parseTaskField, updateFieldInContent } from '../../../core/parse-task.js';
import { scheduleToCron, isFrequentSchedule, parseScheduleString, isScheduleDue } from '../../../core/schedule-parser.js';
import { isRRuleSchedule, computeNextRunRRule, rruleToHumanLabel, rruleToInterval } from '../../../core/rrule-adapter.js';
import { atomicWrite, safeReadFile } from '../../../core/file-ops.js';
import { registerProcess, killProcess } from './process-registry.js';
import { scanEnabledTasks, resolveTaskPath, getTaskOutputDir } from '../../../core/task-scanner.js';
import { canFireScheduled } from '../../../core/task-eligibility.js';
import { triggerInputPath } from '../../../core/trigger-parser.js';
import { supervisorArgv } from '../../../supervisor/roots.js';
import { buildEventPayload } from './trigger-daemon.js';

// Watchdog: max runtime before a job marked isRunning is considered stuck.
// Overridable per-task via the optional `Max Runtime:` frontmatter field
// (formats: "30m", "1h", "45min", or bare integer = minutes).
const DEFAULT_MAX_RUNTIME_MS = 60 * 60 * 1000;
const WATCHDOG_INTERVAL_MS = 60 * 1000;

// `Gate: <file>` -- a script in <configDir>/gates run before a scheduled fire.
// `Gate: builtin:<name>` -- a gate that ships in the repo: scripts/gates/<name>.mjs.
const BUILTIN_GATE_PREFIX = 'builtin:';
const BUILTIN_GATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'gates');
const GATE_TIMEOUT_MS = 120 * 1000;
// Per-job gate state that must survive reloadTask (a task edit mid-gate would
// otherwise drop `gating` and let a second fire start its own gate).
const GATE_STATE_KEYS = ['gating', 'lastGateAt', 'lastGateResult', 'gateError'];
const TAIL_CHARS = 300;

/**
 * Resolve a `Gate:` value to <configDir>/gates/<name>, or `builtin:<name>` to the repo's
 * scripts/gates/<name>.mjs. Only a bare name is accepted; anything that could leave
 * that folder throws.
 */
export function resolveGatePath(configDir, name) {
  const builtin = typeof name === 'string' && name.startsWith(BUILTIN_GATE_PREFIX);
  const bare = builtin ? name.slice(BUILTIN_GATE_PREFIX.length) : name;
  if (!bare || /[\\/]/.test(bare) || bare.includes('..')) {
    throw new Error(`invalid Gate "${name}": must be a bare filename in CONFIG/gates, or builtin:<name>`);
  }
  return builtin ? path.join(BUILTIN_GATES_DIR, `${bare}.mjs`) : path.join(configDir, 'gates', bare);
}

/** [command, args] that runs a gate file, chosen by extension. */
export function gateCommand(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.js' || ext === '.mjs') return [process.execPath, [file]];
  if (ext === '.py') return ['python', ['-X', 'utf8', file]];
  throw new Error(`unsupported Gate extension "${ext}" (use .js, .mjs or .py)`);
}

/**
 * Decide what one gate run means. Mirrors trigger-daemon's realRunCli: a
 * non-zero exit is a failure even when stdout was written.
 *   exit 0, blank stdout  -> { action: 'skip' }
 *   exit 0, JSON stdout   -> { action: 'fire', payload }
 *   anything else         -> { action: 'error', message }
 */
export function classifyGateRun({ code, stdout = '', stderr = '', timedOut = false }) {
  const tail = String(stderr || stdout).trim().slice(-TAIL_CHARS);
  const suffix = tail ? `: ${tail}` : '';
  if (timedOut) return { action: 'error', message: `timed out after ${GATE_TIMEOUT_MS / 1000}s${suffix}` };
  if (code !== 0) return { action: 'error', message: `exited ${code}${suffix}` };
  if (!String(stdout).trim()) return { action: 'skip' };
  try {
    return { action: 'fire', payload: JSON.parse(stdout) };
  } catch (err) {
    return { action: 'error', message: `stdout is not JSON (${err.message}): ${String(stdout).trim().slice(0, TAIL_CHARS)}` };
  }
}

/** Run a gate process; resolves { code, stdout, stderr, timedOut }, rejects on spawn error. */
function realRunGate({ command, args, cwd, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  });
}

/** Resolves true once a spawned child is running, false if it failed to spawn. */
function childStarted(child) {
  return new Promise((resolve) => {
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
  });
}

function parseDurationToMs(value, defaultMs) {
  if (!value) return defaultMs;
  const m = String(value).trim().match(/^(\d+)\s*(s|sec|secs?|seconds?|m|min|mins?|minutes?|h|hr|hrs?|hours?)?$/i);
  if (!m) {
    console.warn(`[Scheduler] Unrecognized Max Runtime "${value}" -- using default ${Math.round(defaultMs / 60000)}min. Accepted: "30m", "1h", "45min", or bare integer (minutes).`);
    return defaultMs;
  }
  const n = parseInt(m[1], 10);
  const unit = (m[2] || 'm').toLowerCase();
  if (unit.startsWith('s')) return n * 1000;
  if (unit.startsWith('h')) return n * 60 * 60 * 1000;
  return n * 60 * 1000;
}

function dayOf(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * Read task file content from disk if it exists. Returns null on missing or
 * unreadable file -- the eligibility check then operates on in-memory job
 * state only.
 */
function readTaskContent(taskName, tasksDir) {
  try {
    const taskPath = resolveTaskPath(tasksDir, taskName);
    if (fs.existsSync(taskPath)) return fs.readFileSync(taskPath, 'utf8');
  } catch (err) {
    console.warn(`[Scheduler] Error reading task file for idempotency check: ${err.message}`);
  }
  return null;
}

function canFireTask(taskName, schedule, job, tasksDir) {
  return canFireScheduled({
    taskContent: readTaskContent(taskName, tasksDir),
    schedule,
    job,
  });
}

/**
 * Create a scheduler instance tied to the project.
 *
 * @param {object} [deps] test seam. `spawnSupervisor(taskName)` replaces the
 *   real `node supervisor.js --task=` spawn (returns a ChildProcess-like
 *   emitter with stdout/stderr); `runGate({command, args, cwd, env, timeoutMs})`
 *   replaces the real gate process and resolves { code, stdout, stderr, timedOut }.
 */
export function createScheduler(projectRoot, tasksDir, configDir, deps = {}) {
  const jobs = new Map(); // Map<taskName, { cron, schedule, cronExpr, lastFired, timer?, lastFiredDay? }>
  const spawnSupervisor = deps.spawnSupervisor || ((taskName) => spawn('node', supervisorArgv([`--task=${taskName}`]), {
    cwd: projectRoot,
    stdio: 'pipe',
    windowsHide: true,
    env: { ...process.env, EXSECAI_DATA_DIR: projectRoot },
  }));
  const runGate = deps.runGate || realRunGate;
  let enabled = false;
  let wsClients = new Set();
  // EventEmitter for in-process subscribers (SSE snapshot streams).
  // Emits 'change' whenever scheduler state or any job's state transitions.
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100); // allow many concurrent SSE clients
  const emitChange = () => emitter.emit('change');

  /**
   * Register a timer-based RRULE task (for patterns cron can't express).
   * baseJob carries the seeded lastFired/lastFiredDay/maxRuntimeMs from the
   * task file so the resulting job entry is complete in one write.
   */
  function registerRRuleTask(taskName, schedule, callback, baseJob) {
    let timer = null;
    let stopped = false;

    function scheduleNext() {
      if (stopped) return;
      const nextIso = computeNextRunRRule(schedule, new Date());
      if (!nextIso) return;
      const delay = new Date(nextIso).getTime() - Date.now();
      if (delay < 0) {
        // Already past, fire immediately then schedule the one after
        callback();
        if (stopped) return;
        const afterNow = computeNextRunRRule(schedule, new Date());
        if (afterNow && !stopped) {
          const nextDelay = new Date(afterNow).getTime() - Date.now();
          timer = setTimeout(() => { callback(); scheduleNext(); }, Math.max(nextDelay, 1000));
        }
        return;
      }
      timer = setTimeout(() => { callback(); scheduleNext(); }, delay);
    }

    scheduleNext();

    const nextIso = computeNextRunRRule(schedule, new Date());
    const humanLabel = rruleToHumanLabel(schedule);
    jobs.set(taskName, {
      ...baseJob,
      cron: { stop() { stopped = true; if (timer) clearTimeout(timer); }, nextRun() { const n = computeNextRunRRule(schedule, new Date()); return n ? new Date(n) : null; } },
      state: 'active',
      rrule: schedule,
      humanLabel,
      nextRun: nextIso || undefined,
    });

    console.log(`[Scheduler] Registered (RRULE timer): ${taskName} | ${humanLabel} | next: ${nextIso || 'none'}`);
  }
  const configPath = path.join(configDir, 'scheduler-config.json');

  function loadConfig() {
    try {
      const raw = safeReadFile(configPath);
      if (raw) return JSON.parse(raw);
    } catch { /* ignore */ }
    return { enabled: true };
  }

  function saveConfig(config) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    atomicWrite(configPath, JSON.stringify(config, null, 2));
  }

  function broadcastWs(data) {
    const payload = JSON.stringify(data);
    for (const ws of wsClients) {
      try {
        if (ws.readyState === 1) { // WebSocket.OPEN
          ws.send(payload);
        }
      } catch { /* ignore dead connections */ }
    }
  }

  /**
   * Spawn the supervisor for a task whose Status=Pending + Last Run=nowIso
   * write already landed (fireScheduled is the only caller). Returns the child.
   */
  function fireTask(taskName, nowIso) {
    console.log(`[Scheduler] Firing: ${taskName}`);
    const job = jobs.get(taskName);
    if (job) {
      job.lastFired = nowIso;
      job.lastFiredDay = nowIso.slice(0, 10);
      job.isRunning = true;
    }

    broadcastWs({ type: 'schedule_fired', taskName, ts: nowIso });
    emitChange();

    const child = spawnSupervisor(taskName);

    registerProcess(taskName, child);

    child.stdout.on('data', (d) => {
      process.stdout.write(`[Scheduler:${taskName}] ${d}`);
    });
    child.stderr.on('data', (d) => {
      process.stderr.write(`[Scheduler:${taskName}] ${d}`);
    });
    child.on('close', (code) => {
      console.log(`[Scheduler] ${taskName} supervisor exited with code ${code}`);
      if (job) {
        job.isRunning = false;
      }
      broadcastWs({ type: 'schedule_completed', taskName, ts: new Date().toISOString(), exitCode: code });
      emitChange();
    });
    child.on('error', (err) => {
      console.error(`[Scheduler] ${taskName} spawn error:`, err.message);
      if (job) {
        job.isRunning = false;
      }
      emitChange();
    });
    return child;
  }

  // --- Gate (optional `Gate: <file>` task field) ---

  function recordGate(taskName, result, error = null) {
    const job = jobs.get(taskName);
    if (job) {
      job.lastGateAt = new Date().toISOString();
      job.lastGateResult = result;
      job.gateError = error || undefined;
    }
    if (error) {
      console.error(`[Scheduler] Gate error for ${taskName}: ${error}`);
      broadcastWs({ type: 'schedule_gate_error', taskName, ts: new Date().toISOString(), error });
    }
    emitChange();
  }

  /**
   * Run a gate once. Never throws: any failure is { action: 'error' }. With
   * commit, only the exit matters (stdout is not a verdict).
   */
  async function runGateOnce(gateName, taskName, { commit = false } = {}) {
    try {
      const file = resolveGatePath(configDir, gateName);
      try {
        await fsp.access(file);
      } catch {
        throw new Error(`gate file not found: ${file}`);
      }
      const [command, args] = gateCommand(file);
      const run = await runGate({
        command,
        args: commit ? [...args, '--commit'] : args,
        cwd: projectRoot,
        env: { ...process.env, EXSECAI_DATA_DIR: projectRoot, EXSECAI_GATE_TASK: taskName },
        timeoutMs: GATE_TIMEOUT_MS,
      });
      return classifyGateRun(commit ? { ...run, stdout: '' } : run);
    } catch (err) {
      return { action: 'error', message: err.message };
    }
  }

  /**
   * Write event.json (when a gate produced a payload -- undefined means none; its _input dir must
   * exist), then Status=Pending + Last Run in ONE atomic write, then spawn.
   * Returns the child.
   */
  function markPendingAndFire(taskName, taskPath, taskContent, payload) {
    const nowIso = new Date().toISOString();
    if (payload !== undefined) {
      atomicWrite(triggerInputPath(getTaskOutputDir(tasksDir, taskName)), JSON.stringify(buildEventPayload('gate', payload, nowIso), null, 2));
    }
    let updated = updateFieldInContent(taskContent, 'Status', 'Pending');
    updated = updateFieldInContent(updated, 'Last Run', nowIso);
    atomicWrite(taskPath, updated);
    return fireTask(taskName, nowIso);
  }

  /**
   * Run the gate (caller holds job.gating) and fire on a payload. Returns the
   * supervisor child, or null when nothing fired (skip, error, or the task
   * changed while the gate ran).
   */
  async function gateAndFire(taskName, taskPath, gate) {
    const eventPath = triggerInputPath(getTaskOutputDir(tasksDir, taskName));
    const verdict = await runGateOnce(gate, taskName);
    if (verdict.action === 'error') {
      recordGate(taskName, 'error', verdict.message);
      return null;
    }
    if (verdict.action === 'skip') {
      await fsp.rm(eventPath, { force: true });
      console.log(`[Scheduler] Gate for ${taskName}: nothing new, not firing`);
      recordGate(taskName, 'skip');
      return null;
    }
    // A gate may run for up to GATE_TIMEOUT_MS; re-check what can change
    // meanwhile. The caller still holds job.gating, so these awaits are safe.
    if (!enabled || !jobs.has(taskName)) {
      console.log(`[Scheduler] ${taskName} was unscheduled while its gate ran - not firing`);
      return null;
    }
    const taskContent = await fsp.readFile(taskPath, 'utf8');
    if (parseTaskField(taskContent, 'Status') === 'In Progress') {
      console.log(`[Scheduler] Skipping ${taskName} - went In Progress while its gate ran`);
      return null;
    }
    await fsp.mkdir(path.dirname(eventPath), { recursive: true });
    return markPendingAndFire(taskName, taskPath, taskContent, verdict.payload);
  }

  /**
   * The ONE scheduled fire path: cron ticks, RRULE timers and catch-up all
   * come here. Order: can-fire check + In Progress read -> gate (job.gating
   * held) -> event.json -> Status=Pending + Last Run in one write -> spawn ->
   * gate `--commit`. Never rejects: Croner (protect: true) awaits it, and an
   * unhandled rejection there would leave the cron blocked for good.
   *
   * Everything from the can-fire check to setting job.gating (gated) or to
   * fireTask's job.isRunning (ungated) is SYNCHRONOUS on purpose: an await in
   * that stretch lets a second caller pass the same check and fire twice.
   */
  async function fireScheduled(taskName, schedule) {
    try {
      const job = jobs.get(taskName);
      const { canFire, reason } = canFireTask(taskName, schedule, job, tasksDir);
      if (!canFire) {
        console.log(`[Scheduler] Skipping ${taskName} - ${reason}`);
        return;
      }

      const taskPath = resolveTaskPath(tasksDir, taskName);
      const taskContent = fs.readFileSync(taskPath, 'utf8');
      if (parseTaskField(taskContent, 'Status') === 'In Progress') {
        console.log(`[Scheduler] Skipping ${taskName} - already In Progress`);
        return;
      }

      const gate = parseTaskField(taskContent, 'Gate');
      if (!gate) {
        markPendingAndFire(taskName, taskPath, taskContent, undefined);
        return;
      }
      if (!job) throw new Error('gated fire needs a registered job to hold the gating flag');

      job.gating = true;
      emitChange();
      let child = null;
      try {
        child = await gateAndFire(taskName, taskPath, gate);
      } finally {
        job.gating = false;
        const current = jobs.get(taskName);
        if (current) current.gating = false;
      }
      if (!child) return;

      // --commit only once the run really started, so the gate advances its
      // seen-state for a run that exists.
      if (!(await childStarted(child))) {
        console.error(`[Scheduler] ${taskName} supervisor did not start - gate --commit not run`);
        return;
      }
      const commit = await runGateOnce(gate, taskName, { commit: true });
      if (commit.action === 'error') {
        recordGate(taskName, 'error', `--commit ${commit.message}`);
        return;
      }
      recordGate(taskName, 'fired');
    } catch (err) {
      // Fail fast: nothing fires when state cannot be read or persisted.
      console.error(`[Scheduler] Fire of ${taskName} aborted: ${err.message}`);
    }
  }

  function registerTask(taskName, content) {
    const schedule = parseTaskField(content, 'Schedule');
    if (!schedule) return;

    const status = parseTaskField(content, 'Status');
    const lastRun = parseTaskField(content, 'Last Run') || null;
    const maxRuntimeMs = parseDurationToMs(parseTaskField(content, 'Max Runtime'), DEFAULT_MAX_RUNTIME_MS);

    // Shared base for every job entry written below. Branches override only
    // the fields that actually differ (state, cron, cronExpr, parseError...).
    const baseJob = {
      cron: null,
      schedule,
      cronExpr: null,
      nextRun: undefined,
      lastFired: lastRun,
      lastFiredDay: dayOf(lastRun),
      isRunning: false,
      maxRuntimeMs,
      gate: parseTaskField(content, 'Gate') || null,
    };

    // Paused or Cancelled: register an inert entry so the UI can see it and
    // surface a Resume action. No cron, no timer -- this job never fires until
    // the user flips Status back to Pending and reloadTask() is called.
    if (status === 'Paused' || status === 'Cancelled') {
      const state = status === 'Paused' ? 'paused' : 'cancelled';
      jobs.set(taskName, { ...baseJob, state });
      console.log(`[Scheduler] Registered (${state}): ${taskName} | ${schedule}`);
      return;
    }

    const cronExpr = scheduleToCron(schedule);
    const fire = () => fireScheduled(taskName, schedule);

    // If no cron expression (complex RRULE), use timer-based scheduling
    if (!cronExpr) {
      if (isRRuleSchedule(schedule)) {
        registerRRuleTask(taskName, schedule, fire, baseJob);
        return;
      }
      // Unrecognized schedule format -- surface it as broken so the UI can
      // show the user what to fix, instead of silently dropping the task.
      const parseError = `Unrecognized schedule format: "${schedule}"`;
      console.warn(`[Scheduler] ${parseError} in ${taskName}`);
      jobs.set(taskName, { ...baseJob, state: 'broken', parseError });
      return;
    }

    // fire() is async and Croner awaits it, so `protect` also spans the gate.
    const cron = new Cron(cronExpr, { protect: true }, fire);
    const nextRun = cron.nextRun();
    jobs.set(taskName, {
      ...baseJob,
      cron,
      cronExpr,
      state: 'active',
      nextRun: nextRun ? nextRun.toISOString() : undefined,
    });

    console.log(`[Scheduler] Registered: ${taskName} | ${schedule} -> ${cronExpr} | next: ${nextRun ? nextRun.toISOString() : 'none'} | seeded lastFired: ${lastRun || 'none'}`);
  }

  function checkCatchUp(taskName, content) {
    const schedule = parseTaskField(content, 'Schedule');
    if (!schedule) return;

    const catchUpField = parseTaskField(content, 'Catch Up');
    let shouldCatchUp;
    if (catchUpField) {
      shouldCatchUp = catchUpField.toLowerCase() === 'yes';
    } else {
      // Default: yes for daily/weekly, no for frequent
      shouldCatchUp = !isFrequentSchedule(schedule);
    }

    if (!shouldCatchUp) return;

    // Catch-up fires through the same path as a cron tick (can-fire check,
    // gate, Pending + Last Run write), so the supervisor finds it Pending.
    const lastRun = parseTaskField(content, 'Last Run');
    if (!lastRun) {
      console.log(`[Scheduler] Catch-up: ${taskName} has never run, firing now`);
      fireScheduled(taskName, schedule);
      return;
    }

    // Overdue = the first slot after Last Run has passed (the one due rule,
    // core/schedule-parser.js#isScheduleDue -- not an elapsed-interval guess).
    if (isScheduleDue(schedule, lastRun, new Date())) {
      console.log(`[Scheduler] Catch-up: ${taskName} is overdue (last run: ${lastRun}), firing now`);
      fireScheduled(taskName, schedule);
    }
  }

  let watchdogTimer = null;

  function checkStuckJobs() {
    const now = Date.now();
    for (const [taskName, job] of jobs) {
      if (!job.isRunning || !job.lastFired) continue;
      const startedAt = new Date(job.lastFired).getTime();
      if (Number.isNaN(startedAt)) continue;
      const runtimeMs = now - startedAt;
      const limit = job.maxRuntimeMs || DEFAULT_MAX_RUNTIME_MS;
      if (runtimeMs <= limit) continue;

      const killed = killProcess(taskName);
      job.isRunning = false;
      console.warn(`[Scheduler] Watchdog: ${taskName} ran ${Math.round(runtimeMs / 60000)}min (limit ${Math.round(limit / 60000)}min). killed=${killed}`);
      broadcastWs({
        type: 'schedule_stuck_killed',
        taskName,
        ts: new Date().toISOString(),
        runtimeMs,
        limitMs: limit,
        killed,
      });
      emitChange();
    }
  }

  function start() {
    if (enabled) return;
    enabled = true;

    if (!fs.existsSync(tasksDir)) {
      console.log('[Scheduler] Tasks directory not found, nothing to schedule');
      return;
    }

    // Scan tasks across all enabled projects (subdirectories + top-level).
    // Register EVERY task with a Schedule field, regardless of Status, so the
    // UI can surface paused/cancelled/broken jobs (Karpathy: visibility-first).
    // Only `active` jobs install a cron / RRULE timer and are catch-up-eligible.
    const allTasks = scanEnabledTasks(tasksDir, configDir);
    for (const task of allTasks) {
      try {
        if (!parseTaskField(task.content, 'Schedule')) continue;
        registerTask(task.name, task.content);
        const job = jobs.get(task.name);
        if (job && job.state === 'active') {
          checkCatchUp(task.name, task.content);
        }
      } catch (err) {
        console.error(`[Scheduler] Error loading task ${task.name}:`, err.message);
      }
    }

    watchdogTimer = setInterval(checkStuckJobs, WATCHDOG_INTERVAL_MS);
    if (watchdogTimer.unref) watchdogTimer.unref();

    const activeCount = Array.from(jobs.values()).filter(j => j.state === 'active').length;
    console.log(`[Scheduler] Started with ${jobs.size} job entries (${activeCount} active)`);
    broadcastWs({ type: 'scheduler_status_changed', enabled: true, jobCount: jobs.size });
    emitChange();
  }

  function stop() {
    enabled = false;
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    for (const [, job] of jobs) {
      if (!job.cron) continue;
      try {
        job.cron.stop();
      } catch { /* ignore */ }
    }
    jobs.clear();
    console.log('[Scheduler] Stopped all jobs');
    broadcastWs({ type: 'scheduler_status_changed', enabled: false, jobCount: 0 });
    emitChange();
  }

  function reloadTask(taskName) {
    // Stop existing cron for this task
    const existing = jobs.get(taskName);
    const carried = {};
    if (existing) {
      for (const key of GATE_STATE_KEYS) {
        if (existing[key] !== undefined) carried[key] = existing[key];
      }
      if (existing.cron) {
        try { existing.cron.stop(); } catch { /* ignore */ }
      }
      jobs.delete(taskName);
    }

    if (!enabled) return;

    // Re-read the task file
    const taskPath = resolveTaskPath(tasksDir, taskName);
    if (!fs.existsSync(taskPath)) return;

    try {
      const content = fs.readFileSync(taskPath, 'utf8');
      registerTask(taskName, content);
      const job = jobs.get(taskName);
      if (job) Object.assign(job, carried);
      if (job && job.state === 'active') {
        checkCatchUp(taskName, content);
      }
    } catch (err) {
      console.error(`[Scheduler] Error reloading task ${taskName}:`, err.message);
    }
    emitChange();
  }

  function reloadAll() {
    stop();
    const config = loadConfig();
    if (config.enabled) {
      start();
    }
  }

  function getStatus() {
    const jobList = [];
    for (const [taskName, job] of jobs) {
      const nextRunDate = job.cron ? job.cron.nextRun() : null;
      const entry = {
        taskName,
        schedule: job.schedule,
        cronExpr: job.cronExpr,
        state: job.state || 'active',
        nextRun: nextRunDate ? nextRunDate.toISOString() : undefined,
        lastFired: job.lastFired || undefined,
        isRunning: job.isRunning || false,
      };
      if (job.parseError) entry.parseError = job.parseError;
      if (job.rrule) entry.rrule = job.rrule;
      if (job.humanLabel) entry.humanLabel = job.humanLabel;
      if (job.workspaceId) entry.workspaceId = job.workspaceId;
      if (job.gate) entry.gate = job.gate;
      if (job.lastGateAt) entry.lastGateAt = job.lastGateAt;
      if (job.lastGateResult) entry.lastGateResult = job.lastGateResult;
      if (job.gateError) entry.gateError = job.gateError;
      jobList.push(entry);
    }
    return { enabled, jobs: jobList };
  }

  // --- Workspace-scoped jobs ---

  function workspaceJobKey(workspaceId, entryId) {
    return `workspace:${workspaceId}:${entryId}`;
  }

  /**
   * Register a workspace-scoped cron job. Firing delegates an automation thread
   * via threadManager (source='automation', planFirst=false). threadManager is
   * required -- there is no task-store fallback.
   *
   * @param {object} opts
   * @param {string} opts.workspaceId
   * @param {string} opts.entryId - stable id from .exsecai/schedule.json
   * @param {string} opts.cron - cron expression
   * @param {string} opts.title
   * @param {string} opts.prompt
   * @param {'local'|'worktree'} [opts.mode]
   * @param {import('./thread-manager.js').ThreadManager} opts.threadManager
   */
  function registerWorkspaceJob({ workspaceId, entryId, cron: cronExpr, title, prompt, mode = 'local', threadManager = null }) {
    if (!workspaceId || !entryId || !cronExpr || !prompt) {
      throw new Error('registerWorkspaceJob requires workspaceId, entryId, cron, prompt');
    }
    if (!threadManager) {
      throw new Error('registerWorkspaceJob requires threadManager: workspace automations fire threads (no task-store fallback)');
    }
    const key = workspaceJobKey(workspaceId, entryId);

    // Stop existing job with same key if any
    const existing = jobs.get(key);
    if (existing) {
      try { existing.cron.stop(); } catch { /* ignore */ }
      jobs.delete(key);
    }

    const fire = () => {
      const job = jobs.get(key);
      if (job && job.isRunning) {
        console.log(`[Scheduler] Skipping workspace job ${key} - already firing`);
        return;
      }
      if (job) {
        job.lastFired = new Date().toISOString();
        job.isRunning = true;
      }
      broadcastWs({ type: 'workspace_schedule_fired', workspaceId, entryId, ts: new Date().toISOString() });
      threadManager.delegate(workspaceId, {
        prompt,
        title: title || undefined,
        mode,
        planFirst: false,
        source: 'automation',
      }).then(thread => {
        console.log(`[Scheduler] Workspace ${workspaceId}: delegated automation thread ${thread.id} from schedule ${entryId}`);
      }).catch(err => {
        console.error(`[Scheduler] Failed to delegate automation thread for ${key}:`, err.message);
      }).finally(() => {
        if (job) job.isRunning = false;
      });
    };

    const cron = new Cron(cronExpr, { protect: true }, fire);
    const nextRun = cron.nextRun();
    jobs.set(key, {
      cron,
      schedule: cronExpr,
      cronExpr,
      nextRun: nextRun ? nextRun.toISOString() : undefined,
      lastFired: null,
      isRunning: false,
      workspaceId,
      entryId,
    });
    console.log(`[Scheduler] Registered workspace job ${key} | ${cronExpr} | next: ${nextRun ? nextRun.toISOString() : 'none'}`);
  }

  function unregisterWorkspaceJob(workspaceId, entryId) {
    const key = workspaceJobKey(workspaceId, entryId);
    const existing = jobs.get(key);
    if (!existing) return false;
    try { existing.cron.stop(); } catch { /* ignore */ }
    jobs.delete(key);
    console.log(`[Scheduler] Unregistered workspace job ${key}`);
    return true;
  }

  function listWorkspaceJobs(workspaceId) {
    const out = [];
    for (const job of jobs.values()) {
      if (job.workspaceId !== workspaceId) continue;
      const nextRun = job.cron.nextRun();
      out.push({
        entryId: job.entryId,
        cronExpr: job.cronExpr,
        nextRun: nextRun ? nextRun.toISOString() : undefined,
        lastFired: job.lastFired || undefined,
      });
    }
    return out;
  }

  function addWsClient(ws) {
    wsClients.add(ws);
  }

  function removeWsClient(ws) {
    wsClients.delete(ws);
  }

  return {
    start,
    stop,
    reloadTask,
    reloadAll,
    getStatus,
    loadConfig,
    saveConfig,
    addWsClient,
    removeWsClient,
    registerWorkspaceJob,
    unregisterWorkspaceJob,
    listWorkspaceJobs,
    events: emitter,
    get enabled() { return enabled; },
  };
}
