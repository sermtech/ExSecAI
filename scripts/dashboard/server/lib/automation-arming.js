/**
 * automation-arming.js -- the TASKS/ files that arm an automation, read and written
 * for the canvas's When panel.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS A THIN LAYER OVER THE TASK SYSTEM, NOT A SECOND ONE
 * ---------------------------------------------------------------------------
 *
 * An automation is armed by an ordinary `Type: automation` task, and the
 * scheduler, the trigger daemon and `parse-task` already know that format
 * (`docs/plans/2026-09-28-visual-automation-builder-phase2-spec.md`, "Deviation").
 * So this module edits those files with the same field writers everything else
 * uses (`updateFieldInContent`) and validates a change with the same parsers the
 * daemons will apply to it (`parseScheduleString`, `parseTriggerConfig`). It adds
 * no trigger kind and no scheduler.
 *
 * ---------------------------------------------------------------------------
 * THREE THINGS IT REFUSES ON PURPOSE
 * ---------------------------------------------------------------------------
 *
 *  - `Approved Plan` is never written here. Only an approval (the plan CLI) writes
 *    it, because a field a canvas could set is a field that can approve a plan
 *    nobody read.
 *  - A task that does not name THIS automation is never touched: a client naming
 *    another automation's task, or any other task, gets a refusal and no write.
 *  - A new arming task always starts `Paused`, because a task armed before its plan
 *    is approved fails its first run by design.
 *
 * ---------------------------------------------------------------------------
 * A TASK NOTHING SCANS IS THE DEFECT THIS REPO KEEPS SHIPPING
 * ---------------------------------------------------------------------------
 *
 * `task-scanner.js` discovers a subfolder of TASKS/ only when it is registered in
 * CONFIG/projects-config.json, so a file written into an unregistered folder is
 * silently never scheduled. Creating an arming task therefore registers the
 * `Automations` project, and every entry reports `scanned` -- whether the scheduler
 * and the trigger daemon can see it right now (false when the owner disabled the
 * project, which this never overrides).
 *
 * File name: `<name>__<slug>.md`, NOT the plan's `<name>--<slug>.md`. A task name
 * becomes a state slot (`core/automation-paths.js#automationSlot`), which refuses a
 * segment containing `--` so the mapping stays one to one; a `--` file name would
 * arm a task whose every run then refuses. The slot rule is applied to the name
 * before anything is written.
 */

import fs from 'fs';
import path from 'path';

import { atomicWrite } from '../../../core/file-ops.js';
import {
  parseTaskField,
  removeFieldFromContent,
  updateFieldInContent,
} from '../../../core/parse-task.js';
import { parseScheduleString } from '../../../core/schedule-parser.js';
import {
  loadProjectsConfig,
  resolveTaskPath,
  saveProjectsConfig,
} from '../../../core/task-scanner.js';
import { parsePollMs, parseTriggerConfig } from '../../../core/trigger-parser.js';
import { automationSlot } from '../../../core/automation-paths.js';
import { AutomationError } from './automation-error.js';

/** The project folder arming tasks are created in, and registered as. */
export const ARMING_PROJECT = 'Automations';

/** Every task field the When panel reads. The write allow-list is this minus `Approved Plan`. */
export const ARMING_FIELDS = Object.freeze([
  'Status', 'Schedule', 'Trigger', 'Trigger Account', 'Trigger Match', 'Trigger Poll',
  'Trigger Token', 'Automation Account', 'Approved Plan',
]);

const WRITABLE = ARMING_FIELDS.filter((f) => f !== 'Approved Plan');
const STATUSES = ['Pending', 'Paused'];
const TRIGGERS = ['email', 'webhook'];
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SLUG_MAX = 40;
const VALUE_MAX = 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The token is the only auth on the webhook endpoint and sits in a URL path. */
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const GENERAL = 'General';

/** How deep under TASKS/ a task file may sit: `TASKS/<project>/<task>.md`. */
const TASK_SCAN_DEPTH = 3;

/**
 * Task files under TASKS/, to `depth` levels. `_output` directories are skipped:
 * they hold runs, not tasks, and a scheduled task accumulates one per day.
 */
export function taskFiles(dir, depth = TASK_SCAN_DEPTH) {
  if (depth === 0 || !fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith('.md')) out.push(full);
    else if (e.isDirectory() && !e.name.endsWith('_output')) out.push(...taskFiles(full, depth - 1));
  }
  return out;
}

/**
 * Every task whose `Type: automation` + `Automation:` name `<name>`, as
 * `{task, file, content}`. `task` is the name the scanner uses: forward slashes,
 * relative to TASKS/ (`Personal/priority-inbox.md`, or `x.md` for a root-level task).
 */
export function automationTasks(tasksDir, name) {
  const found = [];
  for (const file of taskFiles(tasksDir)) {
    const content = fs.readFileSync(file, 'utf8');
    if (parseTaskField(content, 'Type') !== 'automation' || parseTaskField(content, 'Automation') !== name) continue;
    found.push({ task: path.relative(tasksDir, file).replaceAll('\\', '/'), file, content });
  }
  return found.sort((a, b) => a.task.localeCompare(b.task));
}

const projectOf = (task) => (task.includes('/') ? task.slice(0, task.indexOf('/')) : GENERAL);

/** Can the scheduler and the trigger daemon see a task in this project right now? */
function isScanned(configDir, task) {
  const project = projectOf(task);
  const config = loadProjectsConfig(configDir);
  if (project === GENERAL) return (config[GENERAL] ?? { enabled: true }).enabled !== false;
  return Boolean(config[project]) && config[project].enabled !== false;
}

/** One arming task as the panel reads it. */
function entryOf({ task, content }, { planHash, configDir }) {
  const fields = Object.fromEntries(ARMING_FIELDS.map((f) => [f, parseTaskField(content, f)]));
  return { task, fields, approved: fields['Approved Plan'] !== null && fields['Approved Plan'] === planHash, scanned: isScanned(configDir, task) };
}

/**
 * `GET /:name/arming`.
 * @param {{tasksDir: string, configDir: string, name: string, planHash: string}} args
 */
export function readArming({ tasksDir, configDir, name, planHash }) {
  return { planHash, tasks: automationTasks(tasksDir, name).map((t) => entryOf(t, { planHash, configDir })) };
}

/**
 * The arming task `taskName` of automation `name`, or a refusal: 400 for a name
 * that is not a task path, 404 for no such task, 409 for a task that names some
 * other automation (or none). The ONLY way a request's task name becomes a file.
 */
export function ownTask({ tasksDir, name, taskName }) {
  if (typeof taskName !== 'string' || taskName.trim() === '' || taskName.length > 300) {
    throw new AutomationError('"task" must be a task name such as "Automations/demo__morning.md"', 400);
  }
  let task = taskName.replaceAll('\\', '/');
  // `General/x.md` and `x.md` are ONE task (task-scanner.js#resolveTaskPath).
  if (task.startsWith(`${GENERAL}/`)) task = task.slice(GENERAL.length + 1);
  if (!task.endsWith('.md')) throw new AutomationError(`"${taskName}" is not a task file (.md)`, 400);
  const mine = automationTasks(tasksDir, name).find((t) => t.task === task);
  if (mine) return mine;

  let file;
  try {
    file = resolveTaskPath(tasksDir, task);
  } catch (err) {
    throw new AutomationError(err.message, 400);
  }
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    throw new AutomationError(
      `task "${taskName}" does not name automation "${name}" (Type: automation, Automation: ${name}), so it is not this automation's to change`,
      409,
    );
  }
  throw new AutomationError(`no task "${taskName}"`, 404);
}

const hasControl = (v) => /[\u0000-\u001f\u007f]/.test(v);

/** Validate the `fields` of a write. Returns `[[key, value|null], ...]`; throws 4xx. */
function checkFields(fields) {
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new AutomationError('"fields" must be an object of task field -> value (null removes a field)', 400);
  }
  const out = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'Approved Plan') {
      throw new AutomationError('"Approved Plan" cannot be written here: only approving the plan writes it', 422);
    }
    if (!WRITABLE.includes(key)) {
      throw new AutomationError(`"${key}" is not an arming field (allowed: ${WRITABLE.join(', ')})`, 422);
    }
    if (value === null) {
      if (key === 'Status') throw new AutomationError('"Status" cannot be removed; set it to Pending or Paused', 422);
      out.push([key, null]);
      continue;
    }
    if (typeof value !== 'string' || value.trim() === '' || value.length > VALUE_MAX || hasControl(value)) {
      throw new AutomationError(`"${key}" must be a non-empty single-line string of at most ${VALUE_MAX} characters, or null to remove it`, 422);
    }
    const v = value.trim();
    try {
      if (key === 'Status' && !STATUSES.includes(v)) throw new Error(`must be one of ${STATUSES.join(', ')}`);
      if (key === 'Schedule' && parseScheduleString(v) === null) throw new Error('is not a schedule the scheduler understands (an RRULE, "daily at 9:00", "every 2 hours", "weekly on monday at 9:00")');
      if (key === 'Trigger' && !TRIGGERS.includes(v)) throw new Error(`must be one of ${TRIGGERS.join(', ')}`);
      if (key === 'Trigger Poll') parsePollMs(v);
      if ((key === 'Trigger Account' || key === 'Automation Account') && !EMAIL_RE.test(v)) throw new Error('must be an email address');
      if (key === 'Trigger Token' && !TOKEN_RE.test(v)) throw new Error('must be 16 to 128 letters, digits, "_" or "-" (it is the only auth on the webhook URL)');
    } catch (err) {
      throw new AutomationError(`"${key}" ${err.message}`, 422);
    }
    out.push([key, v]);
  }
  return out;
}

/** Apply validated field changes to task text. */
function applyFields(content, changes) {
  let next = content;
  for (const [key, value] of changes) {
    next = value === null ? removeFieldFromContent(next, key) : updateFieldInContent(next, key, value);
  }
  return next;
}

/** The trigger parser is what the daemon will run: a change it would throw on is refused now. */
function assertTriggerParses(content) {
  try {
    parseTriggerConfig(content);
  } catch (err) {
    throw new AutomationError(err.message, 422);
  }
}

/** Register the `Automations` project so the scanner discovers it. Never overrides a disabled one. */
function ensureProjectRegistered(configDir) {
  const config = loadProjectsConfig(configDir);
  if (config[ARMING_PROJECT]) return;
  const maxOrder = Math.max(0, ...Object.values(config).map((c) => c.order ?? 0));
  config[ARMING_PROJECT] = { enabled: true, order: maxOrder + 1 };
  saveProjectsConfig(configDir, config);
}

/**
 * `PUT /:name/arming`: edit one task's fields (`task`) or create one (`slug`).
 *
 * @param {object} args
 * @param {string} args.tasksDir
 * @param {string} args.configDir
 * @param {string} args.name
 * @param {string} args.planHash
 * @param {{task?: unknown, slug?: unknown, fields?: unknown}} args.input
 * @param {(taskName: string) => void} [args.onWritten] called after a write, so the scheduler can pick it up
 * @returns {{created: boolean, entry: object}}
 */
export function writeArming({ tasksDir, configDir, name, planHash, input, onWritten = () => {} }) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new AutomationError('the request body must be {task | slug, fields}', 400);
  }
  const hasTask = input.task !== undefined && input.task !== null;
  const hasSlug = input.slug !== undefined && input.slug !== null;
  if (hasTask === hasSlug) {
    throw new AutomationError('send exactly one of "task" (edit that task) or "slug" (create a new arming task)', 400);
  }
  const changes = checkFields(input.fields);

  if (hasTask) {
    const own = ownTask({ tasksDir, name, taskName: input.task });
    const next = applyFields(own.content, changes);
    assertTriggerParses(next);
    if (next !== own.content) {
      atomicWrite(own.file, next);
      onWritten(own.task);
    }
    return { created: false, entry: entryOf({ task: own.task, content: next }, { planHash, configDir }) };
  }

  const slug = input.slug;
  if (typeof slug !== 'string' || slug.length > SLUG_MAX || !SLUG_RE.test(slug)) {
    throw new AutomationError(`"slug" must be lower-case letters and digits joined by single hyphens, at most ${SLUG_MAX} characters`, 422);
  }
  const status = changes.find(([k]) => k === 'Status');
  if (status && status[1] !== 'Paused') {
    throw new AutomationError('a new arming task starts Paused: approve the plan, then arm it with a second request', 422);
  }
  const task = `${ARMING_PROJECT}/${name}__${slug}.md`;
  try {
    automationSlot(task);
  } catch (err) {
    throw new AutomationError(err.message, 422);
  }
  const header = [
    `# ${name} (${slug})`,
    '',
    'Status: Paused',
    'Priority: Medium',
    'Type: automation',
    `Automation: ${name}`,
    '',
    `Arms AUTOMATIONS/${name}/. Edit it from the automation's When panel; the graph runs, not this text.`,
    '',
  ].join('\n');
  const content = applyFields(header, changes.filter(([k]) => k !== 'Status'));
  assertTriggerParses(content);

  const file = resolveTaskPath(tasksDir, task);
  ensureProjectRegistered(configDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') throw new AutomationError(`task "${task}" already exists; edit it with {task: "${task}", fields}`, 409);
    throw err;
  }
  onWritten(task);
  return { created: true, entry: entryOf({ task, content }, { planHash, configDir }) };
}
