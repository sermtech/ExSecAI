/**
 * `session.dispose()` only disconnects listeners -- it never emits
 * `session_shutdown`. Any extension that started a timer on `session_start`
 * therefore kept it running, and its ref'd handle pinned the Node event loop
 * open: measured 2026-08-31, a supervisor child finished its task in 30s and
 * was still alive 151s later, held by two setIntervals from the global
 * manager-inbox extension, with `beforeExit` never firing.
 *
 * That is not cosmetic -- the dashboard scheduler holds `job.isRunning` until
 * the child exits and `canFireScheduled` refuses to fire while it is set, so a
 * lingering child silently swallows later scheduled runs.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { disposeAgentSession } from '../scripts/core/pi-sdk-adapter.js';

function stubSession({ throwOnEmit = false } = {}) {
  const calls = [];
  return {
    calls,
    extensionRunner: {
      emit: async (event) => {
        calls.push(`emit:${event.type}`);
        if (throwOnEmit) throw new Error('extension blew up on shutdown');
      },
    },
    dispose() { calls.push('dispose'); },
  };
}

test('extensions are told to shut down BEFORE the session is torn down', async () => {
  const s = stubSession();
  await disposeAgentSession(s);
  assert.deepEqual(s.calls, ['emit:session_shutdown', 'dispose'],
    'order matters: an extension cannot clear its timers after teardown');
});

test('an extension that throws on shutdown does not block disposal', async () => {
  const s = stubSession({ throwOnEmit: true });
  await disposeAgentSession(s);
  assert.deepEqual(s.calls, ['emit:session_shutdown', 'dispose'],
    'dispose must still run, or one bad extension leaks the whole process');
});

test('a session with no extension runner still disposes', async () => {
  const calls = [];
  await disposeAgentSession({ dispose: () => calls.push('dispose') });
  assert.deepEqual(calls, ['dispose']);
});

test('null/undefined session is a no-op, not a crash', async () => {
  await disposeAgentSession(null);
  await disposeAgentSession(undefined);
});
