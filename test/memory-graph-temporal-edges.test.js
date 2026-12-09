import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryGraph } from '../scripts/core/memory-graph.js';
import { isEdgeExpired } from '../scripts/core/memory-temporal.js';

const ent = (id) => ({ entity_id: id, entity_name: id, entity_type: 'topic', description: id, mention_count: 1 });

// Increment 4 -- buildFromData carries temporal attrs onto edges; a second
// source for the same edge must NOT clear a set valid_to/superseded_by.
test('buildFromData: edges carry valid_from/valid_to/superseded_by; merge keeps a set valid_to', () => {
  const g = new MemoryGraph();
  g.buildFromData(
    [ent('x'), ent('alice')],
    [
      { source_entity: 'x', target_entity: 'alice', keywords: 'reports_to', description: 'd', weight: 1, edge_type: 'works_at', valid_from: '2026-01-01T00:00:00Z', valid_to: '2026-06-01T00:00:00Z', superseded_by: 'x||bob' },
      { source_entity: 'x', target_entity: 'alice', keywords: 'reports_to', description: 'again', weight: 1, edge_type: 'works_at' },
    ],
  );
  const key = 'alice||x'; // sorted (alice < x)
  const attr = g.graph.getEdgeAttributes(key);
  assert.equal(attr.valid_from, '2026-01-01T00:00:00Z');
  assert.equal(attr.valid_to, '2026-06-01T00:00:00Z', 'merge must not clear valid_to');
  assert.equal(attr.superseded_by, 'x||bob', 'merge must not clear superseded_by');
});

test('buildFromData: an edge with no temporal fields defaults to empty sentinels', () => {
  const g = new MemoryGraph();
  g.buildFromData([ent('a'), ent('b')], [
    { source_entity: 'a', target_entity: 'b', keywords: 'k', description: 'd', weight: 1 },
  ]);
  const attr = g.graph.getEdgeAttributes('a||b');
  assert.equal(attr.valid_from, '');
  assert.equal(attr.valid_to, '');
  assert.equal(attr.superseded_by, '');
});

// Increment 5 -- getEdgesForEntity emits the 3 attrs (else the local filter is a no-op).
test('getEdgesForEntity: emits the 3 temporal attrs', () => {
  const g = new MemoryGraph();
  g.buildFromData([ent('x'), ent('alice')], [
    { source_entity: 'x', target_entity: 'alice', keywords: 'k', description: 'd', weight: 1, valid_from: '2026-01-01T00:00:00Z', valid_to: '', superseded_by: '' },
  ]);
  const edges = g.getEdgesForEntity('x');
  assert.equal(edges.length, 1);
  assert.equal(edges[0].valid_from, '2026-01-01T00:00:00Z');
  assert.equal(edges[0].valid_to, '');
  assert.equal(edges[0].superseded_by, '');
});

// Increment 6 -- getNeighbors optional asOfPredicate prunes expired edges;
// default (no predicate) is byte-identical to today.
test('getNeighbors: default reaches Z; predicate prunes an expired edge; past asOf reaches it', () => {
  const g = new MemoryGraph();
  g.buildFromData([ent('x'), ent('y'), ent('z')], [
    { source_entity: 'x', target_entity: 'y', keywords: 'k', description: 'd', weight: 1, valid_from: '2026-01-01T00:00:00Z', valid_to: '', superseded_by: '' },
    { source_entity: 'y', target_entity: 'z', keywords: 'k', description: 'd', weight: 1, valid_from: '2026-01-01T00:00:00Z', valid_to: '2026-06-01T00:00:00Z', superseded_by: '' },
  ]);
  // Default (no predicate) -- existing behavior, reaches Z at hop 2.
  assert.deepEqual(g.getNeighbors('x', 2).map((n) => n.entity_id).sort(), ['y', 'z']);
  // asOf = now: the Y-Z edge is expired, so traversal stops at Y.
  const nowPred = (attr) => !isEdgeExpired(attr, new Date('2026-07-10T00:00:00Z'));
  assert.deepEqual(g.getNeighbors('x', 2, nowPred).map((n) => n.entity_id), ['y']);
  // asOf inside the Y-Z window: reaches Z again.
  const pastPred = (attr) => !isEdgeExpired(attr, new Date('2026-03-01T00:00:00Z'));
  assert.deepEqual(g.getNeighbors('x', 2, pastPred).map((n) => n.entity_id).sort(), ['y', 'z']);
});
