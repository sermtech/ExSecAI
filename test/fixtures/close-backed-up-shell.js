/**
 * Child process for test/terminal-host-hardening.test.js H6. Opens a shell in
 * the host's own PtySessionTable, floods it, keeps this thread busy for a
 * second so the output backs up (as a checkpoint pass or a burst through the
 * emulator does in the host), then closes the shell. Prints CLOSED once the
 * close returned and the shell is gone. A hang here IS the bug: node-pty's
 * Windows close (ClosePseudoConsole) waits for output only this thread reads.
 * argv: <terminalsDir> <claudeProjectsDir>
 */
import { PtySessionTable } from '../../scripts/dashboard/terminal-host/pty-sessions.js';
import { floodLoop } from './shell-commands.js';

const [root, claudeProjectsDir] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir, onEvent: () => {} });
table.spawn({ id: 'f', cwd: root, cols: 120, rows: 30 });
const session = table.sessions.get('f');
const shellPid = session.pty.pid;
for (let i = 0; i < 200 && session.activity.status !== 'idle'; i++) await sleep(100);
if (session.activity.status !== 'idle') throw new Error(`the shell never reached its prompt (status ${session.activity.status})`);
table.write({ id: 'f', data: `${floodLoop()}\r` });
await sleep(1500);
const end = Date.now() + 1000;
while (Date.now() < end) { /* this thread busy while the shell floods: its output backs up */ }
await table.kill({ id: 'f', reason: 'client-destroy' });
for (let i = 0; i < 100 && alive(shellPid); i++) await sleep(100);
if (alive(shellPid)) throw new Error(`the shell (pid ${shellPid}) is still running 10 s after its close`);
console.log('CLOSED');
await table.shutdown();
process.exit(0);
