/**
 * The graph loaders must not cap rows: the live store holds ~15.8k entities and
 * more than 50k relationships, so a 10k/50k cap loaded a truncated in-memory
 * graph after every host start or reader refresh.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryIndex } from '../scripts/core/memory-index.js';

const CAP = 1_000_000;
function fakeTable(limits, rows) {
  return {
    query: () => ({ limit: (n) => { limits.push(n); return { toArray: async () => rows }; } }),
  };
}
function bare() {
  const idx = Object.create(MemoryIndex.prototype);
  idx.memoryGraph = { buildFromData: () => {} };
  return idx;
}

test('_reloadReaderGraph reads every entity and relationship row', async () => {
  const limits = [];
  const idx = bare();
  idx.entitiesTable = fakeTable(limits, []);
  idx.relationshipsTable = fakeTable(limits, []);
  await idx._reloadReaderGraph();
  assert.equal(limits.length, 2);
  for (const n of limits) assert.ok(n >= CAP, `limit ${n} is below ${CAP}`);
});

test('_openGraphTables reads every entity and relationship row', async () => {
  const limits = [];
  const idx = bare();
  const ent = fakeTable(limits, []);
  const rel = fakeTable(limits, []);
  idx.db = { openTable: async (name) => (name === 'entities' ? ent : rel) };
  idx._migrateEntityTable = async () => {};
  idx._migrateRelationshipTable = async () => {};
  await idx._openGraphTables();
  assert.equal(limits.length, 2);
  for (const n of limits) assert.ok(n >= CAP, `limit ${n} is below ${CAP}`);
});
