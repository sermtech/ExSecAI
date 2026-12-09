/**
 * agent-wake-run.js -- what the supervisor does around a task with an `Agent Wake: <slug>`
 * header (a generated arming task, scripts/core/agent-wake.js): the weekly budget check
 * BEFORE the model starts, and the run record AFTER it finishes (decision Q1,
 * interviews/agents-phase0-decisions.md).
 *
 * The record (trigger, status, cost, the final answer, links) goes to
 * `AGENTS/<slug>/runs/<yyyy-MM-dd_HHmm>_<runId>/run.md`, plus one line per run in
 * `runs/INDEX.md`. Deliverables stay in the project they concern; the record only links them.
 * Paths come from scripts/core/agent-pack.js. Synchronous fs on purpose: the supervisor is a
 * one-shot process, not the dashboard.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { agentFile, runsDir } from '../core/agent-pack.js';
import { parseAgentFile } from '../core/agent-file.js';
import {
  indexLine, runsThisWeek, SKIPPED_BUDGET, WAKE_PROJECT, WAKE_FILE_RE, runNowFileName, isRunNowTask, runNowQueuedFresh,
} from '../core/agent-wake.js';
import { parseTaskField } from '../core/parse-task.js';
import { taskLockPath, lockPidOf, isProcessAlive } from '../core/locks.js';
import { ownedWorkspaces } from '../core/workspace-owners.js';

const INDEX = 'INDEX.md';

/** @param {string} file @returns {string} '' when absent */
function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return '';
    throw e;
  }
}

/** @param {string} agentsDir @param {string} slug @param {string} line */
function appendIndex(agentsDir, slug, line) {
  const dir = runsDir(agentsDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, INDEX);
  const had = readIfExists(file);
  fs.appendFileSync(file, `${had && !had.endsWith('\n') ? '\n' : ''}${line}\n`);
}

/**
 * This ISO week's run count against the agent's `budget_runs_per_week`.
 * @param {{ agentsDir: string, slug: string, now: Date }} o
 * @returns {{ budget: number, used: number, over: boolean }}
 */
export function wakeBudget({ agentsDir, slug, now }) {
  const { frontmatter } = parseAgentFile(fs.readFileSync(agentFile(agentsDir, slug), 'utf8'));
  const budget = Number(frontmatter.budget_runs_per_week);
  if (!Number.isInteger(budget)) throw new Error(`agent "${slug}": budget_runs_per_week is not a whole number`);
  const used = runsThisWeek(readIfExists(path.join(runsDir(agentsDir, slug), INDEX)), now);
  return { budget, used, over: used >= budget };
}

/**
 * The run did not start: append a `skipped: ...` line (the weekly budget unless `status` says
 * otherwise). A skipped line is never counted as a run (agent-wake.js#runsThisWeek).
 * @param {{ agentsDir: string, slug: string, kind: string, now: Date, status?: string, answer?: string }} o
 */
export function recordWakeSkipped({ agentsDir, slug, kind, now, status = SKIPPED_BUDGET, answer = 'over budget_runs_per_week' }) {
  if (!status.startsWith('skipped')) throw new Error(`recordWakeSkipped: status must start with "skipped", got "${status}"`);
  appendIndex(agentsDir, slug, indexLine({ time: now.toISOString(), kind, status, answer }));
}

/**
 * The PID of the LIVE process holding a task's lock (core/locks.js#taskLockPath), or null: no
 * lock, or its process is gone. Synchronous, so it lives here with the supervisor's other sync
 * fs; the dashboard has its own async reader (core/agent-run-now.js).
 * @param {string} taskPath @param {string} memoryDir
 * @returns {number | null}
 */
export function liveTaskLockPid(taskPath, memoryDir) {
  const text = readIfExists(taskLockPath(taskPath, memoryDir));
  const pid = text ? lockPidOf(text) : null;
  return pid !== null && isProcessAlive(pid) ? pid : null;
}

/**
 * ONE WAKE RUN PER AGENT WHEN A RUN NOW IS INVOLVED. Asked by the supervisor while it HOLDS the
 * lock of the wake task it is about to run, so two runs that start together each see the other's
 * lock and both stand down (no run) rather than both proceed (two paid runs).
 *  - a scheduled wake-up stands down while the agent's Run now task is queued (and fresh) or its
 *    lock is held by a live process;
 *  - a Run now stands down while the lock of any scheduled wake task of that agent is held live.
 * Two scheduled wake-ups of one agent are not this rule's business (they may overlap, as before).
 * @param {{ tasksDir: string, memoryDir: string, slug: string, taskContent: string, now: Date }} o
 * @returns {{ status: string, reason: string } | null} null = no conflict
 */
export function wakeConflict({ tasksDir, memoryDir, slug, taskContent, now }) {
  const dir = path.join(tasksDir, WAKE_PROJECT);
  if (isRunNowTask(taskContent)) {
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => WAKE_FILE_RE.test(f)).sort();
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
    }
    for (const f of files) {
      const file = path.join(dir, f);
      if (parseTaskField(readIfExists(file), 'Agent Wake') !== slug) continue;
      if (liveTaskLockPid(file, memoryDir) !== null) {
        return { status: 'skipped: scheduled wake running', reason: `a scheduled wake-up of ${slug} (${f}) is running` };
      }
    }
    return null;
  }
  const file = path.join(dir, runNowFileName(slug));
  const text = readIfExists(file);
  if (text && isRunNowTask(text) && (runNowQueuedFresh(text, now) || liveTaskLockPid(file, memoryDir) !== null)) {
    return { status: 'skipped: run now', reason: `a Run now of ${slug} is queued or running` };
  }
  return null;
}

/** `<yyyy-MM-dd_HHmm>`, local time. @param {Date} d */
function stamp(d) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}`;
}

/**
 * Write the run record and the INDEX line. Returns the run folder.
 * @param {{ agentsDir: string, slug: string, kind: string, status: string, costUsd: number, answer: string,
 *   taskName: string, outputDir: string, deliverablesDir: string, now: Date, runId?: string }} o
 */
export function recordWakeRun({ agentsDir, slug, kind, status, costUsd, answer, taskName, outputDir, deliverablesDir, now, runId = crypto.randomBytes(4).toString('hex') }) {
  const dir = path.join(runsDir(agentsDir, slug), `${stamp(now)}_${runId}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run.md'), [
    `# Run ${runId} -- ${slug}`,
    '',
    `Trigger: ${kind}`,
    `Task: ${taskName}`,
    `Status: ${status}`,
    `Cost: $${Number(costUsd || 0).toFixed(4)}`,
    `Time: ${now.toISOString()}`,
    `Log: ${outputDir}`,
    `Outputs: ${deliverablesDir}`,
    '',
    '## Final answer',
    '',
    answer || '(none)',
    '',
  ].join('\n'));
  appendIndex(agentsDir, slug, indexLine({ time: now.toISOString(), kind, status, answer }));
  return dir;
}

/**
 * The workspace records an agent owns, from CONFIG/workspaces.json (none when the file does not
 * exist yet; one that cannot be parsed throws).
 * @param {string} configDir @param {string} slug
 */
export function ownedProjectsFor(configDir, slug) {
  const raw = readIfExists(path.join(configDir, 'workspaces.json'));
  return ownedWorkspaces(raw ? JSON.parse(raw) : { workspaces: {} }, slug);
}

/**
 * The agent's display name: the `# Agent: <Name>` heading of its agent.md.
 * @param {string} agentsDir @param {string} slug
 */
export function agentDisplayName(agentsDir, slug) {
  const { body } = parseAgentFile(fs.readFileSync(agentFile(agentsDir, slug), 'utf8'));
  const m = body.match(/^# Agent:\s*(.+?)\s*$/m);
  if (!m) throw new Error(`AGENTS/${slug}/agent.md has no "# Agent: <Name>" heading`);
  return m[1];
}
