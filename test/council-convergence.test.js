import { test } from 'node:test';
import assert from 'node:assert';
import { jaccard, hasConverged } from '../scripts/dashboard/server/lib/council/council-convergence.js';

test('jaccard: identical word sets = 1', () => {
  assert.equal(jaccard('the cat sat', 'the cat sat'), 1);
  assert.equal(jaccard('The Cat SAT', 'sat the cat'), 1, 'case + order insensitive');
});

test('jaccard: disjoint word sets = 0', () => {
  assert.equal(jaccard('alpha beta', 'gamma delta'), 0);
});

test('jaccard: empty vs empty = 1, empty vs non-empty = 0', () => {
  assert.equal(jaccard('', ''), 1);
  assert.equal(jaccard('something', ''), 0);
  assert.equal(jaccard('', 'something'), 0);
});

test('jaccard: partial overlap is between 0 and 1', () => {
  // {a,b,c} vs {b,c,d} -> intersection 2 / union 4 = 0.5
  assert.equal(jaccard('a b c', 'b c d'), 0.5);
});

test('hasConverged: true when every speaker repeats above threshold', () => {
  const prev = { s1: 'the market will fade into month end', s2: 'size down and respect the gap risk' };
  const round = [
    { speaker: 's1', content: 'the market will fade into month end' },
    { speaker: 's2', content: 'size down and respect the gap risk' },
  ];
  assert.equal(hasConverged(prev, round, 0.7), true);
});

test('hasConverged: false when speakers diverge', () => {
  const prev = { s1: 'alpha beta gamma', s2: 'one two three' };
  const round = [
    { speaker: 's1', content: 'totally different words here now' },
    { speaker: 's2', content: 'nothing alike at all today' },
  ];
  assert.equal(hasConverged(prev, round, 0.7), false);
});

test('hasConverged: false when too few speakers have a prior to compare', () => {
  // 3 speakers this round, only 1 has a prior -> not enough comparisons
  const prev = { s1: 'same words repeated again' };
  const round = [
    { speaker: 's1', content: 'same words repeated again' },
    { speaker: 's2', content: 'brand new contribution one' },
    { speaker: 's3', content: 'brand new contribution two' },
  ];
  assert.equal(hasConverged(prev, round, 0.7), false);
});

test('hasConverged: false on the first round (no priors at all)', () => {
  const round = [
    { speaker: 's1', content: 'opening statement' },
    { speaker: 's2', content: 'second opening' },
  ];
  assert.equal(hasConverged({}, round, 0.7), false);
});
