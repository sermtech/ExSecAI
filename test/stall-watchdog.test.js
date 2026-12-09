import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { formatStallLine, gcOverlapMs } from '../scripts/dashboard/server/lib/stall-watchdog.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const watchdogUrl = pathToFileURL(
  path.join(here, '..', 'scripts', 'dashboard', 'server', 'lib', 'stall-watchdog.js'),
).href;

// Runs the watchdog in a child process, blocks the main thread with `blockBody`,
// lets the loop turn so the report is delivered, and returns stdout.
function runChild(blockBody) {
  const code = `
    import { spawnSync } from 'node:child_process';
    import { startStallWatchdog } from '${watchdogUrl}';
    const wd = startStallWatchdog({ onStall: (i) => console.log(i.line), onError: (e) => { console.log('WORKER-ERROR ' + e.message); } });
    function deliberateBlockForTest(ms) { const end = Date.now() + ms; while (Date.now() < end) { /* spin */ } }
    await new Promise((r) => setTimeout(r, 600));
    ${blockBody}
    await new Promise((r) => setTimeout(r, 1500));
    await wd.stop();
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  return r.stdout;
}

test('a 3000ms synchronous block is reported and the culprit function is named', () => {
  const out = runChild('deliberateBlockForTest(3000);');
  const line = out.split('\n').find((l) => l.startsWith('[Stall]'));
  assert.ok(line, `no [Stall] line in output: ${out}`);
  assert.match(line, /deliberateBlockForTest/);
  const ms = Number(/blocked (\d+)ms/.exec(line)[1]);
  assert.ok(ms >= 2500, `blocked ms too small: ${line}`);
  assert.equal(out.split('\n').filter((l) => l.startsWith('[Stall]')).length, 1, 'exactly one line per stall');
});

test('a 500ms block produces no [Stall] line', () => {
  const out = runChild('deliberateBlockForTest(500);');
  assert.doesNotMatch(out, /\[Stall\]/);
  assert.doesNotMatch(out, /WORKER-ERROR/);
});

test('the line names the frames, how late the pause landed, and the GC time inside the stall', () => {
  const frames = [{ fn: 'readLedger', file: 'core/x.js', line: 7 }, { fn: 'route', file: 'r.js', line: 3 }];
  assert.equal(
    formatStallLine({ blockedMs: 3718.4, frames, lateMs: 2700, gcMs: 0, captureError: null }),
    '[Stall] blocked 3718ms at readLedger@core/x.js:7 < route@r.js:3 [late 2700ms] [gc 0ms]',
  );
  assert.equal(
    formatStallLine({ blockedMs: 5000, frames, lateMs: null, gcMs: 4200, captureError: null }),
    '[Stall] blocked 5000ms at readLedger@core/x.js:7 < route@r.js:3 [gc 4200ms]',
  );
  assert.equal(
    formatStallLine({ blockedMs: 9000, frames: null, lateMs: null, gcMs: 0, captureError: 'no Debugger.paused within 600000ms' }),
    '[Stall] blocked 9000ms, stack capture FAILED: no Debugger.paused within 600000ms [gc 0ms]',
  );
});

test('gcOverlapMs counts only the GC time inside the stall window', () => {
  const entries = [
    { start: 1000, end: 1300 }, // wholly inside
    { start: 900, end: 1100 }, // straddles the start: 100 inside
    { start: 1900, end: 2400 }, // straddles the end: 100 inside
    { start: 3000, end: 3500 }, // outside
  ];
  assert.equal(gcOverlapMs(entries, 1000, 2000), 300 + 100 + 100);
  assert.equal(gcOverlapMs([], 1000, 2000), 0);
});

test('a GC pause at or above the threshold is reported as a [GC] line', () => {
  const r = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    import { startStallWatchdog } from '${watchdogUrl}';
    const wd = startStallWatchdog({ onStall: () => {}, gcLogThresholdMs: 0, onGc: (g) => console.log(g.line) });
    globalThis.gc();
    await new Promise((r) => setTimeout(r, 300));
    await wd.stop();
  `], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  assert.match(r.stdout, /^\[GC\] (major|minor|incremental|weakcb) \d+ms heapUsed=\d+MB$/m);
});

// A synchronous NATIVE call (here spawnSync; in production a big readFileSync or
// a GC) cannot be paused, so the old capture gave up after 1 s and named nothing:
// 60% of the stalls on 2026-10-07 read "stack capture FAILED". The pause is now
// left pending and lands where JS RESUMES after the native call -- and the line
// says how late it landed. "Where JS resumes" is the first interrupt check:
// inside the caller when the caller does more work after the call (as
// readJsonl parses after its readFileSync), one frame further out when the
// caller just returns (measured: a bare `spawnSync(...); }` landed on the
// statement after the call, at the top level).
test('a block in NATIVE code still names its caller, tagged late', () => {
  const out = runChild(`
    function nativeBlockCallerForTest() {
      const r = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 3500)']);
      let n = 0;
      for (let i = 0; i < 1e6; i++) n += i; // the work after the native call, as a parse loop
      return n + r.status;
    }
    nativeBlockCallerForTest();
  `);
  const line = out.split('\n').find((l) => l.startsWith('[Stall]'));
  assert.ok(line, `no [Stall] line in output: ${out}`);
  assert.match(line, /nativeBlockCallerForTest/);
  assert.match(line, /late \d+ms/);
  assert.doesNotMatch(line, /FAILED/);
});
