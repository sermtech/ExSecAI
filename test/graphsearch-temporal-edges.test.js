/**
 * Temporal KG Phase 1, Increment 7: time-aware graphSearch (asOf).
 *
 * An edge with a closed valid-time window [valid_from, valid_to] must:
 *   - be HIDDEN at asOf = now (window already ended),
 *   - be SHOWN at an asOf INSIDE the window (time-travel: "who was X then"),
 *   - be HIDDEN at an asOf BEFORE valid_from (not yet begun),
 *   - be SHOWN with includeSuperseded: true regardless of asOf.
 *
 * The window is applied to the stored edge row via a raw mergeInsert (the same
 * pair-key upsert supersedeRelationship uses; that method lands in Increment 8),
 * then the in-memory graph is rebuilt from the mutated table so BOTH the global
 * branch (table rows) and the local branch (graphology edges) are exercised.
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-gse-'));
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

// Does the result contain the alice<->bob relationship (either direction)?
const hasAliceBob = (res) => res.relationships.some((r) => {
  const s = r.source || r.source_entity;
  const t = r.target || r.target_entity;
  return (s === 'alice_johnson' && t === 'bob_smith') || (s === 'bob_smith' && t === 'alice_johnson');
});

test('graphSearch time-travels edges via asOf; hides expired edges by default', async () => {
  const memDir = makeMemoryDir({
    'team.md': '## Roster\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  const rows = await idx.relationshipsTable.query().limit(1000).toArray();
  const edge = findAliceBob(rows);
  assert.ok(edge, 'alice<->bob edge exists');

  // Close the edge's window in the past: valid from 2020, ended 2021.
  const validFrom = '2020-01-01T00:00:00.000Z';
  const validTo = '2021-01-01T00:00:00.000Z';
  await idx.relationshipsTable
    .mergeInsert(['source_entity', 'target_entity'])
    .whenMatchedUpdateAll()
    .whenNotMatchedInsertAll()
    .execute([{ ...edge, vector: Array.from(edge.vector), valid_from: validFrom, valid_to: validTo, superseded_by: 'manual' }]);
  // Propagate the window onto the in-memory graph so the local branch filters too.
  await idx._openGraphTables();

  const q = 'roster project alice bob';
  for (const mode of ['global', 'hybrid']) {
    // Default asOf = now: window ended in 2021 -> edge hidden.
    const now = await idx.graphSearch(q, { mode });
    assert.ok(!hasAliceBob(now), `${mode}: expired edge hidden at now`);

    // asOf inside the window -> edge shown (time-travel).
    const inside = await idx.graphSearch(q, { mode, asOf: new Date('2020-06-01T00:00:00.000Z') });
    assert.ok(hasAliceBob(inside), `${mode}: edge visible at asOf inside window`);

    // asOf before valid_from -> not yet begun -> hidden.
    const before = await idx.graphSearch(q, { mode, asOf: new Date('2019-01-01T00:00:00.000Z') });
    assert.ok(!hasAliceBob(before), `${mode}: edge hidden at asOf before valid_from`);

    // includeSuperseded -> shown regardless of asOf.
    const withSup = await idx.graphSearch(q, { mode, includeSuperseded: true });
    assert.ok(hasAliceBob(withSup), `${mode}: includeSuperseded reveals the edge`);
  }

  idx.close();
});
