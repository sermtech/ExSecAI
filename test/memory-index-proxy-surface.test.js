/**
 * Drift guard for the memory index's process boundary.
 *
 * `MEMORY_INDEX_METHODS` (core/memory-index-proxy.js) is the ONE list of what a
 * caller may do to the index now that it lives in a child process. A caller that
 * reaches for a method (or a property such as `hashCache`) that is not on it would
 * get `undefined is not a function` at runtime, on a path no unit test may cover.
 * These tests fail at review time instead:
 *  - every `memIdx.x` / `memoryIndex.x` / `getMemIdx().x` / `getIdx().x` in scripts/
 *    names something on the list (or a proxy-only member)
 *  - every listed method really exists on MemoryIndex, so the list cannot rot the
 *    other way and promise something the host will fail to call
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMORY_INDEX_METHODS, MemoryIndexProxy } from '../scripts/core/memory-index-proxy.js';
import { MemoryIndex } from '../scripts/core/memory-index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'scripts');

// Members the proxy has that MemoryIndex does not (status endpoints and RPC escape hatch).
const PROXY_ONLY = new Set(['status', 'syncing', 'closed', 'call']);

// Files that own or wrap a real MemoryIndex directly, not through the proxy.
const DIRECT_OWNERS = new Set([
  'scripts/core/memory-index.js',
  'scripts/core/memory-index-proxy.js',
  'scripts/core/memory-index-host.js',
  'scripts/compact-memory-index.js',
]);

const SKIP_DIRS = new Set(['node_modules', 'dist', 'client', 'patches']);

// Variable names every caller binds the index to.
const USE = /\b(?:memIdx|memoryIndex|memoryIdx|getMemIdx\(\)|getIdx\(\))\s*\??\.\s*([A-Za-z_$][\w$]*)/g;

/** Members a source text uses on an index binding that the proxy does not offer. */
export function findUnlistedMembers(source) {
  const bad = new Set();
  const total = [];
  for (const m of source.matchAll(USE)) {
    total.push(m[1]);
    if (!(m[1] in MEMORY_INDEX_METHODS) && !PROXY_ONLY.has(m[1])) bad.add(m[1]);
  }
  return { bad: [...bad], total };
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(path.join(dir, entry.name));
    } else if (/\.(js|mjs|ts)$/.test(entry.name)) {
      yield path.join(dir, entry.name);
    }
  }
}

test('the scanner flags a member that is not on the list (instrument check)', () => {
  const { bad, total } = findUnlistedMembers('const r = memIdx.search(q);\nmemIdx.hashCache.size;\ngetMemIdx().dropTable();');
  assert.deepEqual(total, ['search', 'hashCache', 'dropTable']);
  assert.deepEqual(bad.sort(), ['dropTable', 'hashCache']);
});

test('every member a caller uses on the shared memory index is on the proxy list', () => {
  const offenders = [];
  let sites = 0;
  const seen = new Set();
  for (const file of walk(SCRIPTS)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (DIRECT_OWNERS.has(rel)) continue;
    const { bad, total } = findUnlistedMembers(fs.readFileSync(file, 'utf8'));
    sites += total.length;
    total.forEach((t) => seen.add(t));
    if (bad.length) offenders.push(`${rel}: ${bad.join(', ')}`);
  }
  assert.ok(sites >= 20, `only ${sites} call sites found; the scanner regex has stopped matching real callers`);
  for (const known of ['search', 'graphSearch', 'sync']) assert.ok(seen.has(known), `scanner never saw ${known}`);
  assert.deepEqual(offenders, [], `callers use members missing from MEMORY_INDEX_METHODS:\n${offenders.join('\n')}`);
});

test('every listed method exists on MemoryIndex, and the proxy exposes every one', () => {
  const missing = Object.keys(MEMORY_INDEX_METHODS).filter((m) => typeof MemoryIndex.prototype[m] !== 'function');
  assert.deepEqual(missing, [], `listed but not on MemoryIndex: ${missing.join(', ')}`);
  const unexposed = Object.keys(MEMORY_INDEX_METHODS).filter((m) => typeof MemoryIndexProxy.prototype[m] !== 'function');
  assert.deepEqual(unexposed, [], `listed but not callable on the proxy: ${unexposed.join(', ')}`);
});
