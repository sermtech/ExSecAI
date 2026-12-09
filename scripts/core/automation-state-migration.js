/**
 * Copy an automation's remembered state from where the task-output layout kept it
 * (`TASKS/.../<task>_output/`) to where the folder layout keeps it
 * (`AUTOMATIONS/<name>/state/<slot>/`). Phase 2 of the visual automation builder,
 * `docs/plans/2026-09-28-visual-automation-builder-phase2-spec.md`.
 *
 * COPIES, NEVER MOVES: the old files stay until the owner deletes them, so a
 * wrong slot costs a re-copy and not a lost cursor. It REFUSES to overwrite --
 * a destination that already exists means the automation has run under the new
 * layout, and its newer state must not be clobbered by an older copy. The check
 * covers every file before the first one is written, so a refusal leaves nothing
 * half-migrated.
 *
 * Only tasks whose `Automation:` resolves to an `AUTOMATIONS/` form are touched;
 * a `WORKFLOWS/<name>/workflow.json` automation keeps its old layout.
 *
 * Path arithmetic and file copies only: no TypeScript, so a script or the
 * dashboard can import it without a loader.
 */

import fs from 'fs';
import path from 'path';

import { assertAutomationName, automationSlot, resolveAutomationForms, resolveAutomationSlotDir } from './automation-paths.js';
import { parseTaskField } from './parse-task.js';

/** The three things the old layout kept beside a task's output. */
const STATE_ITEMS = ['automation-state.json', 'automation-writes', 'automation-notifies'];
const TASK_SCAN_DEPTH = 3;

function taskFiles(dir, depth) {
  if (depth < 0 || !fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
    else if (entry.isDirectory() && !entry.name.endsWith('_output')) out.push(...taskFiles(full, depth - 1));
  }
  return out;
}

function filesUnder(root) {
  const stat = fs.statSync(root);
  if (stat.isFile()) return [''];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((e) => (
    e.isDirectory()
      ? filesUnder(path.join(root, e.name)).map((rel) => path.join(e.name, rel))
      : [e.name]
  ));
}

/**
 * @param {string} dataRoot
 * @returns {Array<{task: string, automation: string, slot: string, copies: Array<{from: string, to: string}>}>}
 *   one entry per automation task; `copies` may be empty (nothing to migrate)
 */
export function planStateMigration(dataRoot) {
  const tasksDir = path.join(dataRoot, 'TASKS');
  const plan = [];
  for (const file of taskFiles(tasksDir, TASK_SCAN_DEPTH).sort()) {
    const content = fs.readFileSync(file, 'utf8');
    if (parseTaskField(content, 'Type') !== 'automation') continue;
    const task = path.relative(tasksDir, file).replace(/\\/g, '/');
    const automation = parseTaskField(content, 'Automation');
    if (!automation) throw new Error(`task "${task}" is Type: automation but has no "Automation:" field`);
    assertAutomationName(automation);
    const forms = resolveAutomationForms(dataRoot, automation);
    if (!forms.hasModule && !forms.hasSplit) continue; // a WORKFLOWS automation: layout unchanged

    const slot = automationSlot(task);
    const slotDir = resolveAutomationSlotDir(dataRoot, automation, slot);
    const oldDir = file.replace(/\.md$/, '_output');
    const copies = [];
    for (const item of STATE_ITEMS) {
      const from = path.join(oldDir, item);
      if (!fs.existsSync(from)) continue;
      for (const rel of filesUnder(from)) {
        copies.push({ from: path.join(from, rel), to: path.join(slotDir, item, rel) });
      }
    }
    plan.push({ task, automation, slot, copies });
  }
  return plan;
}

/** Human-readable plan, one block per task. */
export function renderStateMigration(plan) {
  if (plan.length === 0) return 'no Type: automation task points at an AUTOMATIONS/ automation; nothing to migrate.';
  return plan.map((p) => [
    `${p.task}  ->  AUTOMATIONS/${p.automation}/state/${p.slot}/`,
    ...(p.copies.length === 0 ? ['  (no old state to copy)'] : p.copies.map((c) => `  copy ${c.from}\n    -> ${c.to}`)),
  ].join('\n')).join('\n');
}

/**
 * Perform a plan from `planStateMigration`. Throws, writing nothing, if any
 * destination already exists.
 *
 * @returns {number} files copied
 */
export function executeStateMigration(plan) {
  const copies = plan.flatMap((p) => p.copies);
  const taken = copies.filter((c) => fs.existsSync(c.to));
  if (taken.length > 0) {
    throw new Error(
      `refusing to overwrite ${taken.length} existing file(s); nothing was copied:\n  ${taken.map((c) => c.to).join('\n  ')}`,
    );
  }
  for (const { from, to } of copies) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  return copies.length;
}
