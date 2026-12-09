/**
 * agent-run-now.js -- "Run now": ONE wake run of an agent, started by the owner.
 *
 * It is its own one-off task, TASKS/AGENTS/run-now-<slug>.md (text: agent-wake.js#runNowTaskText),
 * which the caller hands to `supervisor --task=`. It is NEVER a scheduled wake task flipped to
 * Pending: that would lose the task's Status, `Paused From` and slot. The scheduled tasks are
 * only read here, so a paused agent stays paused.
 *
 * The task carries `Agent Wake: <slug>`, so the supervisor treats it as any wake: pack check,
 * weekly budget, run record (kind `manual`), report through the run outbox, ASK into the chat.
 *
 * ONE RUN, AND ONLY THE ONE THAT WAS ASKED FOR:
 * - The task is born `Status: Queued`, never `Pending`. Only `supervisor --task=` accepts
 *   Queued, so no sweep and no stuck-task recovery can run it (core/task-claim.js refuses and
 *   cancels a Run now task found in any other status).
 * - `prepareRunNow` runs one at a time per agent (an in-process queue): two clicks at once are
 *   one check-and-write after the other, and the second sees the first's Queued task (409).
 * - A run is "active" -- blocking a second one -- only while it can still happen: Queued and
 *   younger than RUN_NOW_QUEUE_STALE_MS, or In Progress with a LIVE lock holder. A run that
 *   died (no lock, or a lock whose process is gone) blocks nothing and is replaced.
 * - Refused while one of the agent's scheduled wake-ups is In Progress; the supervisor checks
 *   the same both ways under the task locks (supervisor/agent-wake-run.js#wakeConflict).
 * - `settleRunNow`, called when the supervisor exits: a task still Queued (never taken), or
 *   In Progress with no live lock (it died), becomes Cancelled. The card stops saying "Running".
 * - Only an agent that HAS wake-ups can be run now; over the weekly budget is refused here so
 *   the owner is told (the supervisor checks again).
 * - When the agent's pack is deleted, the wake sync removes this task and its output folder
 *   (`removeOrphanRunNow`), unless the run is still active: then it is left and reported.
 *
 * Async fs only (test/no-new-sync-io.test.js): the dashboard calls this on request paths.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ServiceError } from './service-error.js';
import { agentFile, runsIndexFile } from './agent-pack.js';
import { slugProblem } from './agent-pack-validate.js';
import { parseAgentFile } from './agent-file.js';
import { parseTaskField } from './parse-task.js';
import { taskLockPath, lockPidOf } from './locks.js';
import { getTaskOutputDir } from './task-scanner.js';
import {
  WAKE_PROJECT, RUN_NOW_STATUS, runNowFileName, runNowTaskText, runNowQueuedFresh, cancelRunNowContent, isRunNowTask, runsThisWeek,
} from './agent-wake.js';
import { listWakeTasks, writeAtomic } from './agent-wake-pause.js';

export class RunNowError extends ServiceError {}

const RUNNING = 'In Progress';
const RUN_NOW_FILE_RE = /^run-now-.+\.md$/;

/** @param {string} file @returns {Promise<string | null>} null when the file does not exist */
async function readOrNull(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

const runNowFile = (tasksDir, slug) => path.join(tasksDir, WAKE_PROJECT, runNowFileName(slug));

/** Does a process with this PID exist? Signal 0 tests without signalling (EPERM = it exists). @param {number} pid */
function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/** Is the task's lock (core/locks.js#taskLockPath) held by a process that is still there? */
async function lockIsLive(taskFile, memoryDir) {
  const text = await readOrNull(taskLockPath(taskFile, memoryDir));
  const pid = text === null ? null : lockPidOf(text);
  return pid !== null && processExists(pid);
}

/**
 * Can this Run now task still run, or is it running? Queued and fresh, or In Progress under a live lock.
 * @param {string} text the task text @param {string} taskFile @param {string} memoryDir @param {Date} now
 */
async function isActive(text, taskFile, memoryDir, now) {
  const status = parseTaskField(text, 'Status');
  if (status === RUN_NOW_STATUS) return runNowQueuedFresh(text, now);
  if (status === RUNNING) return lockIsLive(taskFile, memoryDir);
  return false;
}

/** slug -> the tail of that agent's queue of prepareRunNow calls. */
const queues = new Map();
/** Run `work` after the earlier work for `slug`; its result or error is the caller's. */
function oneAtATime(slug, work) {
  const run = (queues.get(slug) ?? Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  queues.set(slug, tail);
  tail.then(() => { if (queues.get(slug) === tail) queues.delete(slug); });
  return run;
}

/**
 * Every Run now task on disk, sorted by slug: its Status, and whether it is active (see the header).
 * @param {{ tasksDir: string, memoryDir: string, now: Date }} o
 * @returns {Promise<Array<{ slug: string, status: string | null, active: boolean }>>}
 */
export async function runNowStates({ tasksDir, memoryDir, now }) {
  const dir = path.join(tasksDir, WAKE_PROJECT);
  let files;
  try {
    files = (await fs.readdir(dir)).filter((f) => RUN_NOW_FILE_RE.test(f)).sort();
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const f of files) {
    const file = path.join(dir, f);
    const text = await fs.readFile(file, 'utf8');
    const slug = parseTaskField(text, 'Agent Wake');
    if (!slug || f !== runNowFileName(slug) || !isRunNowTask(text)) continue; // hand-written: not ours
    out.push({ slug, status: parseTaskField(text, 'Status'), active: await isActive(text, file, memoryDir, now) });
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * Check everything, then write the one-off task Queued. Nothing is written on a refusal. One call
 * at a time per agent. The caller starts the supervisor for `taskName` and calls `settleRunNow`
 * when it exits.
 * @param {{ tasksDir: string, agentsDir: string, memoryDir: string, slug: string, now: Date }} o
 * @returns {Promise<{ taskName: string }>}
 */
export function prepareRunNow({ tasksDir, agentsDir, memoryDir, slug, now }) {
  const problem = slugProblem(slug);
  if (problem) return Promise.reject(new RunNowError(problem, 400));
  return oneAtATime(slug, async () => {
    const agentText = await readOrNull(agentFile(agentsDir, slug));
    if (agentText === null) throw new RunNowError(`Agent "${slug}" not found`, 404);
    const wakeTasks = (await listWakeTasks(tasksDir)).get(slug);
    if (!wakeTasks) {
      throw new RunNowError(`Agent "${slug}" has no wake-ups, so it cannot be run now (give it a wake_schedule and a budget first)`, 409);
    }
    const running = wakeTasks.find((t) => t.status === RUNNING);
    if (running) throw new RunNowError(`A scheduled wake-up of "${slug}" (${running.name}) is running; run it now once that has finished`, 409);
    const file = runNowFile(tasksDir, slug);
    const existing = await readOrNull(file);
    if (existing !== null && await isActive(existing, file, memoryDir, now)) {
      throw new RunNowError(`Agent "${slug}" is already ${parseTaskField(existing, 'Status') === RUNNING ? 'running' : 'queued to run'} now`, 409);
    }
    const budget = Number(parseAgentFile(agentText).frontmatter.budget_runs_per_week);
    if (!Number.isInteger(budget)) throw new RunNowError(`Agent "${slug}": budget_runs_per_week is not a whole number`, 409);
    const used = runsThisWeek((await readOrNull(runsIndexFile(agentsDir, slug))) ?? '', now);
    if (used >= budget) {
      throw new RunNowError(`Agent "${slug}" has used its weekly budget (${used}/${budget} runs); raise budget_runs_per_week to run it now`, 409);
    }
    await writeAtomic(file, runNowTaskText(slug, now));
    return { taskName: `${WAKE_PROJECT}/${runNowFileName(slug)}` };
  });
}

/**
 * After the supervisor exited: a task it never took (still Queued; or a stray Pending) and a task
 * left In Progress with no live lock (the run died) become Cancelled, with the reason. A task that
 * finished, or that a live process still runs, is left alone.
 * @param {{ tasksDir: string, memoryDir: string }} dirs @param {string} slug @param {string} reason
 * @returns {Promise<boolean>} true when it was cancelled
 */
export async function settleRunNow({ tasksDir, memoryDir }, slug, reason) {
  const file = runNowFile(tasksDir, slug);
  const text = await readOrNull(file);
  if (text === null) return false;
  const status = parseTaskField(text, 'Status');
  const neverTaken = status === RUN_NOW_STATUS || status === 'Pending';
  const died = status === RUNNING && !(await lockIsLive(file, memoryDir));
  if (!neverTaken && !died) return false;
  await writeAtomic(file, cancelRunNowContent(text, reason));
  return true;
}

/**
 * Run now tasks of agents whose PACK IS GONE (the folder was deleted): nothing can queue or
 * cancel them any more, so the wake sync (agent-wake-sync.js) removes the task file and its
 * output folder (`run-now-<slug>_output`), the folder first. One that can still happen (see the header: Queued
 * and fresh, or In Progress with a live lock) is left as it is and reported -- its supervisor
 * settles it, and the next sync removes it. A pack that is merely broken is not gone: its
 * folder is still in `packs`, so its Run now task is not touched. An entry that cannot be read
 * or removed is kept with the reason; it never rejects the sync.
 * @param {{ tasksDir: string, memoryDir: string, packs: Iterable<string>, now: Date, check?: boolean }} o
 *   packs: every pack folder name under AGENTS/ (agent-pack.js#listPacks); check: write nothing
 * @returns {Promise<{ removed: string[], kept: Array<{ name: string, reason: string }> }>} file names
 */
export async function removeOrphanRunNow({ tasksDir, memoryDir, packs, now, check = false }) {
  const dir = path.join(tasksDir, WAKE_PROJECT);
  const present = new Set(packs);
  const res = { removed: [], kept: [] };
  let files;
  try {
    files = (await fs.readdir(dir)).filter((f) => RUN_NOW_FILE_RE.test(f)).sort();
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return res;
    throw e;
  }
  for (const f of files) {
    const file = path.join(dir, f);
    // One entry that cannot be read or removed is kept and reported; it never stops the sync.
    let stage = 'read';
    try {
      const text = await fs.readFile(file, 'utf8');
      const slug = parseTaskField(text, 'Agent Wake');
      if (!slug || f !== runNowFileName(slug) || !isRunNowTask(text)) continue; // hand-written: not ours
      if (present.has(slug)) continue;
      if (await isActive(text, file, memoryDir, now)) {
        res.kept.push({ name: f, reason: `agent "${slug}" is gone, but its Run now is ${parseTaskField(text, 'Status') === RUNNING ? 'running' : 'queued to run'}; left until it ends` });
        continue;
      }
      if (!check) {
        // The output folder first: if that fails the task file is still there, so the next sync
        // finds it and tries again. The other order would leave a folder nothing ever removes.
        stage = 'removed';
        await fs.rm(getTaskOutputDir(tasksDir, `${WAKE_PROJECT}/${f}`), { recursive: true, force: true });
        await fs.unlink(file);
      }
      res.removed.push(f);
    } catch (e) {
      res.kept.push({ name: f, reason: `could not be ${stage}: ${/** @type {Error} */ (e).message}` });
    }
  }
  return res;
}
