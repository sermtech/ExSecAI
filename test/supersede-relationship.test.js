/**
 * Temporal KG Phase 1, Increment 8: supersedeRelationship.
 *
 * Mirror of supersedeEntity for edges: read the edge row by (source, target),
 * set valid_to + superseded_by, upsert via mergeInsert on the pair key (NOT
 * delete+add), and mirror onto the in-memory graph edge so graphSearch's local
 * branch reflects it without a rebuild. The supersession must survive an
 * unrelated incremental rebuild (ties to Increment 3's reset guard) and
 * supersedeRelationship must fail fast on an unknown edge.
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-suprel-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(memDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return memDir;
}

const hasAliceBob = (res) => res.relationships.some((r) => {
  const s = r.source || r.source_entity;
  const t = r.target || r.target_entity;
  return (s === 'alice_johnson' && t === 'bob_smith') || (s === 'bob_smith' && t === 'alice_johnson');
});

test('supersedeRelationship windows the row + in-memory edge and survives incremental', async () => {
  const memDir = makeMemoryDir({
    'team.md': '## Roster\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  const at = new Date().toISOString();
  const res = await idx.supersedeRelationship('alice_johnson', 'bob_smith', { byEdgeKey: 'manual', at });
  assert.equal(res.ok, true);

  // Row updated (found in either stored direction).
  const row = await idx._readRelationshipRow('alice_johnson', 'bob_smith');
  assert.ok(row, 'edge row still present (dimmed, not deleted)');
  assert.equal(row.valid_to, at, 'valid_to set on the row');
  assert.equal(row.superseded_by, 'manual', 'superseded_by set on the row');
  assert.ok(row.valid_from && row.valid_from.length > 0, 'valid_from preserved (full row spread)');

  // In-memory graph edge updated too (local branch reflects it without rebuild).
  const edges = idx.memoryGraph.getEdgesForEntity('alice_johnson');
  const ab = edges.find((e) => e.source === 'bob_smith' || e.target === 'bob_smith');
  assert.ok(ab, 'in-memory alice<->bob edge present');
  assert.equal(ab.valid_to, at, 'in-memory edge valid_to set');
  assert.equal(ab.superseded_by, 'manual', 'in-memory edge superseded_by set');

  // graphSearch hides it by default now (both branches).
  const now = await idx.graphSearch('roster project alice bob', { mode: 'hybrid' });
  assert.ok(!hasAliceBob(now), 'superseded edge hidden by default');
  const withSup = await idx.graphSearch('roster project alice bob', { mode: 'hybrid', includeSuperseded: true });
  assert.ok(hasAliceBob(withSup), 'includeSuperseded reveals it');

  // Incremental rebuild of an unrelated file must NOT resurrect it.
  const other = '## Other Topic\n\nAn unrelated note about widgets.\n';
  fs.writeFileSync(path.join(memDir, 'other.md'), other, 'utf8');
  await idx._extractAndStoreGraph({
    changedFileContents: [{ absPath: path.join(memDir, 'other.md'), relPath: 'other.md', content: other }],
    deletedSources: [],
  });
  const row2 = await idx._readRelationshipRow('alice_johnson', 'bob_smith');
  assert.equal(row2.valid_to, at, 'still superseded after incremental (reset guard)');
  assert.equal(row2.superseded_by, 'manual', 'superseded_by preserved after incremental');

  idx.close();
});

test('supersedeRelationship fails fast on an unknown edge', async () => {
  const memDir = makeMemoryDir({ 'notes.md': '## Solo\n\nthe note. Carol White writes alone.\n' });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  await assert.rejects(() => idx.supersedeRelationship('ghost', 'phantom', {}), /not found/i);
  idx.close();
});
