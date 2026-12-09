import { test } from 'node:test';
import assert from 'node:assert';
import { resolveMemoryRoot } from '../scripts/dashboard/server/lib/memory-index-singleton.js';

/**
 * WHOSE MEMORY IS IT? The personal memory index is DATA_ROOT-scoped, and it
 * must not be possible for whoever calls first to decide otherwise.
 *
 * It was. `getSharedMemoryIndex(projectRoot)` bound the process-wide singleton
 * on first call, keyed on `isInitialized`, and every later caller with a
 * different root got a console.warn and the wrong index anyway. Opening a
 * workspace in the dashboard routes `workspace.directory` into
 * `agent-bootstrap.js#bootstrapAgentSession`, which calls
 * `getSharedMemoryIndex` unconditionally -- so opening a workspace bound the
 * user's personal memory to that workspace's folder.
 *
 * Measured on the live install 2026-08-20: the real store at
 * D:\ExSecAI-Data\MEMORY\.lancedb held 600 indexed files (6000 chunks, 9900
 * entities, 14000 relationships), while the running dashboard reported
 * filesIndexed: 0 and served a two-byte `{}` hash cache it had freshly written
 * into a class-notes folder at D:\docs\...\CRS101\MEMORY\.lancedb.
 *
 * The damage is not just empty search. The same index is handed to
 * createSharedAgentTools, so memory_search and memory_graph_query return
 * nothing for chat, tasks, live-assist and subagents -- the assistant behaves
 * as though it has never met you -- and the file watcher watches the wrong
 * directory, so every real edit goes unindexed for the life of the process.
 *
 * The rule: the first EXPLICIT binding wins and is never silently replaced.
 */

test('with nothing bound yet, the requested root becomes the binding', () => {
  const r = resolveMemoryRoot(null, 'D:/ExSecAI-Data');
  assert.strictEqual(r.mismatch, false);
  assert.strictEqual(r.root, 'D:/ExSecAI-Data');
});

test('a second caller asking for the SAME root is not a mismatch', () => {
  // Path shape must not matter -- separators and trailing slashes vary by
  // caller, and a false mismatch would be noise that trains people to ignore it.
  const sameRoot = process.platform === 'win32' ? 'D:\\ExSecAI-Data' : 'D:/ExSecAI-Data/';
  const r = resolveMemoryRoot('D:/ExSecAI-Data', sameRoot);
  assert.strictEqual(r.mismatch, false);
  assert.strictEqual(r.root, 'D:/ExSecAI-Data');
});

test('a workspace cannot steal the binding -- the bound root wins', () => {
  // The live defect, as a single assertion.
  const r = resolveMemoryRoot(
    'D:/ExSecAI-Data',
    'D:/docs/personal/classes/CRS101',
  );
  assert.strictEqual(r.root, 'D:/ExSecAI-Data', 'must keep the DATA_ROOT binding');
  assert.strictEqual(r.mismatch, true, 'and must report that it refused');
});

test('a caller with no root at all keeps the existing binding', () => {
  const r = resolveMemoryRoot('D:/ExSecAI-Data', undefined);
  assert.strictEqual(r.root, 'D:/ExSecAI-Data');
  assert.strictEqual(r.mismatch, false);
});
