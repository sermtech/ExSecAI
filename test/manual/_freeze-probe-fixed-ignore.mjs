/**
 * READ-ONLY probe: what would the MEMORY watcher cost if _buildIgnored used
 * chokidar 5's supported matcher form (a FUNCTION) instead of glob strings,
 * and excluded the stale .lancedb.old-* / *.backup-* trees?
 *
 * Watches the live MEMORY dir with the corrected ignore, samples this process's
 * own Windows HandleCount before and after, and reports the walk time.
 * Registers watches and reads directory entries only. Writes nothing anywhere.
 *
 * Usage: node test/manual/_freeze-probe-fixed-ignore.mjs <memoryDir>
 */
import path from 'path';
import { execSync } from 'child_process';
import chokidar from 'chokidar';

const memDir = process.argv[2];
if (!memDir) throw new Error('usage: _freeze-probe-fixed-ignore.mjs <memoryDir>');

function handles() {
  return Number(execSync(
    `powershell -NoProfile -Command "(Get-Process -Id ${process.pid}).HandleCount"`,
    { encoding: 'utf8' },
  ).trim());
}

// chokidar 5 supports function matchers. It calls this with the ABSOLUTE path
// of every candidate, so the test is on the path relative to memDir.
const HOT = new Set(['daily_cost.json', 'events.jsonl', 'subagent-registry.json', 'NOTES.md']);
const ignored = (p) => {
  const rel = path.relative(memDir, p).split(path.sep).join('/');
  if (!rel) return false;
  const top = rel.split('/')[0];
  if (top.startsWith('.lancedb')) return true;            // current AND .old-*
  if (top === 'announcements' || top === 'locks') return true;
  if (/\.(backup|old)-\d{8}$/.test(top)) return true;     // knowledge.backup-2026-08-03
  if (HOT.has(rel)) return true;
  if (rel === 'evolution/insights.md') return true;
  if (rel.endsWith('/.knowledge-graph-cache.json')) return true;
  return false;
};

const base = handles();
const t0 = Date.now();
const watcher = chokidar.watch(memDir, {
  ignored,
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

console.log(`memDir              : ${path.resolve(memDir)}`);
console.log(`walk (ready) time   : ${readyMs}ms`);
console.log(`dirs registered     : ${dirs}`);
console.log(`child entries       : ${entries}`);
console.log(`handles before/after: ${base} / ${after}   delta=${after - base}`);
console.log('');
console.log('for comparison, the CURRENT ignore list leaves ~109,376 entries watched');
console.log('at a measured 1.000 OS handle per entry.');

await watcher.close();
