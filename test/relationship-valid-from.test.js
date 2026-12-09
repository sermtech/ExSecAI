/**
 * Temporal KG Phase 1, Increment 3: rule-based valid_from stamping on BOTH
 * rebuild paths + the incremental-reset guard (the highest-risk item).
 *
 * - Full rebuild stamps valid_from = freshest source mtime; valid_to/
 *   superseded_by default to ''.
 * - Incremental rebuild PRESERVES an existing edge's valid_to/superseded_by
 *   (rule-based re-extraction must NOT reset a superseded edge back to active --
 *   the edge analogue of the 2026-07-02 self-delete bug).
 *
 * The reset guard marks supersession via a raw mergeInsert (the same upsert
 * key graphSearch/supersede use) because supersedeRelationship lands later
 * (Increment 8); this isolates the incremental write logic under test.
 *
 * Real LanceDB-backed MemoryIndex + real embed worker (minutes).
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

function makeMemoryDir(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-validfrom-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(memDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return memDir;
}

const findAliceBob = (rows) => rows.find(
  (r) =>
    (r.source_entity === 'alice_johnson' && r.target_entity === 'bob_smith') ||
    (r.source_entity === 'bob_smith' && r.target_entity === 'alice_johnson'),
);

test('full rebuild stamps valid_from; incremental preserves a superseded edge', async () => {
  // Lowercase sentence start after the heading keeps the NER regex from merging
  // the heading word with the first name; "works with" separates the two names,
  // so alice_johnson and bob_smith form as distinct co-occurring person entities.
  const memDir = makeMemoryDir({
    'team.md': '## Roster\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  // Full rebuild stamped valid_from = team.md mtime; valid_to/superseded_by ''.
  const rows = await idx.relationshipsTable.query().limit(1000).toArray();
  const edge = findAliceBob(rows);
  assert.ok(edge, 'alice<->bob edge exists after full rebuild');
  const expectedFrom = new Date(fs.statSync(path.join(memDir, 'team.md')).mtimeMs).toISOString();
  assert.equal(edge.valid_from, expectedFrom, 'valid_from = source mtime');
  assert.equal(edge.valid_to, '', 'valid_to unset by default');
  assert.equal(edge.superseded_by, '', 'superseded_by unset by default');

  // Simulate a supersession by directly upserting valid_to/superseded_by on
  // the pair key (supersedeRelationship is Increment 8).
  const supAt = new Date().toISOString();
  await idx.relationshipsTable
    .mergeInsert(['source_entity', 'target_entity'])
    .whenMatchedUpdateAll()
    .whenNotMatchedInsertAll()
    .execute([{ ...edge, vector: Array.from(edge.vector), valid_to: supAt, superseded_by: 'manual' }]);

  // Touch an UNRELATED file and run an incremental rebuild.
  const otherContent = '## Other Topic\n\nAn unrelated note about widgets.\n';
  fs.writeFileSync(path.join(memDir, 'other.md'), otherContent, 'utf8');
  await idx._extractAndStoreGraph({
    changedFileContents: [{ absPath: path.join(memDir, 'other.md'), relPath: 'other.md', content: otherContent }],
    deletedSources: [],
  });

  // The superseded edge must STILL be superseded (reset guard).
  const rows2 = await idx.relationshipsTable.query().limit(1000).toArray();
  const edge2 = findAliceBob(rows2);
  assert.ok(edge2, 'edge still present after incremental');
  assert.equal(edge2.valid_to, supAt, 'valid_to preserved across incremental (RESET GUARD)');
  assert.equal(edge2.superseded_by, 'manual', 'superseded_by preserved across incremental');
  assert.ok(edge2.valid_from && edge2.valid_from.length > 0, 'valid_from preserved across incremental');

  idx.close();
});
