/**
 * Verify the SHIPPED watcher ignore rule against the real MEMORY tree.
 *
 * The earlier probe (_freeze-probe-fixed-ignore.mjs) used a hand-written
 * function to size the fix. This one imports the actual
 * core/memory-file-scanner.js#makeWatcherIgnore the dashboard now passes to
 * chokidar, so it measures what ships rather than what was proposed.
 *
 * Read-only: registers watches and reads directory entries. Writes nothing.
 *
 * Usage: node test/manual/_freeze-probe-shipped-watcher.mjs <memoryDir>
 */
import path from 'path';
import { execSync } from 'child_process';
import chokidar from 'chokidar';
import { makeWatcherIgnore } from '../../scripts/core/memory-file-scanner.js';

const memDir = process.argv[2];
if (!memDir) throw new Error('usage: _freeze-probe-shipped-watcher.mjs <memoryDir>');

const handles = () => Number(execSync(
  `powershell -NoProfile -Command "(Get-Process -Id ${process.pid}).HandleCount"`,
  { encoding: 'utf8' },
).trim());

const base = handles();
const t0 = Date.now();
const watcher = chokidar.watch(memDir, {
  ignored: makeWatcherIgnore(memDir),
  ignoreInitial: true,
  persistent: true,
  awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 250 },
});
await new Promise((r) => watcher.once('ready', r));
const readyMs = Date.now() - t0;
const after = handles();

const watched = watcher.getWatched();
const dirs = Object.keys(watched).length;
const entries = Object.values(watched).reduce((n, v) => n + v.length, 0);

// Anything still watched that should not be is the interesting part, so name it.
const suspicious = Object.keys(watched)
  .map((d) => path.relative(memDir, d))
  .filter((rel) => /\.lancedb|\.backup-|\.old-|announcements|locks/.test(rel));

console.log(`memDir            : ${path.resolve(memDir)}`);
console.log(`walk (ready)      : ${readyMs}ms`);
console.log(`dirs registered   : ${dirs}`);
console.log(`entries watched   : ${entries}`);
console.log(`handles delta     : ${after - base}   (chokidar takes exactly 1.000 per entry)`);
console.log(`suspicious dirs   : ${suspicious.length ? suspicious.join(', ') : '(none)'}`);
console.log('');
console.log('Before this fix the same tree registered 109,376 entries.');

await watcher.close();
