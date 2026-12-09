import { test } from 'node:test';
import assert from 'node:assert';
import { emptyUsage, addUsage } from '../scripts/core/usage-accumulator.js';

test('emptyUsage returns zeroed shape', () => {
  assert.deepEqual(emptyUsage(), {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, totalUsd: 0, turns: 0,
  });
});

test('addUsage accumulates a Pi Usage object', () => {
  const acc = emptyUsage();
  const usage = { input: 100, output: 50, cacheRead: 10, cacheWrite: 5, totalTokens: 165,
    cost: { input: 0.0003, output: 0.00075, cacheRead: 0, cacheWrite: 0, total: 0.00105 } };
  const next = addUsage(acc, usage);
  assert.equal(next.input, 100);
  assert.equal(next.output, 50);
  assert.equal(next.totalTokens, 165);
  assert.ok(Math.abs(next.totalUsd - 0.00105) < 1e-9);
  assert.equal(next.turns, 1);
  // does not mutate the input
  assert.equal(acc.turns, 0);
});

test('addUsage tolerates null/partial usage (returns acc unchanged except turns)', () => {
  const acc = emptyUsage();
  assert.deepEqual(addUsage(acc, null), acc);
  const partial = addUsage(acc, { input: 5 });
  assert.equal(partial.input, 5);
  assert.equal(partial.totalUsd, 0);
});
