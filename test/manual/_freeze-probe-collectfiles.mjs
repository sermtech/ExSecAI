/**
 * READ-ONLY probe: how long does MemoryIndex's file scan block the event loop
 * against the live MEMORY tree, and how much of that tree does SKIP_PATTERNS
 * actually exclude?
 *
 * collectFiles() is fully SYNCHRONOUS (readdirSync recursion), so its wall time
 * is event-loop block time, one for one. It runs on every sync(): once at every
 * process start and again on every debounced watcher event.
 *
 * Reads directory entries only -- never file contents. Writes nothing.
 *
 * Usage: node test/manual/_freeze-probe-collectfiles.mjs <memoryDir>
 */
import fs from 'fs';
import path from 'path';
import { collectFiles, shouldSkip, SKIP_PATTERNS } from '../../scripts/core/memory-file-scanner.js';

const memDir = process.argv[2];
if (!memDir) throw new Error('usage: _freeze-probe-collectfiles.mjs <memoryDir>');

// What does shouldSkip actually reject at the top level?
console.log(`SKIP_PATTERNS: ${SKIP_PATTERNS.join(', ')}\n`);
console.log('top-level entry                     shouldSkip?');
for (const e of fs.readdirSync(memDir, { withFileTypes: true })) {
  if (!e.isDirectory()) continue;
  console.log(`  ${e.name.padEnd(34)} ${shouldSkip(e.name) ? 'SKIPPED' : 'WALKED'}`);
}

// Event-loop lag sampler. A synchronous walk starves it completely, so the
// max recorded lag IS the block the rest of the process saw.
let maxLag = 0;
let last = Date.now();
const sampler = setInterval(() => {
  const now = Date.now();
  const lag = now - last - 50;
  if (lag > maxLag) maxLag = lag;
  last = now;
}, 50);

await new Promise((r) => setTimeout(r, 200));
maxLag = 0; last = Date.now();

const t0 = Date.now();
let files;
try {
  files = collectFiles(memDir);
} catch (e) {
  clearInterval(sampler);
  console.log(`\ncollectFiles THREW after ${Date.now() - t0}ms: ${e.message}`);
  process.exit(0);
}
const ms = Date.now() - t0;
await new Promise((r) => setTimeout(r, 60));
clearInterval(sampler);

console.log(`\ncollectFiles: ${ms}ms   indexable files returned: ${files.length}`);
console.log(`event loop blocked: ${maxLag}ms`);
const byTop = new Map();
for (const f of files) {
  const top = f.relPath.split(/[\\/]/)[0];
  byTop.set(top, (byTop.get(top) || 0) + 1);
}
console.log('\nindexable files by top-level:');
for (const [k, v] of [...byTop].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
  console.log(`  ${k.padEnd(34)} ${v}`);
}
console.log(`\n(memoryDir = ${path.resolve(memDir)})`);
