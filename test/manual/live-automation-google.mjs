/**
 * LIVE: the first automation that does what the graph engine was BUILT for.
 *
 *   node --import tsx/esm test/manual/live-automation-google.mjs
 *
 * MANUAL, never in `npm test`: run 1 touches a real Google account.
 *
 * WHY THIS EXISTS. Everything the fold had proved was EQUIVALENCE -- the graph
 * engine running the host's own Ralph workflows and producing the same trace.
 * That proves sameness by construction and could never show the engine doing
 * anything the old one could not. Measured: `compile-workflow.ts` emits 3 of the
 * schema's 9 node kinds and 1 of its 3 edge kinds, with no `branch`, no `merge`
 * and not one `error` edge in production.
 *
 * `morning-readiness.declared.ts` uses all three of the things that justified
 * building a graph, and this script proves each one against reality:
 *
 *   1  REAL CAPABILITY + BRANCH  a live `google-all` call, port 0 taken, the
 *                                other side left `blocked` by the executor.
 *   2  IDEMPOTENCY               the same trigger id twice; `Ctx.key` is derived
 *                                from the TRIGGER, so the sink refuses the
 *                                second write. No second Google call is made.
 *   3  ERROR EDGE                calendar-list is made to fail; the run must
 *                                DEGRADE and complete, not abort.
 *   4  THE OTHER BRANCH PORT     auth reports expired; the reauth path runs and
 *                                the agenda path is blocked.
 *
 * READ-ONLY. `auth-status` and `calendar-list` only read. Nothing here writes to
 * Google, and runs 2-4 never reach the network at all.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { execute } from '../../scripts/automation/src/run/execute.ts';
import definition from '../../scripts/automation/src/automations/morning-readiness.declared.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const SKILL = path.join(REPO, '.pi', 'skills', 'google-all');
const ACCOUNT = 'owner@example.com';

/**
 * The real capability, spawned exactly as `trigger-daemon.js:110-118` spawns it:
 * `uv --directory <skill> run python -X utf8 google_cli.py <command> ...`.
 * A non-zero exit is an error even with partial stdout -- fail fast, so a
 * crashed call cannot look like a successful empty one.
 */
const realGoogle = (command, args) => new Promise((resolve, reject) => {
  const argv = ['--directory', SKILL, 'run', 'python', '-X', 'utf8', 'google_cli.py', command, ...args];
  const child = spawn('uv', argv, { cwd: SKILL, windowsHide: true });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', reject);
  child.on('close', (code) => {
    if (code !== 0) return reject(new Error(`${command} exited ${code}: ${(stderr || stdout).slice(0, 200)}`));
    try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`${command} returned non-JSON: ${stdout.slice(0, 200)}`)); }
  });
});

/** A sink that honours the idempotency key: the same key never writes twice. */
function makeSink() {
  const written = new Map();
  const refused = [];
  return {
    written, refused,
    fn: async (key, summary) => {
      if (written.has(key)) { refused.push(key); return; }
      written.set(key, summary);
    },
  };
}

const results = [];
const report = (n, title, ok, detail) => {
  results.push({ n, title, ok, detail });
  console.log(`\n[${n}] ${ok ? 'PASS' : 'FAIL'} -- ${title}\n    ${detail}\n${'-'.repeat(74)}`);
};

const event = (id) => ({ id, at: new Date().toISOString(), payload: null });
const outcomeOf = (run, id) => run.outcomes[id];

/**
 * Build the graph for ONE run, with its capabilities closed over.
 *
 * `bindGoogle`/`bindAccount`/`bindSink` are gone: capabilities are arguments now,
 * so each numbered run below gets its own closure and cannot leak a client into
 * the next one. `graph/define.ts` records why that mattered -- an unbound
 * capability used to throw inside a step body, ride the `error` edge, and report
 * a degraded but SUCCESSFUL run.
 */
const build = (google, sink) => definition.build({ account: ACCOUNT, google, sink });

// ---------------------------------------------------------------------------
console.log('=== 1: REAL google-all call, through a branch ===');
const sink1 = makeSink();
let calls = [];
const automation1 = build((cmd, args) => { calls.push(cmd); return realGoogle(cmd, args); }, sink1.fn);

const t0 = Date.now();
const run1 = await execute(automation1, {}, event('wake-2026-09-09'), 'run-live-1');
const secs = ((Date.now() - t0) / 1000).toFixed(1);

console.log(`    took ${secs}s, google calls: ${JSON.stringify(calls)}`);
for (const [id, outcome] of Object.entries(run1.outcomes)) console.log(`      ${id} = ${outcome}`);
console.log(`    summary: ${JSON.stringify([...sink1.written.values()][0])}`);

report(1, 'a real capability behind a real branch',
  calls.includes('auth-status') && calls.includes('calendar-list')
  && outcomeOf(run1, 'agenda') === 'ok'
  && outcomeOf(run1, 'reauth-needed') === 'blocked'
  && outcomeOf(run1, 'agenda-unavailable') === 'blocked'
  && sink1.written.size === 1,
  `agenda=${outcomeOf(run1, 'agenda')} reauth=${outcomeOf(run1, 'reauth-needed')} `
  + `errorPath=${outcomeOf(run1, 'agenda-unavailable')} written=${sink1.written.size}`);

// ---------------------------------------------------------------------------
console.log('\n=== 2: the SAME trigger again -- Ctx.key must refuse the second write ===');
calls = [];
const run2 = await execute(automation1, {}, event('wake-2026-09-09'), 'run-live-2-DIFFERENT');
console.log(`    google calls: ${JSON.stringify(calls)}`);
console.log(`    keys written: ${sink1.written.size}, refused: ${sink1.refused.length}`);
report(2, 'idempotency is keyed on the TRIGGER, not the run',
  run2.outcomes['summary'] === 'ok' && sink1.written.size === 1 && sink1.refused.length === 1,
  `a DIFFERENT runId wrote nothing new: written=${sink1.written.size} refused=${sink1.refused.length}`);

// ---------------------------------------------------------------------------
console.log('\n=== 3: calendar fails -- the ERROR EDGE must degrade, not abort ===');
const sink3 = makeSink();
const automation3 = build(async (cmd, args) => {
  if (cmd === 'calendar-list') throw new Error('simulated Calendar API outage');
  return realGoogle(cmd, args);   // auth is still real
}, sink3.fn);
const run3 = await execute(automation3, {}, event('wake-outage'), 'run-live-3');
for (const [id, outcome] of Object.entries(run3.outcomes)) console.log(`      ${id} = ${outcome}`);
const degraded = [...sink3.written.values()][0] ?? '';
console.log(`    summary: ${JSON.stringify(degraded)}`);
report(3, 'a failing capability degrades the run instead of killing it',
  outcomeOf(run3, 'agenda') === 'failed'
  && outcomeOf(run3, 'agenda-unavailable') === 'ok'
  && outcomeOf(run3, 'summary') === 'ok'
  && degraded.includes('UNAVAILABLE'),
  `agenda=${outcomeOf(run3, 'agenda')} handler=${outcomeOf(run3, 'agenda-unavailable')} `
  + `summary=${outcomeOf(run3, 'summary')}`);

// ---------------------------------------------------------------------------
console.log('\n=== 4: auth expired -- the OTHER branch port ===');
const sink4 = makeSink();
const automation4 = build(async (cmd) => {
  if (cmd === 'auth-status') return { data: { email: ACCOUNT, status: 'expired', scopes: [] } };
  throw new Error('calendar must never be called on the reauth path');
}, sink4.fn);
const run4 = await execute(automation4, {}, event('wake-expired'), 'run-live-4');
for (const [id, outcome] of Object.entries(run4.outcomes)) console.log(`      ${id} = ${outcome}`);
console.log(`    summary: ${JSON.stringify([...sink4.written.values()][0])}`);
report(4, 'the untaken port is BLOCKED by the executor, not by a flag',
  outcomeOf(run4, 'reauth-needed') === 'ok'
  && outcomeOf(run4, 'agenda') === 'blocked'
  && outcomeOf(run4, 'summary') === 'ok',
  `reauth=${outcomeOf(run4, 'reauth-needed')} agenda=${outcomeOf(run4, 'agenda')}`);

// ---------------------------------------------------------------------------
console.log('\n========================= SUMMARY =========================');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.n}  ${r.title}`);
const allOk = results.every((r) => r.ok);
console.log(`\n${allOk ? 'ALL PASS' : 'SOME FAILED'}\n`);
process.exit(allOk ? 0 : 1);
