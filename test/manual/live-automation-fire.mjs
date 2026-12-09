/**
 * LIVE: a declared automation, reached from a TASK, through the real spawn path.
 *
 *   node --import tsx/esm test/manual/live-automation-fire.mjs
 *
 * MANUAL, never in `npm test`: it spawns real supervisor processes and run 1
 * touches a real Google account.
 *
 * WHAT THIS PROVES THAT NO UNIT TEST CAN. Every other test of this increment
 * calls `runAutomationTask` in-process. This one goes through the door the
 * scheduler and the trigger daemon actually use --
 * `spawn('node', supervisorArgv(['--task=...']))` with `EXSECAI_DATA_DIR` set,
 * copied from `scheduler.js:178-183` -- so it also proves the things only a real
 * child process can break: the tsx loader reaching a `.ts` automation, the
 * generated `AUTOMATIONS/engine.ts` shim resolving from a data root with no
 * node_modules, and `Type: automation` being read off the task CONTENT rather
 * than a parsed field that single-task mode never populates.
 *
 * A THROWAWAY DATA ROOT, ALWAYS. Never `D:\ExSecAI-Data` -- the root AGENTS.md
 * records 662 MB of user downloads destroyed by ignoring that rule once.
 *
 * The three runs:
 *
 *   1  FIRES              a scheduled `Type: automation` task runs the module and
 *                         writes result.json, run-record.json and ONE at-most-once
 *                         record, with a real Google summary in it.
 *   2  SAME OCCURRENCE    spawned again with `Last Run` untouched. The event id is
 *                         the occurrence, so the sink refuses the second write.
 *                         This is the at-most-once claim proved on the real fire
 *                         path rather than in a harness.
 *   3  NEW OCCURRENCE     `Last Run` advanced, as the scheduler advances it. A
 *                         genuinely new occurrence writes its own record.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ensureWorkspace } from '../../scripts/core/ensure-workspace.js';
import { supervisorArgv } from '../../scripts/supervisor/roots.js';
import { resolveAutomationModule, resolveAutomationsDir } from '../../scripts/supervisor/automation-module.js';
import { WRITES_DIR } from '../../scripts/supervisor/automation-capabilities.js';
import { approvePlan } from '../../scripts/supervisor/automation-plan-hash.js';
import { automationSlot, resolveAutomationSlotDir } from '../../scripts/core/automation-paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const ACCOUNT = 'owner@example.com';
const TASK = 'morning-readiness';
/** The scheduler passes the task's FILE name, `.md` and all -- `resolveTaskPath`
 *  joins it straight onto TASKS/, so a bare stem is "not found on disk". */
const TASK_FILE = `${TASK}.md`;

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-live-automation-'));
console.log(`data root: ${DATA_ROOT}\n`);
ensureWorkspace(DATA_ROOT);

// The data-root automation POINTS AT the shipped module rather than copying it.
// A copy would be a second definition of the same automation, and the two would
// start disagreeing; this proves the loader and the fire path, which is what the
// script is for.
const shipped = pathToFileURL(
  path.join(REPO, 'scripts', 'automation', 'src', 'automations', 'morning-readiness.declared.ts'),
).href;
fs.mkdirSync(resolveAutomationsDir(DATA_ROOT), { recursive: true });
fs.writeFileSync(
  resolveAutomationModule(DATA_ROOT, TASK),
  `export { default } from ${JSON.stringify(shipped)};\n`,
  'utf8',
);

const taskPath = path.join(DATA_ROOT, 'TASKS', TASK_FILE);
// The STABLE dir: where the at-most-once records live, and where a trigger event
// would be written. A task with a `Schedule:` runs in a DATED subdirectory of it
// (`supervisor.js#processTask`), which is where result.json and run-record.json land.
const stableDir = path.join(DATA_ROOT, 'TASKS', `${TASK}_output`);
const runDir = path.join(stableDir, new Date().toISOString().slice(0, 10));
// Since the folder layout the at-most-once records live in the automation's state slot.
const writesDir = path.join(resolveAutomationSlotDir(DATA_ROOT, TASK, automationSlot(TASK_FILE)), WRITES_DIR);

const OCCURRENCE_1 = '2026-09-09T06:00:00.000Z';
const OCCURRENCE_2 = '2026-09-10T06:00:00.000Z';

const writeTaskFile = (lastRun) => fs.writeFileSync(taskPath, [
  '# Morning readiness',
  '',
  'Status: Pending',
  'Priority: High',
  'Type: automation',
  `Automation: ${TASK}`,
  `Automation Account: ${ACCOUNT}`,
  'Schedule: 1d',
  `Last Run: ${lastRun}`,
  '',
  'Report on the account and today\'s calendar.',
  '',
].join('\n'), 'utf8');

// A live run is refused unless the task carries the automation's current plan hash,
// so the task is armed the way the owner arms one: written, then approved.
const writeTask = (lastRun) => {
  writeTaskFile(lastRun);
  approvePlan({ dataRoot: DATA_ROOT, name: TASK, taskName: TASK_FILE });
};

/** Exactly how `scheduler.js:178-183` launches a task. */
function fire(label) {
  return new Promise((resolve) => {
    const child = spawn('node', supervisorArgv([`--task=${TASK_FILE}`]), {
      cwd: DATA_ROOT,
      stdio: 'pipe',
      windowsHide: true,
      env: { ...process.env, EXSECAI_DATA_DIR: DATA_ROOT },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      console.log(`    [${label}] supervisor exited ${code}`);
      resolve({ code, out });
    });
  });
}

const records = () => (fs.existsSync(writesDir)
  ? fs.readdirSync(writesDir).map((f) => JSON.parse(fs.readFileSync(path.join(writesDir, f), 'utf8')))
  : []);

const results = [];
const report = (n, title, ok, detail) => {
  results.push({ n, title, ok });
  console.log(`\n[${n}] ${ok ? 'PASS' : 'FAIL'} -- ${title}\n    ${detail}\n${'-'.repeat(74)}`);
};

// ---------------------------------------------------------------------------
console.log('=== 1: a scheduled Type: automation task fires the MODULE ===');
writeTask(OCCURRENCE_1);
const run1 = await fire('run-1');

const readJson = (file) => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const readResult = () => readJson(path.join(runDir, 'result.json'));
const result = readResult();
// ONE RECORD DIRECTORY PER RUN, so the path comes from the result rather than
// being guessed: a `run-record.json` belongs to one runId and refuses to be
// reopened by another.
const record = readJson(result?.metadata?.runRecord);
const after1 = records();

console.log(`    result: ${JSON.stringify(result && { status: result.status, summary: result.summary, event: result.metadata?.event })}`);
console.log(`    run record status: ${record && record.status}`);
console.log(`    summary written: ${JSON.stringify(after1[0] && after1[0].summary)}`);
if (run1.code !== 0) console.log(run1.out.slice(-2000));

report(1, 'a task reaches a declared automation through the real spawn path',
  run1.code === 0
  && result?.status === 'Completed'
  && record?.status === 'complete'
  && after1.length === 1
  && typeof after1[0].summary === 'string' && after1[0].summary.includes(ACCOUNT),
  `exit=${run1.code} result=${result?.status} record=${record?.status} writes=${after1.length}`);

// ---------------------------------------------------------------------------
console.log('\n=== 2: the SAME occurrence again -- at most once ===');
// `Last Run` deliberately untouched: this is the same scheduled occurrence,
// which is what a crash-and-resume or a double fire looks like.
writeTask(OCCURRENCE_1);
const run2 = await fire('run-2');
const after2 = records();
const result2 = readResult();
console.log(`    second run: ${result2?.status}, writes: ${after2.length}`);
// THE STATUS ASSERTION IS LOAD-BEARING. "wrote nothing new" is what at-most-once
// looks like AND what a run that never started looks like -- which is exactly how
// a shared run-record path hid here for one round.
report(2, 'the same occurrence RUNS and writes nothing new',
  run2.code === 0 && result2?.status === 'Completed'
  && after2.length === 1 && after2[0].summary === after1[0]?.summary,
  `exit=${run2.code} status=${result2?.status} writes=${after2.length} (expected Completed / 1)`);

// ---------------------------------------------------------------------------
console.log('\n=== 3: a NEW occurrence -- the key must not swallow real work ===');
writeTask(OCCURRENCE_2);
const run3 = await fire('run-3');
const after3 = records();
const result3 = readResult();
console.log(`    third run: ${result3?.status}, writes: ${after3.length}`);
console.log(`    keys: ${JSON.stringify(after3.map((r) => r.key))}`);
report(3, 'a genuinely new occurrence writes its own record',
  run3.code === 0 && result3?.status === 'Completed' && after3.length === 2,
  `exit=${run3.code} status=${result3?.status} writes=${after3.length} (expected Completed / 2)`);

// ---------------------------------------------------------------------------
console.log('\n========================= SUMMARY =========================');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.n}  ${r.title}`);
const allOk = results.every((r) => r.ok);
console.log(`\n${allOk ? 'ALL PASS' : 'SOME FAILED'}`);
console.log(`\ndata root left in place for inspection: ${DATA_ROOT}`);
process.exit(allOk ? 0 : 1);
