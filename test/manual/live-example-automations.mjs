/**
 * LIVE: the three BUILT example automations, through the real supervisor spawn
 * path, on a throwaway data root.
 *
 *   node --import tsx/esm test/manual/live-example-automations.mjs
 *
 * MANUAL, never in `npm test`: it spawns real supervisor processes and two of the
 * three runs touch a real Google account.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS PROVES THAT THE UNIT TESTS CANNOT
 * ---------------------------------------------------------------------------
 *
 * `scripts/automation/test/example-automations.test.ts` drives these three graphs
 * with injected capabilities, so every assertion there is about wiring. This one
 * goes through the door the scheduler and the trigger daemon actually use --
 * `spawn('node', supervisorArgv(['--task=...']))` with `EXSECAI_DATA_DIR` set --
 * and uses the REAL capabilities:
 *
 *   - the templates reach the data root through `scripts/new-automation.js`,
 *     which is how a person gets them, rewrites and all;
 *   - `google` really spawns `google-all` against a real account;
 *   - `state` really writes `automation-state.json` in the STABLE output dir, and
 *     a SECOND run really reads what the first one left;
 *   - `notify` really consults the channel config -- see the note below;
 *   - the event id for `awaited-reply` is derived from real message ids in a real
 *     `_input/event.json`, by `automation-event.js`.
 *
 * ---------------------------------------------------------------------------
 * TELEGRAM IS EXPECTED TO BE OFF HERE, AND THAT IS AN ASSERTION, NOT A GAP
 * ---------------------------------------------------------------------------
 *
 * A throwaway root has no `channels-config.json`, so `sendTelegramMessage`
 * returns `{sent:false, reason:'telegram-disabled'}`. That is the case worth
 * proving automatically, because it is the one that could silently cost the owner
 * a message: a non-send must NOT spend the key. So the checks below assert that
 * `automation-notifies/` stays EMPTY while `automation-writes/` fills -- the sink
 * spends its key, the notify does not.
 *
 * PROVING DELIVERY IS A SEPARATE, DELIBERATE ACT. It needs the real channel config
 * copied in, and it sends the owner a real message. Do not do it silently.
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
import { NOTIFIES_DIR, WRITES_DIR } from '../../scripts/supervisor/automation-capabilities.js';
import { STATE_FILE } from '../../scripts/supervisor/automation-state.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ACCOUNT = 'owner@example.com';

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-live-examples-'));
console.log(`data root: ${DATA_ROOT}\n`);
ensureWorkspace(DATA_ROOT);

// THE REAL AUTHORING PATH: copy each template in, rewrites and all.
for (const template of ['credential-canary', 'daily-brief', 'awaited-reply']) {
  const { file } = createAutomation({ dataRoot: DATA_ROOT, codeRoot: REPO, template });
  console.log(`  copied ${template} -> ${file}`);
}

const results = [];
const report = (n, title, ok, detail) => {
  results.push({ n, title, ok });
  console.log(`\n[${n}] ${ok ? 'PASS' : 'FAIL'} -- ${title}\n    ${detail}\n${'-'.repeat(74)}`);
};

const stableDir = (name) => path.join(DATA_ROOT, 'TASKS', `${name}_output`);
const readJson = (file) => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const recordsIn = (dir) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
  : []);

function writeTask(name, lines) {
  const file = path.join(DATA_ROOT, 'TASKS', `${name}.md`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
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
console.log('\n=== 1: credential-canary against the REAL account ===');
const CANARY_OCCURRENCE = '2026-09-10T06:00:00.000Z';
writeTask('credential-canary', [
  '# Credential canary',
  '',
  'Status: Pending',
  'Priority: High',
  'Type: automation',
  'Automation: credential-canary',
  `Automation Account: ${ACCOUNT}`,
  'Schedule: 1d',
  `Last Run: ${CANARY_OCCURRENCE}`,
  '',
  'Check that the Google grant this machine depends on still works.',
]);

const canaryRun = await fire('credential-canary', 'canary-1');
const canaryDir = stableDir('credential-canary');
const canaryDated = path.join(canaryDir, new Date().toISOString().slice(0, 10));
const canaryResult = readJson(path.join(canaryDated, 'result.json'));
const canaryRecord = readJson(canaryResult?.metadata?.runRecord);
const canaryState = readJson(path.join(canaryDir, STATE_FILE));
const canaryWrites = recordsIn(path.join(canaryDir, WRITES_DIR));
const canaryNotifies = recordsIn(path.join(canaryDir, NOTIFIES_DIR));

console.log(`    result: ${canaryResult?.status}   run record: ${canaryRecord?.status}`);
console.log(`    state:  ${JSON.stringify(canaryState)}`);
console.log(`    write:  ${JSON.stringify(canaryWrites[0]?.summary)}`);
if (canaryRun.code !== 0) console.log(canaryRun.out.slice(-2000));

report(1, 'the canary reaches the real account and records a verdict',
  canaryRun.code === 0
  && canaryResult?.status === 'Completed'
  && canaryRecord?.status === 'complete'
  && canaryWrites.length === 1
  && typeof canaryWrites[0]?.summary === 'string'
  && canaryWrites[0].summary.includes(ACCOUNT)
  && canaryState !== null
  && typeof canaryState.consecutiveFailures === 'number',
  `exit=${canaryRun.code} result=${canaryResult?.status} writes=${canaryWrites.length} ` +
  `state=${JSON.stringify(canaryState)}`);

// ===========================================================================
console.log('\n=== 2: a NON-SEND must not spend the notify key ===');
report(2, 'with no channel configured, nothing was spent',
  canaryNotifies.length === 0,
  `notify records=${canaryNotifies.length} (expected 0 -- telegram is disabled on a fresh root, ` +
  'and a run that could not send must leave the key free for one that can)');

// ===========================================================================
console.log('\n=== 3: the SAME occurrence again -- at most once ===');
// `Last Run` deliberately untouched: the same scheduled occurrence, which is what
// a crash-and-resume or a double fire looks like.
writeTask('credential-canary', [
  '# Credential canary',
  '',
  'Status: Pending',
  'Priority: High',
  'Type: automation',
  'Automation: credential-canary',
  `Automation Account: ${ACCOUNT}`,
  'Schedule: 1d',
  `Last Run: ${CANARY_OCCURRENCE}`,
  '',
  'Check that the Google grant this machine depends on still works.',
]);
const canaryRun2 = await fire('credential-canary', 'canary-2');
const canaryWrites2 = recordsIn(path.join(canaryDir, WRITES_DIR));
const canaryResult2 = readJson(path.join(canaryDated, 'result.json'));

// THE STATUS ASSERTION IS LOAD-BEARING: "wrote nothing new" is what at-most-once
// looks like AND what a run that never started looks like.
report(3, 'the same occurrence RUNS and writes nothing new',
  canaryRun2.code === 0 && canaryResult2?.status === 'Completed' && canaryWrites2.length === 1,
  `exit=${canaryRun2.code} status=${canaryResult2?.status} writes=${canaryWrites2.length} (expected Completed / 1)`);

// ===========================================================================
console.log('\n=== 4: daily-brief against the REAL account ===');
writeTask('daily-brief', [
  '# Daily brief',
  '',
  'Status: Pending',
  'Priority: High',
  'Type: automation',
  'Automation: daily-brief',
  'Schedule: 1d',
  'Last Run: 2026-09-10T07:00:00.000Z',
  '',
  'The morning briefing, as a graph.',
]);

const briefRun = await fire('daily-brief', 'brief-1');
const briefDir = stableDir('daily-brief');
const briefResult = readJson(path.join(briefDir, new Date().toISOString().slice(0, 10), 'result.json'));
const briefWrites = recordsIn(path.join(briefDir, WRITES_DIR));
const briefNotifies = recordsIn(path.join(briefDir, NOTIFIES_DIR));

console.log(`    result: ${briefResult?.status}`);
console.log(`    brief:\n${(briefWrites[0]?.summary ?? '(nothing written)').split('\n').map((l) => `      ${l}`).join('\n')}`);
if (briefRun.code !== 0) console.log(briefRun.out.slice(-2000));

report(4, 'the brief gathers both real sources and lands one durable record',
  briefRun.code === 0
  && briefResult?.status === 'Completed'
  && briefWrites.length === 1
  && typeof briefWrites[0]?.summary === 'string'
  && briefWrites[0].summary.includes('CALENDAR')
  && briefWrites[0].summary.includes('EMAIL')
  && briefNotifies.length === 0,
  `exit=${briefRun.code} result=${briefResult?.status} writes=${briefWrites.length} ` +
  `notifies=${briefNotifies.length} (expected Completed / 1 / 0)`);

// ===========================================================================
console.log('\n=== 5+6: awaited-reply on a REAL-SHAPED email event, fired twice ===');
// No `Schedule:`, so the stable dir IS the run dir -- which is where the trigger
// daemon writes `_input/event.json`.
const awaitedDir = stableDir('awaited-reply');
fs.mkdirSync(path.join(awaitedDir, '_input'), { recursive: true });
fs.writeFileSync(path.join(awaitedDir, '_input', 'event.json'), JSON.stringify({
  type: 'email',
  firedAt: '2026-09-10T13:00:00.000Z',
  count: 2,
  messages: [
    {
      id: '19992b4f0a1c2d3e',
      from: 'Jane Doe <jane@acme.com>',
      subject: 'Re: proposal',
      date: 'Thu, 10 Sep 2026 08:41:00 -0400',
      snippet: 'Looks good to me -- can you send the revised scope by Friday?',
    },
    {
      id: '19992b4f0a1c2d3f',
      from: 'Bob <bob@acme.com>',
      subject: 'Re: proposal',
      date: 'Thu, 10 Sep 2026 08:52:00 -0400',
      snippet: 'Agreed, plus one question about pricing.',
    },
  ],
}, null, 2), 'utf8');

const awaitedTask = [
  '# Awaited reply',
  '',
  'Status: Pending',
  'Priority: High',
  'Type: automation',
  'Automation: awaited-reply',
  'Trigger: email',
  `Trigger Account: ${ACCOUNT}`,
  'Trigger Match: from:(jane@acme.com) is:unread',
  '',
  'Summarise the reply and tell me once.',
];

writeTask('awaited-reply', awaitedTask);
const awaited1 = await fire('awaited-reply', 'awaited-1');
const awaitedResult1 = readJson(path.join(awaitedDir, 'result.json'));
const awaitedWrites1 = recordsIn(path.join(awaitedDir, WRITES_DIR));

console.log(`    result: ${awaitedResult1?.status}   event: ${awaitedResult1?.metadata?.event}`);
console.log(`    summary: ${JSON.stringify(awaitedWrites1[0]?.summary)}`);
if (awaited1.code !== 0) console.log(awaited1.out.slice(-2000));

report(5, 'a real-shaped email event drives the graph and keys on the message ids',
  awaited1.code === 0
  && awaitedResult1?.status === 'Completed'
  && typeof awaitedResult1?.metadata?.event === 'string'
  && awaitedResult1.metadata.event.startsWith('email:')
  && awaitedWrites1.length === 1
  && typeof awaitedWrites1[0]?.summary === 'string'
  && awaitedWrites1[0].summary.includes('jane@acme.com'),
  `exit=${awaited1.code} result=${awaitedResult1?.status} event=${awaitedResult1?.metadata?.event} ` +
  `writes=${awaitedWrites1.length}`);

// The SAME event file, re-fired -- which is what a re-poll after a lost `seenIds`
// looks like. The message ids have not changed, so the key has not either.
writeTask('awaited-reply', awaitedTask);
const awaited2 = await fire('awaited-reply', 'awaited-2');
const awaitedResult2 = readJson(path.join(awaitedDir, 'result.json'));
const awaitedWrites2 = recordsIn(path.join(awaitedDir, WRITES_DIR));

console.log(`    second run: ${awaitedResult2?.status}, writes: ${awaitedWrites2.length}`);
report(6, 'the same message ids RUN again and produce nothing new',
  awaited2.code === 0
  && awaitedResult2?.status === 'Completed'
  && awaitedWrites2.length === 1
  && awaitedWrites2[0]?.key === awaitedWrites1[0]?.key,
  `exit=${awaited2.code} status=${awaitedResult2?.status} writes=${awaitedWrites2.length} (expected Completed / 1)`);

// ===========================================================================
console.log('\n========================= SUMMARY =========================');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.n}  ${r.title}`);
const allOk = results.every((r) => r.ok);
console.log(`\n${allOk ? 'ALL PASS' : 'SOME FAILED'}`);
console.log(`\ndata root left in place for inspection: ${DATA_ROOT}`);
process.exit(allOk ? 0 : 1);
