/**
 * The stall-aware deadline (core/live-deadline.js). The timer lives on the
 * dashboard's event loop, so a freeze must not be charged to the work it guards:
 * after a freeze the expired timer runs BEFORE the IPC read that holds the answer.
 * But a hung worker must still fail, so each extension is capped at one budget.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeadlineError, withDeadline } from '../scripts/dashboard/server/lib/agent-bootstrap.js';

const freeze = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const core = () => import('../scripts/core/live-deadline.js');

test('speech and core share the ONE armLiveDeadline', async () => {
  const { armLiveDeadline } = await core();
  const tts = await import('../scripts/dashboard/server/lib/tts/policies/live-deadline.js');
  assert.equal(tts.armLiveDeadline, armLiveDeadline);
});

test('after one long freeze a hung worker fails within one budget of waking', async () => {
  const { armLiveDeadline } = await core();
  const budget = 200;
  let firedAt = 0;
  const fired = new Promise((resolve) => armLiveDeadline(budget, () => { firedAt = Date.now(); resolve(); }));
  freeze(1200);
  const woke = Date.now();
  await fired;
  const after = firedAt - woke;
  assert.ok(after >= 100, `the worker got a fresh window after the freeze, got ${after}ms`);
  assert.ok(after < 2 * budget, `extension is capped at one budget, took ${after}ms`);
});

test('under repeating freezes a hung worker still fails', async () => {
  const { armLiveDeadline } = await core();
  const budget = 300;
  let done = false;
  const t0 = Date.now();
  const fired = new Promise((resolve) => armLiveDeadline(budget, () => { done = true; resolve(); }));
  const tick = () => { if (done) return; freeze(120); setTimeout(tick, 255); };
  setTimeout(tick, 255);
  await fired;
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0}ms`);
});

test('withDeadline: an answer that lands right after a freeze wins', async () => {
  let release;
  const work = new Promise((resolve) => { release = resolve; });
  const guarded = withDeadline(work, 100, 'too slow');
  freeze(400);
  setImmediate(() => release('answered'));
  assert.equal(await guarded, 'answered');
});

test('withDeadline: work that never answers still rejects by name', async () => {
  await assert.rejects(withDeadline(new Promise(() => {}), 100, 'too slow'),
    (e) => e instanceof DeadlineError && e.message === 'too slow' && e.deadlineMs === 100);
});
