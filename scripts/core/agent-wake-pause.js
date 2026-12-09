/**
 * agent-wake-pause.js -- pause and resume an agent's automatic wake-ups.
 *
 * An agent's wake-ups are the generated tasks in TASKS/AGENTS/agent-*.md (marked by an
 * `Agent Wake: <slug>` header; agent-wake-sync.js writes them). The scheduler and the trigger
 * daemon treat `Status: Paused` as inert, so pausing is a Status flip. Pause records the status
 * the task had in `Paused From:`; play restores it and drops the field.
 *
 * PLAY NEVER MAKES A RUN. It arms the task for its next slot, mail or deadline (resumedContent):
 * - it never writes `Pending`: a bare supervisor sweep runs every Pending task at once
 *   (task-eligibility.js#isBatchEligiblePending). `Paused From: Pending` (a task paused in the
 *   instant between its fire and its run, or one written by the old sync, whose tasks were born
 *   Pending) resumes to the idle status, agent-wake.js#WAKE_IDLE_STATUS;
 * - a slot missed while paused is not owed: when the task has no `Last Run`, or its schedule is
 *   due by it, `Last Run` becomes the time of Play. Otherwise the next sweep (shouldRunRecurring)
 *   or the scheduler's catch-up would run it at once. A Last Run that is not yet due is kept.
 *
 * - A task that is running (`In Progress`) is skipped and reported, never touched.
 * - A Paused task already carrying `Paused From` keeps it when paused again.
 * - A Paused task WITHOUT `Paused From` makes play fail (409) naming the task; every task is
 *   checked before any is written, so a refusal leaves the files as they were.
 * - Only files under TASKS/AGENTS that carry an `Agent Wake:` header are ever read or written.
 *
 * Async fs only (test/no-new-sync-io.test.js): the dashboard calls this on request paths.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteAsync } from './file-ops.js';
import { ServiceError } from './service-error.js';
import { parseTaskField, updateFieldInContent, removeFieldFromContent } from './parse-task.js';
import { isScheduleDue } from './schedule-parser.js';
import { WAKE_PROJECT, WAKE_FILE_RE, WAKE_IDLE_STATUS, lastRunOf } from './agent-wake.js';
import { runsIndexFile } from './agent-pack.js';

const PAUSED = 'Paused';
const RUNNING = 'In Progress';
const FROM = 'Paused From';

export class WakePauseError extends ServiceError {}

/** @param {string} file @param {string} text */
export async function writeAtomic(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await atomicWriteAsync(file, text);
}

/**
 * Every wake task on disk, grouped by agent slug (the `Agent Wake:` field), files sorted by name.
 * @param {string} tasksDir
 * @returns {Promise<Map<string, Array<{ name: string, file: string, text: string, status: string | null }>>>}
 */
export async function listWakeTasks(tasksDir) {
  const dir = path.join(tasksDir, WAKE_PROJECT);
  let files;
  try {
    files = (await fs.readdir(dir)).filter((f) => WAKE_FILE_RE.test(f)).sort();
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return new Map();
    throw e;
  }
  /** @type {Map<string, any[]>} */
  const bySlug = new Map();
  for (const f of files) {
    const file = path.join(dir, f);
    const text = await fs.readFile(file, 'utf8');
    const slug = parseTaskField(text, 'Agent Wake');
    if (!slug) continue; // hand-written, not generated: not ours
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push({ name: `${WAKE_PROJECT}/${f}`, file, text, status: parseTaskField(text, 'Status') });
  }
  return bySlug;
}

/** @param {Array<{ status: string | null }>} tasks @returns {'paused' | 'running' | 'mixed'} */
function stateOf(tasks) {
  const paused = tasks.filter((t) => t.status === PAUSED).length;
  if (paused === tasks.length) return 'paused';
  return paused === 0 ? 'running' : 'mixed';
}

/**
 * With `agentsDir`, each agent also carries `lastRun`: its last run from AGENTS/<slug>/runs/INDEX.md
 * (agent-wake.js#lastRunOf), null when it never ran. A task's `Last Run` field is NOT that: it is
 * also the time the task was created, played or re-scheduled.
 * @param {string} tasksDir @param {string} [agentsDir]
 * @returns {Promise<Array<{ slug: string, state: 'paused' | 'running' | 'mixed', tasks: Array<{ name: string, status: string | null }>,
 *   lastRun?: { at: string, kind: string, status: string } | null }>>}
 */
export async function wakeState(tasksDir, agentsDir) {
  const out = [];
  for (const [slug, tasks] of [...(await listWakeTasks(tasksDir)).entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const entry = { slug, state: stateOf(tasks), tasks: tasks.map((t) => ({ name: t.name, status: t.status })) };
    if (agentsDir) {
      let index = '';
      try {
        index = await fs.readFile(runsIndexFile(agentsDir, slug), 'utf8');
      } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
      }
      entry.lastRun = lastRunOf(index);
    }
    out.push(entry);
  }
  return out;
}

/** The groups a call acts on: one slug (404 when it has no wake tasks) or every agent. */
async function select(tasksDir, slug) {
  const all = await listWakeTasks(tasksDir);
  if (slug === undefined) return [...all.entries()];
  const tasks = all.get(slug);
  if (!tasks) throw new WakePauseError(`Agent "${slug}" has no wake tasks`, 404);
  return [[slug, tasks]];
}

/**
 * Pause every wake task of `slug` (or of every agent when `slug` is omitted).
 * @param {string} tasksDir @param {string} [slug]
 * @returns {Promise<{ changed: string[], skipped: Array<{ name: string, reason: string }> }>}
 */
export async function pauseWake(tasksDir, slug) {
  const writes = [];
  const res = { changed: [], skipped: [] };
  for (const [, tasks] of await select(tasksDir, slug)) {
    for (const t of tasks) {
      if (t.status === RUNNING) {
        res.skipped.push({ name: t.name, reason: 'running now' });
        continue;
      }
      if (t.status === PAUSED) continue;
      if (!t.status) throw new WakePauseError(`Wake task ${t.name} has no Status; nothing was written`, 409);
      writes.push({ t, text: updateFieldInContent(updateFieldInContent(t.text, FROM, t.status), 'Status', PAUSED) });
    }
  }
  for (const { t, text } of writes) {
    await writeAtomic(t.file, text);
    res.changed.push(t.name);
  }
  return res;
}

/**
 * A paused wake task resumed at `now`: the status it had (never Pending), no missed slot owed,
 * `Paused From` dropped. See the header. An unrecognized `Schedule:` throws (isScheduleDue).
 * @param {string} text @param {string} from the task's `Paused From` @param {Date} now
 */
export function resumedContent(text, from, now) {
  let out = updateFieldInContent(text, 'Status', from === 'Pending' ? WAKE_IDLE_STATUS : from);
  const schedule = parseTaskField(text, 'Schedule');
  const lastRun = parseTaskField(text, 'Last Run');
  if (!lastRun || (schedule && isScheduleDue(schedule, lastRun, now))) {
    out = updateFieldInContent(out, 'Last Run', now.toISOString());
  }
  return removeFieldFromContent(out, FROM);
}

/**
 * Resume every paused wake task of `slug` (or of every agent): armed for its next slot, never run now.
 * @param {string} tasksDir @param {string} [slug] @param {Date} [now]
 * @returns {Promise<{ changed: string[], skipped: Array<{ name: string, reason: string }> }>}
 */
export async function playWake(tasksDir, slug, now = new Date()) {
  const writes = [];
  const missing = [];
  for (const [, tasks] of await select(tasksDir, slug)) {
    for (const t of tasks) {
      if (t.status !== PAUSED) continue;
      const from = parseTaskField(t.text, FROM);
      if (!from) {
        missing.push(t.name);
        continue;
      }
      writes.push({ t, text: resumedContent(t.text, from, now) });
    }
  }
  if (missing.length) {
    throw new WakePauseError(`Paused wake task(s) with no "${FROM}" field, cannot tell what to resume to; nothing was written: ${missing.join(', ')}`, 409);
  }
  const res = { changed: [], skipped: [] };
  for (const { t, text } of writes) {
    await writeAtomic(t.file, text);
    res.changed.push(t.name);
  }
  return res;
}
