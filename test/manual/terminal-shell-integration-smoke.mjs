// Shell-integration smoke: does OSC 133 survive node-pty/ConPTY with the REAL bootstrap?
// Usage: node test/manual/terminal-shell-integration-smoke.mjs
//
// Spawns the exact shell + args the terminal manager uses
// (lib/terminal-shell-integration.js#shellLaunch), feeds every chunk through
// the streaming parser, and runs: `Start-Sleep 1`, an EMPTY Enter, then
// `cmd /c exit 7`. Prints the marker sequence. Exits non-zero unless the
// sequence contains C, D;0, then C, D;7 in that order, with NO D between the
// empty Enter and the second C (an empty line is not a command).
// Windows only: other platforms launch bash with no integration.
import * as pty from 'node-pty';
import { shellLaunch, createOsc133Parser } from '../../scripts/dashboard/server/lib/terminal-shell-integration.js';

if (process.platform !== 'win32') {
  console.log('[smoke] not win32: no shell integration to test');
  process.exit(0);
}

const { shell, args } = shellLaunch();
const parser = createOsc133Parser();
const seen = [];
const p = pty.spawn(shell, args, { name: 'xterm-256color', cols: 120, rows: 30, cwd: process.cwd(), env: { ...process.env } });
p.onData((d) => {
  for (const m of parser.feed(d)) seen.push(m.kind + (m.exitCode === null ? '' : `;${m.exitCode}`));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (pred()) return true; await sleep(100); }
  return false;
}
const count = (k) => seen.filter((s) => s === k).length;

const t0 = Date.now();
await waitFor(() => count('B') >= 1, 20000);
p.write('Start-Sleep 1\r');
await waitFor(() => seen.includes('D;0') && count('B') >= 2, 20000);
const beforeEmpty = seen.length;
p.write('\r');
await waitFor(() => count('B') >= 3, 10000);
const afterEmpty = seen.slice(beforeEmpty);
p.write('cmd /c exit 7\r');
await waitFor(() => seen.includes('D;7'), 20000);
await sleep(300);
p.kill();

console.log(`[smoke] markers (${Date.now() - t0}ms): ${seen.join(', ')}`);
console.log(`[smoke] after the empty Enter: ${afterEmpty.join(', ') || '(none)'}`);

const want = ['C', 'D;0', 'C', 'D;7'];
let at = 0;
for (const s of seen) if (s === want[at]) at++;
const orderOk = at === want.length;
const emptyOk = !afterEmpty.some((s) => s.startsWith('C') || s.startsWith('D'));
console.log(`[smoke] C,D;0,C,D;7 in order: ${orderOk ? 'PASS' : 'FAIL'}; empty Enter sends no C/D: ${emptyOk ? 'PASS' : 'FAIL'}`);
process.exit(orderOk && emptyOk ? 0 : 1);
