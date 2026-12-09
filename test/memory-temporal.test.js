import { test } from 'node:test';
import assert from 'node:assert';
import { recencyBoost, isSuperseded, filterActive } from '../scripts/core/memory-temporal.js';

test('recencyBoost: fresh = ~1.0, one half-life = ~0.75, ancient -> 0.5 floor', () => {
  const now = new Date('2026-07-02T00:00:00Z');
  const fresh = recencyBoost('2026-07-02T00:00:00Z', 90, now);
  assert.ok(fresh > 0.99);
  const half = recencyBoost('2026-04-03T00:00:00Z', 90, now); // ~90 days
  assert.ok(half > 0.65 && half < 0.72, `got ${half}`); // 0.5 + 0.5*e^-1 = 0.684
  const ancient = recencyBoost('2016-01-01T00:00:00Z', 90, now);
  // 10y / 90d half-life: exp(-40.6) underflows below the ULP of 0.5, so the
  // sum lands exactly on the 0.5 floor. Documented floor is 0.5 (design says
  // "loses at most half"), so >= is the honest assertion.
  assert.ok(ancient >= 0.5 && ancient < 0.51, `got ${ancient}`);
});

test('recencyBoost: missing/blank last_seen returns 1.0 (no penalty for unknown)', () => {
  assert.equal(recencyBoost('', 90, new Date()), 1.0);
  assert.equal(recencyBoost(null, 90, new Date()), 1.0);
});

test('isSuperseded and filterActive', () => {
  const a = { entity_id: 'a', superseded_by: '', valid_until: '' };
  const b = { entity_id: 'b', superseded_by: 'a', valid_until: '2026-01-01T00:00:00Z' };
  const c = { entity_id: 'c', superseded_by: '', valid_until: '2026-01-01T00:00:00Z' };
  assert.equal(isSuperseded(a), false);
  assert.equal(isSuperseded(b), true);
  assert.equal(isSuperseded(c), true); // expired validity counts as superseded
  assert.deepEqual(filterActive([a, b, c]).map((e) => e.entity_id), ['a']);
  assert.equal(filterActive([a, b, c], { includeSuperseded: true }).length, 3);
});
