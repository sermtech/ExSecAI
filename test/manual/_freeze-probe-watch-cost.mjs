/**
 * Measure what one chokidar watch costs in OS handles per filesystem entry,
 * on a SYNTHETIC tree in os.tmpdir() -- so the real 120k-entry MEMORY tree is
 * never actually watched.
 *
 * Reports handles before/after via the process's own Windows HandleCount, then
 * extrapolates to a caller-supplied real entry count.
 *
 * Usage: node test/manual/_freeze-probe-watch-cost.mjs [files] [dirs] [realEntries]
 * Writes only under os.tmpdir().
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import chokidar from 'chokidar';

const NFILES = Number(process.argv[2] || 5000);
const NDIRS = Number(process.argv[3] || 100);
const REAL = Number(process.argv[4] || 109376);

function handles() {
  const out = execSync(
    `powershell -NoProfile -Command "(Get-Process -Id ${process.pid}).HandleCount"`,
    { encoding: 'utf8' },
  );
  return Number(out.trim());
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-cost-'));
for (let d = 0; d < NDIRS; d++) {
  const dir = path.join(root, `d${d}`);
  fs.mkdirSync(dir);
  for (let f = 0; f < NFILES / NDIRS; f++) fs.writeFileSync(path.join(dir, `f${f}.lance`), 'x');
}
const entries = NFILES + NDIRS;

const base = handles();
const t0 = Date.now();
const watcher = chokidar.watch(root, { ignoreInitial: true, persistent: true });
await new Promise((r) => watcher.once('ready', r));
const readyMs = Date.now() - t0;
const after = handles();

const delta = after - base;
const per = delta / entries;
console.log(`entries watched      : ${entries} (${NFILES} files, ${NDIRS} dirs)`);
console.log(`ready (walk) time    : ${readyMs}ms  -> ${(readyMs / entries * 1000).toFixed(2)}us/entry`);
console.log(`handles before/after : ${base} / ${after}   delta=${delta}`);
console.log(`handles per entry    : ${per.toFixed(3)}`);
console.log('');
console.log(`extrapolated to ${REAL} real MEMORY entries:`);
console.log(`  handles  ~ ${Math.round(per * REAL)}`);
console.log(`  walk     ~ ${(readyMs / entries * REAL / 1000).toFixed(1)}s`);

await watcher.close();
fs.rmSync(root, { recursive: true, force: true });
