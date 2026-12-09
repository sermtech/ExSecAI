/**
 * agent-wake-sync.js -- make TASKS/AGENTS/agent-*.md equal what every VALID agent pack's
 * `wake_` keys generate (scripts/core/agent-wake.js#wakeTasksFor).
 *
 * - A pack with errors is skipped and reported, and its generated tasks are LEFT EXACTLY AS
 *   THEY ARE: neither rewritten nor removed. A broken pack does not run anyway (every load
 *   validates it and throws before a model is called, agent-role.js#loadAgentRole), and
 *   deleting its tasks would throw away what only they hold -- Status, Last Run and a pause
 *   (`Paused From`) -- so a repaired pack would come back as new tasks, un-paused.
 * - A task is removed only when no pack asks for it: its pack is gone, or is valid and no
 *   longer has that wake entry. Only files that carry an `Agent Wake:` header are ever
 *   removed, so a hand-written file in TASKS/AGENTS survives.
 * - The scheduler owns `Status`, `Last Run` and `Failure Reason` in a task file, and pausing
 *   (agent-wake-pause.js) owns `Paused From`. They are carried over from the existing file, so a
 *   regeneration (and `check`) never reads them as drift.
 * - A NEW task is born idle and armed from now (agent-wake.js#WAKE_IDLE_STATUS, #wakeIdleContent:
 *   `Status: Completed` + `Last Run: <now>`), never `Pending`: a supervisor sweep runs every
 *   Pending task at once, so a new agent, a new wake entry or a restored pack would make a paid
 *   run off schedule. Only the task's own trigger fires it (reasons: agent-wake.js).
 * - A task whose `Schedule:` CHANGED (an edited entry, or entries reordered so a file gets
 *   another entry's schedule) is armed from now too: `Last Run` becomes max(its Last Run, now).
 *   Its old Last Run was measured against the old schedule, so the new one could be "due" at
 *   once and the next sweep would run it.
 * - The trigger daemon keeps what an email task has seen in MEMORY/triggers
 *   (trigger-parser.js#triggerStatePath). That file is deleted when the email wake task is
 *   removed, or when its account or query changed: the daemon primes a task with no state, so
 *   mail that arrived before the task (re)appeared never fires it.
 * - A task that is NEW for an agent whose existing wake tasks are all Paused is created Paused
 *   (`Paused From: Completed`), so editing a paused agent's schedule does not arm it.
 * - The Run now task (`run-now-<slug>.md`) and output folder of an agent whose pack is GONE are
 *   removed too, unless that run can still happen: then it is left and listed in `kept`
 *   (agent-run-now.js#removeOrphanRunNow).
 * - `check: true` writes nothing; `drift` lists what a real run would change.
 * - The TASKS/AGENTS project must be registered and enabled in CONFIG/projects-config.json
 *   (task-scanner.js scans only registered folders). The write is atomic and keeps every
 *   other entry. A config that cannot be parsed stops the sync rather than being replaced.
 *
 * Async fs only: the dashboard calls this on request paths (test/no-new-sync-io.test.js).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readAdvancedSettingsAsync } from './file-ops.js';
import { listPacks, checkPack, agentFile } from './agent-pack.js';
import { parseAgentFile } from './agent-file.js';
import { parseTaskField, updateFieldInContent } from './parse-task.js';
import { projectsConfigPath } from './task-scanner.js';
import { triggerStatePath } from './trigger-parser.js';
import { wakeTasksFor, wakeIdleContent, WAKE_PROJECT, WAKE_FILE_RE, WAKE_IDLE_STATUS } from './agent-wake.js';
import { listWakeTasks, writeAtomic } from './agent-wake-pause.js';
import { removeOrphanRunNow } from './agent-run-now.js';

const NOT_FOUND = 'ENOENT';

/** @param {string} file @returns {Promise<string | null>} null when the file does not exist */
async function readOrNull(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === NOT_FOUND) return null;
    throw e;
  }
}

/**
 * The generated text with the scheduler-owned lines of the file already on disk.
 * @param {string} generated @param {string | null} existing
 */
export function carryOwnedFields(generated, existing) {
  if (existing === null) return generated;
  let out = generated;
  const status = parseTaskField(existing, 'Status');
  if (status) out = updateFieldInContent(out, 'Status', status);
  // Each lands right after Status, so the LAST inserted comes first: Last Run, then Paused From,
  // gives `Status / Paused From / Last Run` -- the order agent-wake-pause.js produces on a run task.
  const lastRun = parseTaskField(existing, 'Last Run');
  if (lastRun) out = updateFieldInContent(out, 'Last Run', lastRun);
  const pausedFrom = parseTaskField(existing, 'Paused From');
  if (pausedFrom) out = updateFieldInContent(out, 'Paused From', pausedFrom);
  const failures = existing.match(/^Failure Reason:.*$/gm);
  if (failures) out = `${out.trimEnd()}\n${failures.join('\n')}\n`;
  return out;
}

/** Delete the trigger daemon's state of a wake task (absent is fine). @param {string} memoryDir @param {string} fileName */
async function forgetTrigger(memoryDir, fileName) {
  await fs.rm(triggerStatePath(memoryDir, `${WAKE_PROJECT}/${fileName}`), { force: true });
}

/**
 * @param {string} configDir
 * @returns {Promise<{ config: Record<string, any> }>}
 */
async function readProjectsConfig(configDir) {
  const file = projectsConfigPath(configDir);
  const raw = await readOrNull(file);
  if (raw === null) return { config: { General: { enabled: true, order: 0 } } };
  try {
    return { config: JSON.parse(raw) };
  } catch (e) {
    throw new Error(`projects-config.json at ${file} cannot be parsed (${/** @type {Error} */ (e).message}); fix it by hand, the sync will not overwrite it`);
  }
}

/**
 * @param {{ dataRoot: string, agentsDir: string, tasksDir: string, configDir: string, memoryDir: string,
 *   check?: boolean, now?: Date }} o  memoryDir: where task locks live (a Run now that is running is
 *   not removed); now: the creation time stamped on a new task
 * @returns {Promise<{ written: string[], removed: string[], unchanged: string[], drift: string[],
 *   skipped: Array<{ slug: string, errors: string[] }>, kept: Array<{ name: string, reason: string }>,
 *   projectAdded: boolean }>}
 */
export async function syncAgentWakeTasks({ dataRoot, agentsDir, tasksDir, configDir, memoryDir, check = false, now = new Date() }) {
  if (!memoryDir) throw new Error('syncAgentWakeTasks: memoryDir is required (the task locks live there)');
  const dir = path.join(tasksDir, WAKE_PROJECT);
  const maxBodyChars = (await readAdvancedSettingsAsync(dataRoot)).agent_role_max_chars;
  const res = { written: [], removed: [], unchanged: [], drift: [], skipped: [], kept: [], projectAdded: false };
  const nowIso = now.toISOString();

  /** @type {Map<string, string>} fileName -> generated text */
  const expected = new Map();
  /** @type {Map<string, string>} fileName -> slug */
  const slugOf = new Map();
  // Agents whose wake tasks on disk are all Paused: what a new task of theirs must start as.
  const pausedSlugs = new Set([...(await listWakeTasks(tasksDir)).entries()]
    .filter(([, tasks]) => tasks.every((t) => t.status === 'Paused')).map(([slug]) => slug));
  const packs = await listPacks(agentsDir);
  for (const slug of packs) {
    const errors = (await checkPack(agentsDir, slug, { availableSkills: null, maxBodyChars }))
      .filter((f) => f.level === 'error').map((f) => `${f.where}: ${f.message}`);
    if (errors.length) {
      res.skipped.push({ slug, errors });
      continue;
    }
    const { frontmatter } = parseAgentFile(await fs.readFile(agentFile(agentsDir, slug), 'utf8'));
    for (const t of wakeTasksFor(slug, frontmatter)) {
      expected.set(t.fileName, t.text);
      slugOf.set(t.fileName, slug);
    }
  }

  for (const [fileName, generated] of expected) {
    const file = path.join(dir, fileName);
    const existing = await readOrNull(file);
    let text = carryOwnedFields(generated, existing);
    if (existing !== null) {
      const schedule = parseTaskField(generated, 'Schedule');
      if (schedule && schedule !== parseTaskField(existing, 'Schedule')) {
        const had = Date.parse(parseTaskField(existing, 'Last Run') ?? '');
        text = updateFieldInContent(text, 'Last Run', had > now.getTime() ? new Date(had).toISOString() : nowIso);
      }
    }
    if (existing === null) {
      text = wakeIdleContent(generated, nowIso);
      if (pausedSlugs.has(/** @type {string} */ (slugOf.get(fileName)))) {
        text = updateFieldInContent(updateFieldInContent(text, 'Paused From', WAKE_IDLE_STATUS), 'Status', 'Paused');
      }
    }
    if (existing === text) {
      res.unchanged.push(fileName);
      continue;
    }
    res.drift.push(`${WAKE_PROJECT}/${fileName}: ${existing === null ? 'missing' : 'differs from agent.md'}`);
    // A new email task, or one whose account or query changed, starts from the mail of now.
    const mailChanged = parseTaskField(generated, 'Trigger') && (existing === null
      || ['Trigger', 'Trigger Account', 'Trigger Match'].some((k) => parseTaskField(existing, k) !== parseTaskField(generated, k)));
    if (!check && mailChanged) await forgetTrigger(memoryDir, fileName);
    if (!check) await writeAtomic(file, text);
    res.written.push(fileName);
  }

  let present = [];
  try {
    present = (await fs.readdir(dir)).filter((f) => WAKE_FILE_RE.test(f));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== NOT_FOUND) throw e;
  }
  const broken = new Set(res.skipped.map((s) => s.slug));
  for (const fileName of present) {
    if (expected.has(fileName)) continue;
    const file = path.join(dir, fileName);
    const stale = await fs.readFile(file, 'utf8');
    const slug = parseTaskField(stale, 'Agent Wake');
    if (!slug) continue; // not generated: not ours
    if (broken.has(slug)) continue; // its pack has errors: nothing of it is touched until it is fixed
    res.drift.push(`${WAKE_PROJECT}/${fileName}: stale (no pack asks for it)`);
    if (!check) {
      await fs.unlink(file);
      if (parseTaskField(stale, 'Trigger')) await forgetTrigger(memoryDir, fileName);
    }
    res.removed.push(fileName);
  }

  const orphans = await removeOrphanRunNow({ tasksDir, memoryDir, packs, now, check });
  for (const fileName of orphans.removed) {
    res.drift.push(`${WAKE_PROJECT}/${fileName}: stale (its agent is gone)`);
    res.removed.push(fileName);
  }
  res.kept = orphans.kept;

  if (expected.size) {
    const { config } = await readProjectsConfig(configDir);
    if (!config[WAKE_PROJECT] || config[WAKE_PROJECT].enabled !== true) {
      const order = config[WAKE_PROJECT]?.order
        ?? Math.max(0, ...Object.values(config).map((p) => (Number.isFinite(p?.order) ? p.order : 0))) + 1;
      res.drift.push(`projects-config.json: no enabled ${WAKE_PROJECT} entry`);
      if (!check) {
        await writeAtomic(projectsConfigPath(configDir), JSON.stringify({ ...config, [WAKE_PROJECT]: { ...config[WAKE_PROJECT], enabled: true, order } }, null, 2));
      }
      res.projectAdded = true;
    }
  }
  return res;
}
