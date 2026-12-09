/**
 * Temporal KG Phase 1, Increment 2: _migrateRelationshipTable.
 *
 * Line-for-line mirror of _migrateEntityTable for the relationships table's 3
 * new temporal columns (valid_from/valid_to/superseded_by). Same crash-safe
 * recipe: backup-first JSON, drop+recreate under the same name, row-count
 * verify (throw on mismatch), unlink backup, rebuild FTS on 'description';
 * idempotent no-op when columns already present; empty/absent table => no-op.
 *
 * Real LanceDB-backed MemoryIndex on a temp dir + real embed worker (minutes).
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-relmig-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(memDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return memDir;
}

test('_migrateRelationshipTable adds temporal defaults to a legacy table and is idempotent', async () => {
  const memDir = makeMemoryDir({
    'notes.md': '## Team Roster\n\nAlice Johnson works with Bob Smith on the team.\n',
  });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  // Build a genuinely legacy relationships table (old column set, no temporal
  // fields) via the same lancedb API the index uses, then migrate it directly.
  const legacy = await idx.db.createTable('legacy_relationships', [{
    vector: [0.1, 0.2, 0.3],
    source_entity: 'alice_johnson',
    target_entity: 'bob_smith',
    keywords: 'co_occurs',
    description: 'alice and bob co-occur',
    weight: 1.0,
    source_file: 'notes.md',
    edge_type: 'co_occurs',
    extraction_method: 'rule',
  }]);
  const schemaBefore = (await legacy.schema()).fields.map((f) => f.name);
  assert.ok(!schemaBefore.includes('valid_from'), 'legacy table lacks valid_from');
  assert.ok(!schemaBefore.includes('valid_to'), 'legacy table lacks valid_to');
  assert.ok(!schemaBefore.includes('superseded_by'), 'legacy table lacks superseded_by');

  // Migration drops+recreates under the same name and returns the fresh handle.
  const migrated = await idx._migrateRelationshipTable(legacy);
  assert.ok(migrated, 'legacy table was migrated (returns new handle)');
  const rows = await migrated.query().limit(10).toArray();
  assert.equal(rows.length, 1, 'row count preserved');
  assert.equal(rows[0].valid_from, '');
  assert.equal(rows[0].valid_to, '');
  assert.equal(rows[0].superseded_by, '');
  assert.equal(rows[0].source_entity, 'alice_johnson', 'existing columns preserved');

  // Backup staged and removed after verify.
  const backupPath = path.join(idx.dbPath, '.legacy_relationships-migration-backup.json');
  assert.ok(!fs.existsSync(backupPath), 'migration backup removed after successful verify');

  // Idempotent second run on the migrated handle.
  const migrated2 = await idx._migrateRelationshipTable(migrated);
  assert.equal(migrated2, false, 'columns present -> no-op');

  idx.close();
});

test('_migrateRelationshipTable no-ops on an empty legacy table (never drops a live name)', async () => {
  const memDir = makeMemoryDir({ 'notes.md': '## Solo Topic\n\nJust one topic.\n' });
  const idx = new MemoryIndex(memDir);
  await idx.sync();

  // Empty table lacking temporal cols: nothing to carry -> no drop, no throw.
  const empty = await idx.db.createTable('empty_relationships', [{
    vector: [0.1, 0.2, 0.3],
    source_entity: 'x',
    target_entity: 'y',
    keywords: 'co_occurs',
    description: 'seed',
    weight: 1.0,
    source_file: 'notes.md',
    edge_type: 'co_occurs',
    extraction_method: 'rule',
  }]);
  await empty.delete("source_entity = 'x'"); // now zero rows, still legacy schema
  const count = await empty.countRows();
  assert.equal(count, 0, 'table is empty');
  const migrated = await idx._migrateRelationshipTable(empty);
  assert.equal(migrated, false, 'empty legacy table -> no-op');
  // The table name still exists (was not dropped).
  const names = await idx.db.tableNames();
  assert.ok(names.includes('empty_relationships'), 'empty table name not dropped');

  idx.close();
});

test('_migrateRelationshipTable no-ops on a null/absent table', async () => {
  const memDir = makeMemoryDir({ 'notes.md': '## Solo\n\nContent.\n' });
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const migrated = await idx._migrateRelationshipTable(null);
  assert.equal(migrated, false, 'absent table -> no-op');
  idx.close();
});
