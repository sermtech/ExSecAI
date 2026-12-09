/**
 * The LanceDB store lives BESIDE the memory dir, never inside it.
 *
 * With the store at MEMORY/.lancedb, an agent's `grep -r MEMORY/` read the whole
 * store -- 79 GB on 2026-09-30 -- and two chat turns sat 15 minutes until the
 * tool watchdog killed them. MEMORY/ is the folder of files to read.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryIndex, memoryIndexDbPath } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

test('memoryIndexDbPath is a sibling .index folder named after the memory dir', () => {
  const root = path.resolve('/data-root');
  assert.equal(memoryIndexDbPath(path.join(root, 'MEMORY')), path.join(root, '.index', 'MEMORY.lancedb'));
});

test('a writer sync creates the store beside MEMORY/ and nothing store-shaped inside it', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-location-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir);
  t.after(async () => {
    await terminateMemoryIndexWorker();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(memDir, 'a.md'), '# a\n\nthe kettle boils water for tea\n');

  const idx = new MemoryIndex(memDir);
  await idx.sync();
  idx.close();

  assert.ok(fs.existsSync(path.join(root, '.index', 'MEMORY.lancedb', 'memory_chunks.lance')), 'store beside MEMORY/');
  assert.deepEqual(fs.readdirSync(memDir).sort(), ['a.md'], 'MEMORY/ holds only the notes');
});
