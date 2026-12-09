/**
 * Child process for test/terminal-host-hardening.test.js H7: a REAL terminal
 * host (host.js, imported) that wedges. Once it has won the pipe and written
 * its info file, its thread blocks forever, as a host stuck inside a console
 * close did (2026-11-28). Its command line names host.js and the terminals
 * directory as the dashboard's own spawn does. It starts one child first (a
 * stand-in for its shells' consoles) and prints CHILD <pid>.
 * With --wedge-when=<file> it serves normally until that file exists, then wedges.
 * argv: <host.js path> --terminals-dir=<dir> [--claude-projects-dir=<dir>] [--wedge-when=<file>]
 */
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { hostPaths } from '../../scripts/dashboard/terminal-host/protocol.js';

const dirArg = process.argv.find((a) => a.startsWith('--terminals-dir='));
if (!dirArg) throw new Error('--terminals-dir=<dir> is required');
const { info } = hostPaths(dirArg.slice('--terminals-dir='.length));
const wedgeWhen = process.argv.find((a) => a.startsWith('--wedge-when='))?.slice('--wedge-when='.length) ?? null;
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
console.log(`CHILD ${child.pid}`);
await import(pathToFileURL(process.argv[2]).href);
const timer = setInterval(() => {
  fsp.readFile(info, 'utf8').then(async (text) => {
    if (JSON.parse(text).pid !== process.pid) return;
    if (wedgeWhen && !(await fsp.stat(wedgeWhen).then(() => true, () => false))) return;
    clearInterval(timer);
    console.log('WEDGED');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // blocks this thread forever
  }, () => { /* not written yet */ });
}, 50);
