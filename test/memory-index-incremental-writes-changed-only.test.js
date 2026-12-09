/**
 * _runIncrementalGraphRebuild must UPSERT only rows whose persisted fields
 * changed, not every entity/relationship in the store. Real LanceDB-backed
 * MemoryIndex over a temp dir + real embed worker (slow).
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-incwrite-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(memDir, rel), content, 'utf8');
  }
  return memDir;
}

const FILES = {
  'a.md': '## Team A\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n',
  'b.md': '## Team B\n\nthe roster follows. Carol White works with Dan Brown. Alice Johnson reviews it.\n',
  'c.md': '## Team C\n\nthe roster follows. Erin Stone works with Frank Hall on the budget.\n',
  'd.md': '## Team D\n\nthe roster follows. Grace Lee works with Henry Ford on the launch.\n',
};

// Capture every record passed to .execute() of a table's mergeInsert chain.
function spyMergeInsert(table, sink) {
  const orig = table.mergeInsert.bind(table);
  const wrap = (b) => new Proxy(b, {
    get(t, k) {
      const v = t[k];
      if (typeof v !== 'function') return v;
      return (...a) => {
        if (k === 'execute') sink.push(...a[0]);
        const r = v.apply(t, a);
        return r && typeof r === 'object' && typeof r.then !== 'function' ? wrap(r) : r;
      };
    },
  });
  table.mergeInsert = (...a) => wrap(orig(...a));
}

async function incremental(idx, memDir, changed, deleted = []) {
  const changedFileContents = changed.map((rel) => ({
    absPath: path.join(memDir, rel),
    relPath: rel,
    content: fs.readFileSync(path.join(memDir, rel), 'utf8'),
  }));
  await idx._extractAndStoreGraph({ changedFileContents, deletedSources: deleted });
}

const strip = (rows, keys) => rows
  .map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])))
  .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
const E_KEYS = ['entity_id', 'entity_name', 'entity_type', 'description', 'sources', 'mention_count', 'last_seen', 'valid_until', 'superseded_by'];
const allRels = async (idx) => (await idx.relationshipsTable.query().limit(100000).toArray())
  .map((r) => ({ ...r, source_file: JSON.parse(r.source_file) }));

test('editing one file writes only the changed rows, and the stored graph stays correct', async () => {
  const memDir = makeMemoryDir(FILES);
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const entsBefore = await idx.getAllEntities();
  const relsBefore = await allRels(idx);
  assert.ok(entsBefore.length >= 8 && relsBefore.length >= 4, `fixture yields a graph (${entsBefore.length}E, ${relsBefore.length}R)`);

  const wroteE = [];
  const wroteR = [];
  spyMergeInsert(idx.entitiesTable, wroteE);
  spyMergeInsert(idx.relationshipsTable, wroteR);

  fs.writeFileSync(path.join(memDir, 'd.md'),
    '## Team D\n\nthe roster follows. Grace Lee works with Henry Ford on the launch. Ivan Petrov joins Grace Lee.\n', 'utf8');
  await incremental(idx, memDir, ['d.md']);

  assert.ok(wroteE.length > 0 && wroteE.length < entsBefore.length / 2,
    `entity writes ${wroteE.length} far below total ${entsBefore.length}`);
  assert.ok(wroteR.length < relsBefore.length,
    `relationship writes ${wroteR.length} below total ${relsBefore.length}`);
  assert.ok(wroteE.some((r) => r.sources.includes('d.md')), 'edited file entities were written');
  assert.ok(!wroteE.some((r) => r.entity_id === 'carol_white'), 'untouched entity not rewritten');

  // Rows untouched by d.md equal their pre-edit values.
  const entsAfter = await idx.getAllEntities();
  const beforeById = new Map(entsBefore.map((e) => [e.entity_id, e]));
  for (const e of entsAfter) {
    const b = beforeById.get(e.entity_id);
    if (b && !e.sources.includes('d.md')) {
      assert.deepEqual(strip([e], E_KEYS), strip([b], E_KEYS), `unchanged entity ${e.entity_id} identical`);
    }
  }
  assert.ok(entsAfter.some((e) => e.entity_id === 'ivan_petrov'), 'new entity stored');

  // Same ids/attributions as a fresh full build of the final files.
  const memDir2 = makeMemoryDir({ ...FILES, 'd.md': fs.readFileSync(path.join(memDir, 'd.md'), 'utf8') });
  const fresh = new MemoryIndex(memDir2);
  await fresh.sync();
  const sig = (rows) => strip(rows, ['entity_id', 'sources']);
  assert.deepEqual(sig(entsAfter), sig(await fresh.getAllEntities()), 'entity ids + sources match a full build');
  const rsig = (rows) => strip(rows, ['source_entity', 'target_entity', 'source_file']);
  assert.deepEqual(rsig(await allRels(idx)), rsig(await allRels(fresh)), 'relationship pairs + source_file match a full build');
  fresh.close();
  idx.close();
});

test('shrunken attribution is written; deleted file drops sole-source entities and shared sources', async () => {
  const memDir = makeMemoryDir(FILES);
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const before = await idx.getAllEntities();
  const alice = before.find((e) => e.entity_id === 'alice_johnson');
  assert.deepEqual([...alice.sources].sort(), ['a.md', 'b.md'], 'alice is attributed to a.md and b.md');

  // b.md stops mentioning Alice.
  fs.writeFileSync(path.join(memDir, 'b.md'),
    '## Team B\n\nthe roster follows. Carol White works with Dan Brown.\n', 'utf8');
  await incremental(idx, memDir, ['b.md']);
  const mid = await idx.getAllEntities();
  const alice2 = mid.find((e) => e.entity_id === 'alice_johnson');
  assert.deepEqual(alice2.sources, ['a.md'], 'alice no longer lists b.md in the stored row');

  // c.md deleted: sole-source entities vanish.
  assert.ok(mid.some((e) => e.entity_id === 'erin_stone'), 'erin present before delete');
  fs.rmSync(path.join(memDir, 'c.md'));
  await incremental(idx, memDir, [], ['c.md']);
  const end = await idx.getAllEntities();
  assert.ok(!end.some((e) => e.entity_id === 'erin_stone'), 'sole-source entity deleted');
  assert.ok(!end.some((e) => e.sources.includes('c.md')), 'no row still lists c.md');
  assert.ok(end.every((e) => e.sources.length > 0), 'no orphan rows');
  const rels = await allRels(idx);
  assert.ok(rels.every((r) => !r.source_file.includes('c.md')), 'no edge still lists c.md');
  idx.close();
});

test('superseded entity and edge stay superseded after an unrelated incremental rebuild', async () => {
  const memDir = makeMemoryDir(FILES);
  const idx = new MemoryIndex(memDir);
  await idx.sync();
  const at = new Date().toISOString();
  await idx.supersedeEntity('carol_white', { byEntityId: 'dan_brown', at });
  await idx.supersedeRelationship('alice_johnson', 'bob_smith', { byEdgeKey: 'manual', at });

  fs.writeFileSync(path.join(memDir, 'd.md'),
    '## Team D\n\nthe roster follows. Grace Lee works with Henry Ford on the launch. Ivan Petrov joins.\n', 'utf8');
  await incremental(idx, memDir, ['d.md']);

  const carol = (await idx.getAllEntities()).find((e) => e.entity_id === 'carol_white');
  assert.equal(carol.valid_until, at, 'entity valid_until preserved');
  assert.equal(carol.superseded_by, 'dan_brown', 'entity superseded_by preserved');
  const row = await idx._readRelationshipRow('alice_johnson', 'bob_smith');
  assert.equal(row.valid_to, at, 'edge valid_to preserved');
  assert.equal(row.superseded_by, 'manual', 'edge superseded_by preserved');
  idx.close();
});
