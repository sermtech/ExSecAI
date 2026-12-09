/**
 * Progress watchdog, REPORT ONLY (GM super-agent router, P5). Asks the question
 * stall-watchdog and turn-watchdog do not: is a running worker making progress?
 * No model call, no nudge, no restart. A flag becomes one `onFlag` call, which the
 * wiring turns into a fleet-note line for the General Manager to judge.
 *
 * Workers: running Mission Control threads (events.jsonl) and In Progress tasks
 * (trace.jsonl). Flags:
 *   looping - the last LOOP_REPEATS tool calls share one tool name AND one input.
 *             Only task traces carry the input (tool_call.args); a thread's
 *             step_start records the tool name alone, so a thread cannot loop.
 *   silent  - no event for SILENT_MS while the worker runs and is not awaiting approval.
 * `burning` (cost up, events flat) is NOT implemented: see the P5 report.
 */
import fs from 'fs';
import path from 'path';
import { listThreadsAsync } from './thread-store.js';
import { scanTasksAsync } from '../../../core/task-scanner.js';

export const LOOP_REPEATS = 5;
export const SILENT_MS = 20 * 60 * 1000;
export const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
/** Bytes read from the end of a jsonl file; the flags only need the recent tail. */
export const TAIL_BYTES = 256 * 1024;

const THREAD_WATCHED = new Set(['planning', 'running', 'awaiting_approval']);

/**
 * Pure: flags for one worker from its recent events, oldest first.
 * @param {{ts: number, tool?: string, input?: string}[]} events - ts in epoch ms; tool set only on a tool call
 * @param {{now: number, awaitingApproval?: boolean, since?: number}} ctx - since: when the worker started, used only when it has no events
 * @returns {{flag: 'looping'|'silent', detail: string}[]}
 */
export function computeFlags(events, { now, awaitingApproval = false, since = null }) {
  const flags = [];

  const calls = events.filter((e) => e.tool);
  const last = calls.slice(-LOOP_REPEATS);
  if (last.length === LOOP_REPEATS
      && last[0].input !== undefined
      && last.every((c) => c.tool === last[0].tool && c.input === last[0].input)) {
    flags.push({ flag: 'looping', detail: `${LOOP_REPEATS} identical ${last[0].tool} calls in a row` });
  }

  if (!awaitingApproval) {
    const lastTs = events.length ? events[events.length - 1].ts : since;
    if (lastTs != null && now - lastTs >= SILENT_MS) {
      flags.push({ flag: 'silent', detail: `no event for ${Math.floor((now - lastTs) / 60000)} min` });
    }
  }
  return flags;
}

/**
 * The last TAIL_BYTES of a jsonl file as parsed objects. A missing file is no
 * events. A line that does not parse THROWS naming the file and line; only the
 * first line of a cut tail is dropped, because the cut makes it partial.
 */
export async function readJsonlTail(filePath, tailBytes = TAIL_BYTES) {
  let fh;
  try {
    fh = await fs.promises.open(filePath, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let lines = buf.toString('utf8').split('\n');
    if (start > 0) lines = lines.slice(1);
    const out = [];
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        out.push(JSON.parse(trimmed));
      } catch (err) {
        throw new Error(`corrupt jsonl line ${i + 1} of the tail in ${filePath}: ${err.message}`);
      }
    });
    return out;
  } finally {
    await fh.close();
  }
}

function toMs(ts, filePath) {
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) throw new Error(`event without a valid ts in ${filePath}: ${JSON.stringify(ts)}`);
  return ms;
}

/**
 * Workers' event files differ only here: a thread's step_start names a tool
 * (no input); a task's tool_call names a tool and its args (JSON text).
 */
function normalize(kind, raw, filePath) {
  const ev = { ts: toMs(raw.ts, filePath) };
  if (kind === 'thread' && raw.type === 'step_start') ev.tool = raw.tool;
  if (kind === 'task' && raw.type === 'tool_call') {
    ev.tool = raw.tool;
    ev.input = raw.args === undefined ? '' : String(raw.args);
  }
  return ev;
}

/** @returns {Promise<{ts:number, tool?:string, input?:string}[]>} */
export async function readEvents(worker) {
  const raw = await readJsonlTail(worker.eventsPath);
  return raw.map((r) => normalize(worker.kind, r, worker.eventsPath));
}

/**
 * A SCHEDULED task's run writes into a dated dir under its flat output dir
 * (supervisor.js#processTask: `<base>_output/<YYYY-MM-DD>/`); the running one is the
 * newest. With none yet, the flat dir (a missing trace reads as no events).
 */
async function newestRunDir(flat) {
  let names;
  try {
    names = await fs.promises.readdir(flat);
  } catch (err) {
    if (err.code === 'ENOENT') return flat;
    throw err;
  }
  const days = names.filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
  return days.length ? path.join(flat, days.at(-1)) : flat;
}

/**
 * Running workers, from disk. Both inputs are passed in (nothing here resolves a
 * data root): `workspaces` is WorkspaceManager#list(), `tasksDir`/`configDir`
 * the data context's TASKS and CONFIG.
 * @returns {Promise<{handle:string, kind:'thread'|'task', eventsPath:string, awaitingApproval:boolean, since:number|null}[]>}
 */
export async function listRunningWorkers({ workspaces, tasksDir, configDir }) {
  const workers = [];
  for (const ws of workspaces) {
    for (const t of await listThreadsAsync(ws.directory)) {
      if (!THREAD_WATCHED.has(t.status)) continue;
      const since = Date.parse(t.startedAt || t.createdAt);
      workers.push({
        handle: `thread/${ws.id}/${t.id}`,
        kind: 'thread',
        eventsPath: path.join(ws.directory, '.exsecai', 'threads', t.id, 'events.jsonl'),
        awaitingApproval: t.status === 'awaiting_approval',
        since: Number.isNaN(since) ? null : since,
      });
    }
  }
  for (const t of await scanTasksAsync(tasksDir, configDir)) {
    if (t.status !== 'In Progress') continue;
    const flat = path.join(path.dirname(t.filePath), `${path.basename(t.filePath, '.md')}_output`);
    workers.push({
      handle: `task/${t.name}`,
      kind: 'task',
      eventsPath: path.join(t.schedule ? await newestRunDir(flat) : flat, 'trace.jsonl'),
      awaitingApproval: false,
      since: Date.parse(t.updatedAt),
    });
  }
  return workers;
}

/**
 * @param {object} o
 * @param {() => Promise<object[]>} o.listWorkers
 * @param {(worker: object) => Promise<object[]>} o.readEvents
 * @param {(flag: {handle: string, flag: 'looping'|'silent', detail: string}) => unknown} o.onFlag
 * @param {() => number} [o.now]
 * @param {number} [o.intervalMs]
 */
export function createProgressWatchdog({ listWorkers, readEvents: read, onFlag, now = Date.now, intervalMs = DEFAULT_INTERVAL_MS }) {
  /** `${handle}|${flag}` -> reported and not yet cleared */
  const reported = new Set();
  let timer = null;
  let ticking = false;

  async function checkWorker(worker) {
    const events = await read(worker);
    const active = computeFlags(events, { now: now(), awaitingApproval: worker.awaitingApproval, since: worker.since });
    const keyOf = (flag) => `${worker.handle}|${flag}`;
    const activeFlags = new Set(active.map((f) => f.flag));
    for (const flag of ['looping', 'silent']) {
      if (!activeFlags.has(flag)) reported.delete(keyOf(flag));
    }
    for (const f of active) {
      if (reported.has(keyOf(f.flag))) continue;
      await onFlag({ handle: worker.handle, flag: f.flag, detail: f.detail });
      reported.add(keyOf(f.flag));
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      let workers;
      try {
        workers = await listWorkers();
      } catch (err) {
        console.error(`[ProgressWatchdog] listing workers failed: ${err.stack || err.message}`);
        return;
      }
      const live = new Set(workers.map((w) => w.handle));
      for (const key of [...reported]) {
        if (!live.has(key.slice(0, key.lastIndexOf('|')))) reported.delete(key);
      }
      for (const worker of workers) {
        try {
          await checkWorker(worker);
        } catch (err) {
          console.error(`[ProgressWatchdog] ${worker.handle} failed: ${err.message}`);
        }
      }
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (timer) throw new Error('progress watchdog already started');
    timer = setInterval(() => { tick(); }, intervalMs);
    timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, tick };
}
