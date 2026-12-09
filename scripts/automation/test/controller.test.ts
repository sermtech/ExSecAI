/**
 * Tests for the run controller.
 *
 * Every test that could hang carries an explicit `timeout`, because `node:test`
 * has no default one: without it a regression that re-hangs a waiter would stall
 * the suite forever instead of failing it. That is the whole point -- a hung
 * promise here is how a stop wedges a run for hours.
 *
 * Two properties are MEASURED rather than asserted:
 *   - no timer is created (process.getActiveResourcesInfo);
 *   - a paused node nobody awaits produces no unhandled rejection when the run
 *     aborts.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createController,
  DEFAULT_ABORT_REASON,
  RunControlError,
  type RunControlReason,
  type RunController,
} from '../src/run/controller.ts';

const HANG_GUARD_MS = 2000;

/** Drain N macrotasks. `setImmediate` is an Immediate, never a Timeout. */
async function ticks(n = 5): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise<void>((r) => setImmediate(r));
}

interface Tracked {
  settled: boolean;
  error: unknown;
}

/**
 * Watch a promise without awaiting it, and consume its rejection so a deliberately
 * pending promise cannot itself trip the unhandled-rejection detector.
 */
function track(p: Promise<void>): Tracked {
  const state: Tracked = { settled: false, error: undefined };
  p.then(
    () => {
      state.settled = true;
    },
    (err: unknown) => {
      state.settled = true;
      state.error = err;
    },
  );
  return state;
}

function activeTimers(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
}

async function expectControlError(
  p: Promise<void>,
  reason: RunControlReason,
): Promise<RunControlError> {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof RunControlError, `expected RunControlError, got ${String(err)}`);
    assert.equal(err.reason, reason);
    return err;
  }
  throw new assert.AssertionError({ message: `settle resolved; expected a ${reason} rejection` });
}

// ---------------------------------------------------------------------------
// settle: the happy path
// ---------------------------------------------------------------------------

test('settle resolves immediately for a node that is not paused', { timeout: HANG_GUARD_MS }, async () => {
  const c: RunController = createController();
  await c.settle('a');
  assert.equal(c.isPaused('a'), false);
  assert.equal(c.isSkipped('a'), false);
});

test('a paused node holds settle open', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  const held = track(c.settle('a'));

  await ticks(10);

  assert.equal(held.settled, false, 'settle resolved on its own; only explicit intent may release a gate');
  assert.equal(c.isPaused('a'), true);
});

test('resume releases the waiter', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  const held = track(c.settle('a'));
  await ticks();
  assert.equal(held.settled, false);

  c.resume('a');
  await c.settle('a');

  assert.equal(held.settled, true);
  assert.equal(held.error, undefined);
  assert.equal(c.isPaused('a'), false);
});

test('isPaused and settle read the same store', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  assert.equal(c.isPaused('a'), false);
  c.pause('a');
  assert.equal(c.isPaused('a'), true);

  const held = track(c.settle('a'));
  await ticks();
  assert.equal(held.settled, false, 'isPaused said true, so settle must block');

  c.resume('a');
  assert.equal(c.isPaused('a'), false);
  await ticks();
  assert.equal(held.settled, true, 'isPaused said false, so settle must not block');
});

test('every waiter on one node shares one gate', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  const first = c.settle('a');
  const second = c.settle('a');
  assert.equal(first, second, 'a second settle allocated a second promise');

  const held = [track(first), track(second)];
  c.resume('a');
  await ticks();
  assert.deepEqual(held.map((h) => h.settled), [true, true]);
});

test('pausing one node does not hold another', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  await c.settle('b');
  assert.equal(c.isPaused('b'), false);
});

// ---------------------------------------------------------------------------
// abort
// ---------------------------------------------------------------------------

test('abort releases a waiting settle rather than hanging', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  const waiting = c.settle('a');

  c.abort('stop pressed');

  const err = await expectControlError(waiting, 'aborted');
  assert.equal(err, c.signal.reason, 'the waiter must reject with the signal reason itself');
  assert.equal(err.message, 'stop pressed');
  assert.equal(c.signal.aborted, true);
});

test('settle rejects for a run that is already aborted', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.abort();
  const err = await expectControlError(c.settle('a'), 'aborted');
  assert.equal(err.message, DEFAULT_ABORT_REASON);
});

test('abort defaults its reason to the host word for a stop command', () => {
  const c = createController();
  c.abort();
  const reason = c.signal.reason as RunControlError;
  assert.ok(reason instanceof RunControlError);
  assert.equal(reason.message, DEFAULT_ABORT_REASON);
  assert.equal(reason.nodeId, null);
});

test('abort is idempotent and the first reason wins', () => {
  const c = createController();
  c.abort('first');
  c.abort('second');
  assert.equal((c.signal.reason as RunControlError).message, 'first');
});

test('every control command is refused once the run is aborted', () => {
  const c = createController();
  c.pause('held');
  c.abort('halted by steering');

  for (const [name, call] of [
    ['pause', () => c.pause('a')],
    ['resume', () => c.resume('held')],
    ['skip', () => c.skip('a')],
  ] as const) {
    assert.throws(
      call,
      (err: unknown) =>
        err instanceof RunControlError &&
        err.reason === 'aborted' &&
        err.message.includes('halted by steering'),
      `${name} did not refuse after abort; a late command re-armed a stopped run`,
    );
  }
});

test('abort clears pause intent', () => {
  const c = createController();
  c.pause('a');
  assert.equal(c.isPaused('a'), true);
  c.abort();
  assert.equal(c.isPaused('a'), false);
});

// ---------------------------------------------------------------------------
// skip
// ---------------------------------------------------------------------------

test('a skipped node never proceeds', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.skip('a');
  assert.equal(c.isSkipped('a'), true);
  const err = await expectControlError(c.settle('a'), 'skipped');
  assert.equal(err.nodeId, 'a');
});

test('skipping a PAUSED node releases its waiter', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  const waiting = c.settle('a');
  await ticks();

  c.skip('a');

  await expectControlError(waiting, 'skipped');
  assert.equal(c.isPaused('a'), false, 'paused -> skipped must leave the node no longer paused');
  assert.equal(c.isSkipped('a'), true);
});

// ---------------------------------------------------------------------------
// interrupt
//
// This section existed nowhere before 2026-09-09: `interrupt` had ZERO tests in
// this subtree, and the first one written found a hang. It is the ONE control a
// dashboard operator has for "stop this branch but not the run", so a hole here
// is a hole in the product, not in the suite.
// ---------------------------------------------------------------------------

test('interrupting a PAUSED node releases its waiter', { timeout: HANG_GUARD_MS }, async () => {
  // THE DEFECT THIS SECTION WAS OPENED BY. `skip` releases a paused waiter and
  // says why -- "a skip wedges the run forever" -- and the identical reasoning
  // was never applied to `interrupt`. Measured before the fix: after `pause(a)`
  // then `interrupt(a)` the settle promise stayed pending with `isPaused: true`
  // and only a run-wide `abort()` ever released it, carrying the ABORT's reason.
  //
  // Reachable in two clicks: pause a queued branch in the dashboard, then stop
  // that branch. `paused -> failed` is a legal host transition
  // (`workflow-fsm.js:19`) and `workflow-commands.js` stop_branch does exactly
  // that to a paused branch, so the host has always been able to express this.
  const c = createController();
  c.pause('a');
  const waiting = c.settle('a');
  await ticks();

  c.interrupt('a');

  const err = await expectControlError(waiting, 'interrupted');
  assert.equal(err.nodeId, 'a');
  assert.equal(c.isPaused('a'), false, 'paused -> interrupted must leave the node no longer paused');
});

test('an interrupt fires ONLY the named node', () => {
  const c = createController();
  c.interrupt('a');
  assert.equal(c.signalFor('a').aborted, true);
  assert.equal(c.signalFor('b').aborted, false, 'a sibling branch keeps working');
  assert.equal(c.signal.aborted, false, 'and the RUN is not stopped');
});

test('interrupt is idempotent and keeps the first reason', () => {
  const c = createController();
  c.interrupt('a', 'first');
  c.interrupt('a', 'second');
  const reason = c.signalFor('a').reason as RunControlError;
  assert.equal(reason.message, 'first');
});

test('skip is terminal: skipping twice throws', () => {
  const c = createController();
  c.skip('a');
  assert.throws(() => c.skip('a'), /already skipped/);
});

test('a skipped node cannot be paused or resumed', () => {
  const c = createController();
  c.skip('a');
  assert.throws(() => c.pause('a'), /skipped/);
  assert.throws(() => c.resume('a'), /skipped/);
});

test('skipping one node does not skip another', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.skip('a');
  await c.settle('b');
  assert.equal(c.isSkipped('b'), false);
});

// ---------------------------------------------------------------------------
// invalid transitions, read off BRANCH_TRANSITIONS
// ---------------------------------------------------------------------------

test('pausing an already-paused node throws', () => {
  const c = createController();
  c.pause('a');
  assert.throws(() => c.pause('a'), /already paused/);
});

test('resuming a node that was never paused is a no-op', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.resume('a');
  await c.settle('a');
  assert.equal(c.isPaused('a'), false);
});

test('pause, resume, pause again is allowed', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  c.pause('a');
  c.resume('a');
  c.pause('a');
  const held = track(c.settle('a'));
  await ticks();
  assert.equal(held.settled, false);
  c.resume('a');
  await ticks();
  assert.equal(held.settled, true);
});

// ---------------------------------------------------------------------------
// the no-leak claims, measured
// ---------------------------------------------------------------------------

test('holding nodes paused creates no timer', { timeout: HANG_GUARD_MS }, async () => {
  const c = createController();
  const before = activeTimers();

  const held: Tracked[] = [];
  for (let i = 0; i < 10; i += 1) {
    const id = `n${i}`;
    c.pause(id);
    held.push(track(c.settle(id)));
  }

  assert.equal(
    activeTimers(),
    before,
    'the controller created a Timeout; a paused gate must be a promise, not a poll',
  );

  c.abort();
  await ticks();
  assert.equal(held.every((h) => h.settled), true);
  assert.equal(activeTimers(), before, 'a timer outlived the aborted run');
});

test(
  'pausing a node nobody awaits leaks no rejected promise when the run aborts',
  { timeout: HANG_GUARD_MS },
  async () => {
    const seen: unknown[] = [];
    const onUnhandled = (err: unknown) => {
      seen.push(err);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const c = createController();
      c.pause('a');
      c.pause('b');
      c.pause('c');
      // Deliberately no settle() call: nothing is waiting on these nodes.
      c.abort('stop');

      await ticks(10);

      assert.deepEqual(
        seen,
        [],
        'abort rejected a promise nobody was holding -- pause must allocate its gate lazily, in settle()',
      );
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  },
);

test(
  'a paused node that is aborted while waiting settles promptly',
  { timeout: HANG_GUARD_MS },
  async () => {
    const c = createController();
    c.pause('slow');
    const waiting = c.settle('slow');

    // The abort happens on a later turn, the way a stop command really arrives:
    // the waiter is genuinely suspended when it fires.
    setImmediate(() => c.abort('stop while waiting'));

    const err = await expectControlError(waiting, 'aborted');
    assert.equal(err.message, 'stop while waiting');
  },
);
