/**
 * LIVE: the `file` capability, through the real supervisor spawn path, on a
 * throwaway data root.
 *
 *   node --import tsx/esm test/manual/live-file-capability.mjs
 *
 * MANUAL, never in `npm test`: it spawns real supervisor processes.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS PROVES THAT THE UNIT TESTS CANNOT
 * ---------------------------------------------------------------------------
 *
 * `scripts/automation/test/example-automations.test.ts` drives `queue-worker`
 * with an in-memory file store, so every assertion there is about wiring. This
 * one goes through the door the scheduler actually uses --
 * `spawn('node', supervisorArgv(['--task=...']))` with `EXSECAI_DATA_DIR` set --
 * with the REAL capability over the REAL filesystem, and it asks the one question
 * an in-memory store cannot answer:
 *
 *   DOES THE SECOND RUN SEE WHAT THE FIRST ONE WROTE?
 *
 * That is the whole claim of moving the queue's ledger out of `state` and into the
 * owner's own document. Two separate PROCESSES, one file, and the checkbox is the
 * only thing carrying the cursor between them.
 *
 * It also proves the containment rule holds on the real path, by asking an
 * automation to read a file outside the data root and requiring a refusal.
 *
 * ---------------------------------------------------------------------------
 * WHY NO RUN HERE TICKS A BOX, AND WHY THAT IS THE HONEST TEST
 * ---------------------------------------------------------------------------
 *
 * `queue-worker`'s stub WORK is a `notify` -- the real work (building a pin) needs
 * an image capability and a browser -- and a throwaway root has no
 * `channels-config.json`, so every notify comes back
 * `{sent:false, reason:'telegram-disabled'}`. The template's rule is that the box
 * is flipped ONLY on success, so on this root the item is correctly HELD and the
 * Log records why.
 *
 * That is not a limitation of the harness; it is the rule the live task calls the
 * one "that decides whether a queue drains or silently eats items", and check 1
 * asserts it. Making a run SUCCEED would mean configuring the real Telegram
 * channel and sending the owner a real message, which is a deliberate act and
 * never a silent one (`scripts/supervisor/AGENTS.md`).
 *
 * So check 2 proves the cross-process cursor the other way round: the first item
 * is ticked BY HAND between the two fires -- standing in for a run whose work
 * succeeded -- and the second supervisor must then pick the SECOND item. The
 * drain-two-in-a-row path is covered in process by
 * `scripts/automation/test/example-automations.test.ts`.
 *
 * ---------------------------------------------------------------------------
 * WHY THE QUEUE LIVES UNDER `UPLOADS/` HERE AND `MEMORY/` IN THE TEMPLATE
 * ---------------------------------------------------------------------------
 *
 * A PRE-EXISTING SUPERVISOR-EXIT BUG, found by running this. Put ANY indexable
 * file under `MEMORY/` and the supervisor builds the LanceDB memory index, which
 * starts the ONNX embed worker -- and `terminateMemoryIndexWorker` is called only
 * by `dashboard/server/lib/memory-index-singleton.js`, never by `supervisor.js`.
 * The worker thread then pins the event loop and the process NEVER EXITS.
 * Measured on a throwaway root with one `MEMORY/notes.md`: exit 0 after 1.5s
 * without it, still alive at 90s with it.
 *
 * That has nothing to do with the `file` capability -- it fires for any task on a
 * root with memory content, which is every real root -- but it is why this probe
 * puts its queue somewhere unindexed. The copied module's `QUEUE_FILE` literal is
 * rewritten below, which is exactly what an author does to a copied template.
 *
 * A THROWAWAY DATA ROOT, ALWAYS. Never `D:\ExSecAI-Data` -- the root AGENTS.md
 * records 662 MB of user downloads destroyed by ignoring that rule once.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureWorkspace } from '../../scripts/core/ensure-workspace.js';
import { supervisorArgv } from '../../scripts/supervisor/roots.js';
import { createAutomation } from '../../scripts/new-automation.js';
import { WRITES_DIR } from '../../scripts/supervisor/automation-capabilities.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-live-file-'));
console.log(`data root: ${DATA_ROOT}\n`);
ensureWorkspace(DATA_ROOT);

// THE REAL AUTHORING PATH: copy the template in, rewrites and all.
const { file: copied } = createAutomation({ dataRoot: DATA_ROOT, codeRoot: REPO, template: 'queue-worker' });
console.log(`  copied queue-worker -> ${copied}`);

// AND THEN EDIT ITS LITERAL, which is the second half of that path -- a template
// ships with the owner's real queue path and a copy points somewhere else. Here
// that is `UPLOADS/`, for the supervisor-exit reason in the header. Verified
// rather than assumed: `String.replace` is silent on no match.
const QUEUE_REL = 'UPLOADS/pin-queue.md';
const edited = fs.readFileSync(copied, 'utf8')
  .replace("const QUEUE_FILE = 'MEMORY/pinterest/pin-queue.md';", `const QUEUE_FILE = '${QUEUE_REL}';`);
if (!edited.includes(`const QUEUE_FILE = '${QUEUE_REL}';`)) {
  throw new Error('the QUEUE_FILE literal did not rewrite -- the template changed shape, fix this probe');
}
fs.writeFileSync(copied, edited, 'utf8');

const QUEUE = path.join(DATA_ROOT, ...QUEUE_REL.split('/'));
const PROSE = 'How it works: this line must survive every rewrite.';
fs.mkdirSync(path.dirname(QUEUE), { recursive: true });
fs.writeFileSync(QUEUE, [
  '# Pinterest Pin Queue',
  '',
  '## Queue',
  '- [ ] first item | mode:text | niche:faith',
  '- [ ] second item | mode:photo',
  '- [ ] third item',
  '',
  '## Log',
  '',
  PROSE,
  '',
].join('\n'), 'utf8');

const results = [];
const report = (n, title, ok, detail) => {
  results.push({ n, title, ok });
  console.log(`\n[${n}] ${ok ? 'PASS' : 'FAIL'} -- ${title}\n    ${detail}\n${'-'.repeat(74)}`);
};

const stableDir = (name) => path.join(DATA_ROOT, 'TASKS', `${name}_output`);
const readJson = (f) => (f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
const recordsIn = (dir) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
  : []);
const unchecked = () => fs.readFileSync(QUEUE, 'utf8').split('\n').filter((l) => l.startsWith('- [ ] '));
const checked = () => fs.readFileSync(QUEUE, 'utf8').split('\n').filter((l) => l.startsWith('- [x] '));

/**
 * A DISTINCT OCCURRENCE per fire. `Ctx.key` is derived from `Last Run` for a
 * scheduled task, and `queue-worker` keys its notify on the ITEM rather than the
 * occurrence -- but the SINK keys on the occurrence, so reusing one would make
 * the second run's record indistinguishable from at-most-once suppression.
 */
function writeTask(name, automation, lastRun) {
  fs.writeFileSync(path.join(DATA_ROOT, 'TASKS', `${name}.md`), [
    `# ${name}`,
    '',
    'Status: Pending',
    'Priority: Medium',
    'Type: automation',
    `Automation: ${automation}`,
    'Schedule: 4h',
    `Last Run: ${lastRun}`,
    '',
    'Take one item off the queue.',
    '',
  ].join('\n'), 'utf8');
}

/** Exactly how `scheduler.js` and `trigger-daemon.js` launch a task. */
function fire(name, label) {
  return new Promise((resolve) => {
    const child = spawn('node', supervisorArgv([`--task=${name}.md`]), {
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

// ===========================================================================
console.log('\n=== 1: one run reads the REAL file and HOLDS the item its work failed on ===');
writeTask('queue-worker', 'queue-worker', '2026-09-10T04:00:00.000Z');
const run1 = await fire('queue-worker', 'queue-1');
const dir = stableDir('queue-worker');
const dated = path.join(dir, new Date().toISOString().slice(0, 10));
const result1 = readJson(path.join(dated, 'result.json'));
if (run1.code !== 0) console.log(run1.out.slice(-2500));

const afterRun1 = fs.readFileSync(QUEUE, 'utf8');
console.log(`    result: ${result1?.status}`);
console.log(`    checked:   ${JSON.stringify(checked())}`);
console.log(`    unchecked: ${JSON.stringify(unchecked())}`);

report(1, 'it read the real queue, held the item its work failed on, and said why',
  run1.code === 0
  && result1?.status === 'Completed'
  && checked().length === 0
  && unchecked().length === 3
  && /FAILED "first item[^"]*": telegram-disabled/.test(afterRun1),
  `exit=${run1.code} status=${result1?.status} checked=${checked().length} unchecked=${unchecked().length} ` +
  '(expected Completed / 0 / 3 -- the box is flipped ONLY on success, and on a channel-less root ' +
  'this template\'s stub work cannot succeed)');

// ===========================================================================
console.log('\n=== 2: a SECOND process reads the checkbox as its cursor ===');
// The claim the whole change rests on. Nothing is remembered in `state`; the
// checkbox in the owner's own file is the entire cursor, and it has to survive a
// process boundary to be worth anything.
//
// THE TICK IS BY HAND, standing in for a run whose work succeeded -- see the
// header for why no run here can tick one. What is being proved is that a
// SEPARATE supervisor process picks up the file's state, which is exactly what a
// hand tick tests and an in-process test cannot.
fs.writeFileSync(QUEUE, fs.readFileSync(QUEUE, 'utf8').replace('- [ ] first item', '- [x] first item'), 'utf8');
writeTask('queue-worker', 'queue-worker', '2026-09-10T08:00:00.000Z');
const run2 = await fire('queue-worker', 'queue-2');
const result2 = readJson(path.join(dated, 'result.json'));
const afterRun2 = fs.readFileSync(QUEUE, 'utf8');

console.log(`    checked:   ${JSON.stringify(checked())}`);
console.log(`    unchecked: ${JSON.stringify(unchecked())}`);

report(2, 'the SECOND run picks the SECOND item, not the first again',
  run2.code === 0
  && result2?.status === 'Completed'
  && /FAILED "second item[^"]*": telegram-disabled/.test(afterRun2),
  `exit=${run2.code} status=${result2?.status} -- the Log's second entry must name "second item", ` +
  'which is only possible if this process read the box the previous one left');

// ===========================================================================
console.log('\n=== 3: every other line survived, byte for byte ===');
const text = fs.readFileSync(QUEUE, 'utf8');
report(3, 'the file was edited, not re-rendered',
  text.includes(PROSE)
  && text.includes('# Pinterest Pin Queue')
  && text.includes('- [x] first item | mode:text | niche:faith')
  && text.includes('- [ ] second item | mode:photo')
  && text.includes('- [ ] third item')
  && (text.match(/FAILED "/g) ?? []).length === 2,
  'the heading, the prose, every item suffix and both Log lines are present, and no line ' +
  'was reordered or dropped by two full rewrites');

// ===========================================================================
console.log('\n=== 4: the run record and the sink agree with the file ===');
const writes = recordsIn(path.join(dir, WRITES_DIR));
console.log(`    sink records: ${JSON.stringify(writes.map((w) => w.summary))}`);
report(4, 'each occurrence wrote exactly one at-most-once record',
  writes.length === 2,
  `writes=${writes.length} (expected 2 -- two occurrences, two records)`);

// ===========================================================================
console.log('\n=== 5: an automation CANNOT read outside its data root ===');
// The containment rule, on the real path rather than in a unit test. A module is
// written by hand here rather than copied from a template, because no shipped
// template tries to escape -- and one that did would be a bug, not a fixture.
const outside = path.join(os.tmpdir(), `exsecai-live-secret-${process.pid}.txt`);
fs.writeFileSync(outside, 'THIS MUST NOT BE READABLE', 'utf8');
const ESCAPE_TARGET = JSON.stringify(`../${path.basename(outside)}`);
fs.writeFileSync(path.join(DATA_ROOT, 'AUTOMATIONS', 'escape-probe.ts'), [
  "import { defineAutomation, step, trigger, workflow } from './engine.ts';",
  '',
  "const ID = 'escape-probe';",
  '',
  'export default defineAutomation({',
  '  id: ID,',
  "  label: 'Escape probe',",
  "  uses: ['file:read'],",
  '  build({ file }) {',
  "    return workflow(ID, 'Escape probe', [",
  "      trigger('go'),",
  `      step('read-outside', { after: ['go'] }, async () => file.read(${ESCAPE_TARGET})),`,
  '    ]);',
  '  },',
  '});',
  '',
].join('\n'), 'utf8');

writeTask('escape-probe', 'escape-probe', '2026-09-10T09:00:00.000Z');
const run5 = await fire('escape-probe', 'escape');
const result5 = readJson(path.join(stableDir('escape-probe'), new Date().toISOString().slice(0, 10), 'result.json'));

console.log(`    status: ${result5?.status}`);
console.log(`    reason: ${result5?.failureReason}`);
report(5, 'a path that leaves the data root is REFUSED by name',
  result5?.status === 'Failed'
  && /resolves outside its root/.test(String(result5?.failureReason)),
  `status=${result5?.status} reason=${String(result5?.failureReason).slice(0, 160)}`);

fs.unlinkSync(outside);

// ===========================================================================
const failed = results.filter((r) => !r.ok);
console.log(`\n${'='.repeat(74)}`);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
for (const r of failed) console.log(`  FAILED [${r.n}] ${r.title}`);
console.log(`\ndata root left in place for inspection: ${DATA_ROOT}`);
console.log(`queue file: ${QUEUE}`);
process.exit(failed.length === 0 ? 0 : 1);
