import { test } from 'node:test';
import assert from 'node:assert';
import { parseDelayMs, computeBackoffMs } from '../scripts/core/retry-policy.js';

test('parseDelayMs: minutes+seconds combos and default', () => {
  assert.equal(parseDelayMs('2m30s'), 150000);
  assert.equal(parseDelayMs('30s'), 30000);
  assert.equal(parseDelayMs('2m'), 120000);
  assert.equal(parseDelayMs(null), 30000);
});

test('parseDelayMs: throws on non-empty unrecognized format (fail-fast)', () => {
  assert.throws(
    () => parseDelayMs('garbage'),
    /unrecognized delay format "garbage"/
  );
});

test('computeBackoffMs: strategies with rand pinned to midpoint (zero jitter)', () => {
  const mid = () => 0.5; // jitter = delay * 0.2 * (2*0.5 - 1) = 0
  assert.equal(computeBackoffMs('fixed', 1000, 3, mid), 1000);
  assert.equal(computeBackoffMs('linear', 1000, 3, mid), 3000);
  assert.equal(computeBackoffMs('exponential', 1000, 3, mid), 4000); // base * 2^(3-1)
});

test('computeBackoffMs: jitter bounds +/-20%', () => {
  const lo = computeBackoffMs('fixed', 1000, 1, () => 0);
  const hi = computeBackoffMs('fixed', 1000, 1, () => 1);
  assert.equal(lo, 800);
  assert.equal(hi, 1200);
});
