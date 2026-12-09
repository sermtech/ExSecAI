/**
 * Smoke: recurring tasks survive the removal of Journal mode.
 *
 * Runs the REAL `node scripts/supervisor.js` (a bare sweep, no --task) against a
 * throwaway DATA_ROOT and asserts on the FILESYSTEM afterwards -- not on log
 * text, which would pass on a supervisor that printed the right thing and wrote
 * nothing.
 *
 * The sweep is allowed to reach the agent and fail there (no API key is
 * supplied). That is deliberate: every assertion here is about selection and
 * re-arming, which happen in getPendingTasks BEFORE any model is called. No
 * model is ever reached, so this costs nothing.
 *
 * NEVER point this at D:\ExSecAI-Data -- see the 2026-07-27 record (662 MB of
 * user downloads destroyed by a live retention sweep).
 *
 * Usage: node test/manual/recurring-rearm-smoke.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOUR = 60 * 60 * 1000;

let pass = 0;
let fail = 0;
function check(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ` -- ${detail}` : ''}`); }
}

function field(content, key) {
  const m = content.match(new RegExp(`^${key}:\\s*(.+)$`, 'mi'));
  return m ? m[1].trim() : null;
}

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-rearm-'));
console.log(`DATA_ROOT: ${dataRoot}\n`);

// GENERAL, not a made-up project name: discoverProjects only walks TASKS
// subdirectories that are registered in CONFIG/projects-config.json, and
// ensure-workspace seeds PROMPTS / GENERAL / SELF. Fixtures anywhere else are
// invisible to the sweep, which reads as "the supervisor ignored my task".
const tasksDir = path.join(dataRoot, 'TASKS', 'GENERAL');
fs.mkdirSync(tasksDir, { recursive: true });

const twoHoursAgo = new Date(Date.now() - 2 * HOUR).toISOString();
const justNow = new Date().toISOString();

const fixtures = {
  // AC1 + AC2: due -> re-armed to Pending, Last Run stamped, then selected
  'due-recurring.md': [
    'Status: Completed', 'Priority: Medium', 'Schedule: every 1 Hours',
    `Last Run: ${twoHoursAgo}`, 'Journal: true', 'Always Open: true', '',
    '# Due recurring', '', 'Body.', '',
  ].join('\n'),
  // AC5: not due -> untouched
  'not-due.md': [
    'Status: Completed', 'Priority: Medium', 'Schedule: every 24 Hours',
    `Last Run: ${justNow}`, '', '# Not due', '', 'Body.', '',
  ].join('\n'),
  // AC6: paused -> untouched
  'paused.md': [
    'Status: Paused', 'Priority: Medium', 'Schedule: every 1 Hours',
    `Last Run: ${twoHoursAgo}`, '', '# Paused', '', 'Body.', '',
  ].join('\n'),
  // AC4: prompt tasks stay excluded even though Pending
  'prompt-task.md': [
    'Status: Pending', 'Priority: Medium', 'Type: prompt', '',
    '# Prompt', '', 'Body.', '',
  ].join('\n'),
};
for (const [name, content] of Object.entries(fixtures)) {
  fs.writeFileSync(path.join(tasksDir, name), content, 'utf8');
}

const before = Object.fromEntries(
  Object.keys(fixtures).map(n => [n, fs.readFileSync(path.join(tasksDir, n), 'utf8')]),
);

const env = { ...process.env, EXSECAI_DATA_DIR: dataRoot };
// Strip provider keys so the run cannot reach a model even if selection works.
for (const k of Object.keys(env)) {
  if (/API_KEY|ANTHROPIC|OPENAI|GEMINI|GROQ/i.test(k)) delete env[k];
}

console.log('Running bare supervisor sweep...\n');
const res = spawnSync(process.execPath, [path.join(CODE_ROOT, 'scripts', 'supervisor.js')], {
  cwd: CODE_ROOT, env, encoding: 'utf8', timeout: 180_000, windowsHide: true,
});
const out = `${res.stdout || ''}${res.stderr || ''}`;

const after = Object.fromEntries(
  Object.keys(fixtures).map(n => [n, fs.readFileSync(path.join(tasksDir, n), 'utf8')]),
);

console.log('Assertions:');

// AC1 -- the due task was re-armed and then actually executed.
//
// NOTE: do not assert `Status: Pending` here. The re-arm sets Pending, the same
// sweep then runs the task, and a finished task is Completed again -- so the
// Pending flip is an intermediate state that is gone by the time the sweep
// exits. The durable evidence is a run output plus an advanced Last Run.
const due = after['due-recurring.md'];
const dueOutputDir = path.join(tasksDir, 'due-recurring_output');
check('AC1a due recurring task actually ran (produced a run output)',
  fs.existsSync(dueOutputDir) &&
  JSON.stringify(fs.readdirSync(dueOutputDir, { recursive: true })).includes('result.json'),
  fs.existsSync(dueOutputDir) ? 'output dir exists but holds no result.json' : 'no output dir');
check('AC1b Last Run advanced past the old value',
  new Date(field(due, 'Last Run')).getTime() > new Date(twoHoursAgo).getTime(),
  `got Last Run: ${field(due, 'Last Run')}`);

// AC2 -- it was actually selected for this sweep (the sweep reached the agent)
check('AC2 re-armed task was selected and run by the same sweep',
  /Processing|In Progress|due-recurring/i.test(out),
  'no sign of the task being picked up in supervisor output');

// AC5 / AC6 -- untouched files are byte-identical
check('AC5 not-due recurring task untouched',
  after['not-due.md'] === before['not-due.md']);
check('AC6 paused recurring task untouched',
  after['paused.md'] === before['paused.md']);

// AC4 -- prompt task never selected, and its file is untouched
check('AC4 prompt-type task untouched',
  after['prompt-task.md'] === before['prompt-task.md']);
check('AC4b prompt task not named as processing',
  !/Processing.*prompt-task/i.test(out));

// AC7 -- no longrun was spawned by any path
check('AC7a no LONGRUN directory created',
  !fs.existsSync(path.join(dataRoot, 'LONGRUN')) ||
  fs.readdirSync(path.join(dataRoot, 'LONGRUN')).filter(d => d.startsWith('lr-')).length === 0,
  'a lr-* run directory appeared');
check('AC7b supervisor output never mentions longrun', !/longrun/i.test(out));

// AC8 -- no STATE.md anywhere
const stateFiles = [];
(function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name === 'STATE.md') stateFiles.push(p);
  }
})(path.join(dataRoot, 'TASKS'));
check('AC8 no STATE.md written by any path', stateFiles.length === 0, stateFiles.join(', '));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log('\n--- supervisor output (tail) ---');
  console.log(out.split('\n').slice(-40).join('\n'));
}
console.log(`\nLeft in place for inspection: ${dataRoot}`);
process.exit(fail === 0 ? 0 : 1);
