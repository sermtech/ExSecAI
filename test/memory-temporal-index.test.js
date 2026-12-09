/**
 * Slow integration tests for temporal columns / supersession / recency on the
 * real LanceDB-backed MemoryIndex. Uses a temp MEMORY dir; the embed worker is
 * exercised for real (minutes). Seeds deterministic entities via markdown
 * headings (## Foo Bar -> topic entity 'foo_bar', see entity-extractor rule 3).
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-temporal-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(memDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return memDir;
}

test('entity records carry last_seen/valid_until/superseded_by after sync', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Alpha Widget\n\nSome content about the alpha widget system.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const rows = await idx.getAllEntities();
  assert.ok(rows.length > 0, 'at least one entity extracted');
  const e = rows.find((r) => r.entity_id === 'alpha_widget') || rows[0];
  assert.equal(typeof e.last_seen, 'string');
  assert.ok(e.last_seen.length > 0, 'last_seen populated from source mtime');
  assert.equal(e.valid_until, '');
  assert.equal(e.superseded_by, '');
  idx.close();
});

test('_migrateEntityTable adds defaults to a legacy table and is idempotent', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Beta Widget\n\nBeta widget content here.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  // Migrating an already-current table is a no-op (idempotent).
  const before = await idx.getAllEntities();
  const migrated1 = await idx._migrateEntityTable(idx.entitiesTable);
  assert.equal(migrated1, false, 'current table: migration is a no-op');
  const after1 = await idx.getAllEntities();
  assert.equal(after1.length, before.length);

  // Build a genuinely legacy table (old column set, no temporal fields) via
  // the same lancedb API the index uses, then migrate it directly.
  const legacy = await idx.db.createTable('legacy_entities', [{
    vector: [0.1, 0.2, 0.3],
    entity_id: 'old_e',
    entity_name: 'Old E',
    entity_type: 'topic',
    description: 'legacy row',
    sources: '["notes.md"]',
    mention_count: 1,
    extraction_method: 'rule',
  }]);
  const schemaBefore = (await legacy.schema()).fields.map((f) => f.name);
  assert.ok(!schemaBefore.includes('last_seen'), 'legacy table lacks last_seen');
  // Migration drops+recreates under the same name and returns the fresh handle.
  const migrated2 = await idx._migrateEntityTable(legacy);
  assert.ok(migrated2, 'legacy table was migrated (returns new handle)');
  const rows = await migrated2.query().limit(10).toArray();
  assert.equal(rows[0].last_seen, '');
  assert.equal(rows[0].valid_until, '');
  assert.equal(rows[0].superseded_by, '');
  // Idempotent second run on the migrated handle.
  const migrated3 = await idx._migrateEntityTable(migrated2);
  assert.equal(migrated3, false);
  // Crash-safety staging: the migration writes a JSON backup of the rows
  // before dropTable and deletes it only after the rebuilt table verifies.
  // After a successful migration the backup must be gone.
  const backupPath = path.join(idx.dbPath, '.legacy_entities-migration-backup.json');
  assert.ok(!fs.existsSync(backupPath), 'migration backup removed after successful verify');
  idx.close();
});

test('supersedeEntity marks old entity and default graphSearch hides it', async () => {
  const memDir = makeMemoryDir({
    // Two heading-derived topic entities: old_widget and new_widget.
    'notes.md': '## Old Widget\n\nThe old widget approach.\n\n## New Widget\n\nThe new widget approach.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  await idx.supersedeEntity('old_widget', { byEntityId: 'new_widget' });
  const all = await idx.getAllEntities();
  const old = all.find((e) => e.entity_id === 'old_widget');
  assert.ok(old, 'old_widget row still present (dimmed, not deleted)');
  assert.equal(old.superseded_by, 'new_widget');
  assert.ok(old.valid_until, 'valid_until stamped');

  const res = await idx.graphSearch('widget', { mode: 'local' });
  assert.ok(!res.entities.some((e) => e.entity_id === 'old_widget'), 'superseded hidden by default');

  const withOld = await idx.graphSearch('widget', { mode: 'local', includeSuperseded: true });
  assert.ok(withOld.entities.some((e) => e.entity_id === 'old_widget'), 'includeSuperseded reveals it');
  idx.close();
});

test('supersedeEntity fails fast on unknown ids', async () => {
  const memDir = makeMemoryDir({ 'notes.md': '## Gamma Widget\n\nGamma content.\n' });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  await assert.rejects(() => idx.supersedeEntity('ghost', { byEntityId: 'ghost2' }), /not found/i);
  idx.close();
});

test('incremental rebuild reuses prior last_seen for entities without new contributions', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Alpha Widget\n\nAlpha widget content.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const before = (await idx.getAllEntities()).find((e) => e.entity_id === 'alpha_widget');
  assert.ok(before && before.last_seen, 'alpha_widget has last_seen after full sync');

  // Bump notes.md mtime WITHOUT changing content. If the incremental path
  // recomputed last_seen from source mtimes for untouched entities (the
  // corpus-sized-statSync CPU storm class), alpha_widget's last_seen would
  // move to this new mtime.
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(memDir, 'notes.md'), future, future);

  // Incremental rebuild with ONLY an unrelated file changed.
  const otherContent = '## Other Thing\n\nUnrelated content.\n';
  fs.writeFileSync(path.join(memDir, 'other.md'), otherContent, 'utf8');
  await idx._extractAndStoreGraph({
    changedFileContents: [{ absPath: path.join(memDir, 'other.md'), relPath: 'other.md', content: otherContent }],
    deletedSources: [],
  });

  const rows = await idx.getAllEntities();
  const alphaAfter = rows.find((e) => e.entity_id === 'alpha_widget');
  assert.equal(alphaAfter.last_seen, before.last_seen, 'untouched entity keeps prior last_seen (not re-statted)');
  const other = rows.find((e) => e.entity_id === 'other_thing');
  assert.ok(other && other.last_seen, 'changed-file entity gets a fresh last_seen');
  idx.close();
});

test('supersedeEntity updates the in-memory graph so getEntity reflects it', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Old Widget\n\nOld approach.\n\n## New Widget\n\nNew approach.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  await idx.supersedeEntity('old_widget', { byEntityId: 'new_widget' });
  const ent = await idx.getEntity('old_widget');
  assert.ok(ent, 'entity still retrievable');
  assert.equal(ent.superseded_by, 'new_widget', 'getEntity sees supersession without a rebuild');
  assert.ok(ent.valid_until, 'getEntity sees valid_until stamp');
  idx.close();
});

test('superseded-id scan is cached across graphSearch calls', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Old Widget\n\nOld approach.\n\n## New Widget\n\nNew approach.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  await idx.supersedeEntity('old_widget', {});

  const res1 = await idx.graphSearch('widget', { mode: 'local' });
  assert.ok(!res1.entities.some((e) => e.entity_id === 'old_widget'), 'first search hides superseded');
  assert.ok(Array.isArray(idx._supersededRowsCache), 'candidate rows cached after first search');

  // Oracle: a re-scan assigns a NEW array to _supersededRowsCache; with the
  // cache warm the reference must survive the second search unchanged.
  // (Counting table.query() calls is the wrong oracle -- LanceDB routes
  // vectorSearch/search through query() internally.)
  const cacheRef = idx._supersededRowsCache;
  const res2 = await idx.graphSearch('widget', { mode: 'local' });
  assert.strictEqual(idx._supersededRowsCache, cacheRef, 'second search reuses the cached scan');
  assert.ok(!res2.entities.some((e) => e.entity_id === 'old_widget'), 'behavior unchanged with cache');

  // Invalidation: superseding again clears the cache for the next search.
  await idx.supersedeEntity('new_widget', {});
  assert.strictEqual(idx._supersededRowsCache, null, 'supersedeEntity invalidates the cache');
  idx.close();
});

test('recency boost ranks a fresh entity above an equally-matched stale one', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Fresh Ent\n\nabc.\n\n## Stale Ent\n\nabc.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  // Give both entities the SAME embedding vector + description so their raw
  // relevance to the query is identical; recency is then the only tie-breaker.
  // Set directly via mergeInsert on entity_id (the same key graphSearch/
  // supersedeEntity upsert on) so the test does not depend on updateEntity.
  const setRow = async (id, lastSeen) => {
    const row = await idx._readEntityRow(id);
    await idx.entitiesTable
      .mergeInsert('entity_id')
      .whenMatchedUpdateAll()
      .whenNotMatchedInsertAll()
      .execute([{
        ...row,
        vector: [1, 0, 0].concat(Array.from(row.vector).slice(3)),
        description: 'shared topic quantum ledger',
        last_seen: lastSeen,
        sources: typeof row.sources === 'string' ? row.sources : JSON.stringify(row.sources || []),
      }]);
  };
  const twoYearsAgo = new Date(Date.now() - 730 * 86_400_000).toISOString();
  await setRow('fresh_ent', new Date().toISOString());
  await setRow('stale_ent', twoYearsAgo);
  // Refresh the FTS index so the 'description' arm sees the new text.
  try { await idx.entitiesTable.createIndex('description', { config: (await import('@lancedb/lancedb')).Index.fts(), replace: true }); } catch { /* */ }

  const res = await idx.graphSearch('shared topic quantum ledger', { mode: 'local' });
  const ids = res.entities.map((e) => e.entity_id);
  assert.ok(ids.includes('fresh_ent') && ids.includes('stale_ent'), `both present: ${ids}`);
  assert.ok(ids.indexOf('fresh_ent') < ids.indexOf('stale_ent'), `fresh before stale: ${ids}`);
  idx.close();
});

test('updateEntity persists a manual edit (regression: add-then-delete self-erasure)', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Gamma Widget\n\nGamma widget content here.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const res = await idx.updateEntity('gamma_widget', { description: 'edited by hand' });
  assert.equal(res.ok, true);
  const row = await idx._readEntityRow('gamma_widget');
  assert.ok(row, 'entity still exists in the table after a manual edit');
  assert.equal(row.description, 'edited by hand');
  assert.equal(row.extraction_method, 'manual');
  assert.ok(row.last_seen.length > 0, 'manual edit stamps last_seen');
  idx.close();
});
