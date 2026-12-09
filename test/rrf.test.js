import { test } from 'node:test';
import assert from 'node:assert';
import { rrfFuse } from '../scripts/core/rrf.js';

test('rrfFuse: item ranked in both lists beats single-list items', () => {
  const vec = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const fts = [{ id: 'c' }, { id: 'd' }];
  const fused = rrfFuse([vec, fts], r => r.id, 10);
  assert.equal(fused[0].record.id, 'c');
  assert.ok(fused[0].score > fused[1].score);
});

test('rrfFuse: respects maxResults and keeps first-seen record', () => {
  const fused = rrfFuse([[{ id: 'a', v: 1 }], [{ id: 'a', v: 2 }, { id: 'b' }]], r => r.id, 1);
  assert.equal(fused.length, 1);
  assert.equal(fused[0].record.v, 1);
});

test('rrfFuse: empty lists return empty', () => {
  assert.deepEqual(rrfFuse([[], []], r => r.id, 5), []);
});
