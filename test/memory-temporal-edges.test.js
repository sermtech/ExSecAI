import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEdgeExpired, filterActiveEdges, edgeRecencyBoost } from '../scripts/core/memory-temporal.js';

const now = new Date('2026-07-10T00:00:00Z');

// --- isEdgeExpired: window-based so it time-travels ('' = open-ended) ---

test('isEdgeExpired: open-ended edge (no valid_to) is active at now', () => {
  assert.equal(isEdgeExpired({ valid_from: '2026-01-01T00:00:00Z', valid_to: '' }, now), false);
});

test('isEdgeExpired: valid_to in the past -> expired', () => {
  assert.equal(isEdgeExpired({ valid_from: '2026-01-01T00:00:00Z', valid_to: '2026-06-01T00:00:00Z' }, now), true);
});

test('isEdgeExpired: valid_to in the future -> active', () => {
  assert.equal(isEdgeExpired({ valid_from: '2026-01-01T00:00:00Z', valid_to: '2026-12-01T00:00:00Z' }, now), false);
});

test('isEdgeExpired: valid_from after asOf -> not yet begun', () => {
  assert.equal(isEdgeExpired({ valid_from: '2026-08-01T00:00:00Z', valid_to: '' }, now), true);
});

test('isEdgeExpired: time-travel -- superseded edge is active at a past asOf inside its window', () => {
  const alice = { valid_from: '2026-01-01T00:00:00Z', valid_to: '2026-06-01T00:00:00Z', superseded_by: 'x||bob' };
  assert.equal(isEdgeExpired(alice, new Date('2026-03-01T00:00:00Z')), false, 'active in March');
  assert.equal(isEdgeExpired(alice, now), true, 'expired by July');
});

test('isEdgeExpired: empty sentinels -> always active', () => {
  assert.equal(isEdgeExpired({ valid_from: '', valid_to: '' }, now), false);
});

// --- filterActiveEdges ---

test('filterActiveEdges: drops expired unless includeSuperseded', () => {
  const edges = [
    { id: 'a', valid_from: '2026-01-01T00:00:00Z', valid_to: '' },
    { id: 'b', valid_from: '2026-01-01T00:00:00Z', valid_to: '2026-06-01T00:00:00Z' },
  ];
  assert.deepEqual(filterActiveEdges(edges, { asOf: now }).map((e) => e.id), ['a']);
  assert.deepEqual(filterActiveEdges(edges, { asOf: now, includeSuperseded: true }).map((e) => e.id), ['a', 'b']);
});

test('filterActiveEdges: default asOf = now', () => {
  const edges = [{ id: 'a', valid_from: '2020-01-01T00:00:00Z', valid_to: '' }];
  assert.deepEqual(filterActiveEdges(edges).map((e) => e.id), ['a']);
});

// --- edgeRecencyBoost (boosts on valid_from, same curve as recencyBoost) ---

test('edgeRecencyBoost: unknown valid_from = 1.0; fresh ~1.0; older is lower', () => {
  assert.equal(edgeRecencyBoost({ valid_from: '' }, 90, now), 1.0);
  const fresh = edgeRecencyBoost({ valid_from: '2026-07-09T00:00:00Z' }, 90, now);
  const old = edgeRecencyBoost({ valid_from: '2025-01-01T00:00:00Z' }, 90, now);
  assert.ok(fresh > 0.98 && fresh <= 1.0, `fresh=${fresh}`);
  assert.ok(old < fresh, `old=${old} < fresh=${fresh}`);
});
