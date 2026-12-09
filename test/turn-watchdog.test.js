/**
 * The chat-turn watchdog (lib/turn-watchdog.js), extracted from channel-router.js.
 *
 * Two clocks. With no tool running it is an INACTIVITY clock: any agent event
 * proves the turn is alive. With a tool running it is a TOOL clock measured from
 * when the tool phase STARTED -- on 2026-10-02 a hung `grep -r` ran 18+ minutes
 * because the old code re-armed the 15-minute timer on every event, including
 * `tool_execution_update` progress ticks and the `queue_update` a second user
 * message produced, so the abort kept moving away and never fired.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert';
import { createTurnWatchdog } from '../scripts/dashboard/server/lib/turn-watchdog.js';

const MIN = 60_000;

function setup() {
  mock.timers.enable({ apis: ['setTimeout'] });
  const fired = [];
  const dog = createTurnWatchdog({ inactivityMs: 5 * MIN, toolTimeoutMs: 15 * MIN, onTimeout: (reason) => fired.push(reason) });
  dog.start();
  return { dog, fired, tick: (ms) => mock.timers.tick(ms) };
}

test('no events at all for the inactivity window aborts as inactivity', (t) => {
  t.after(() => mock.timers.reset());
  const { fired, tick } = setup();
  tick(5 * MIN);
  assert.deepEqual(fired, ['inactivity']);
});

test('agent events keep an idle turn alive', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  tick(4 * MIN); dog.onEvent({ type: 'message_update' });
  tick(4 * MIN); dog.onEvent({ type: 'message_update' });
  tick(4 * MIN);
  assert.deepEqual(fired, []);
});

test('a running tool is not killed by the inactivity clock', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  dog.onEvent({ type: 'tool_execution_start' });
  tick(10 * MIN);
  assert.deepEqual(fired, []);
});

test('the tool clock runs from tool start: progress ticks and queue updates do NOT reset it', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  dog.onEvent({ type: 'tool_execution_start' });
  for (let i = 0; i < 14; i++) {
    tick(MIN);
    dog.onEvent({ type: i % 2 ? 'tool_execution_update' : 'queue_update' });
  }
  tick(MIN);
  assert.deepEqual(fired, ['tool_timeout'], 'fifteen minutes after the tool started, whatever happened in between');
});

test('a second parallel tool does not restart the clock of the first', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  dog.onEvent({ type: 'tool_execution_start' });
  tick(10 * MIN);
  dog.onEvent({ type: 'tool_execution_start' });
  dog.onEvent({ type: 'tool_execution_end' });
  tick(5 * MIN);
  assert.deepEqual(fired, ['tool_timeout'], 'one tool is still running 15 minutes after the tool phase began');
});

test('when every tool ends, it goes back to the inactivity clock', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  dog.onEvent({ type: 'tool_execution_start' });
  tick(14 * MIN);
  dog.onEvent({ type: 'tool_execution_end' });
  tick(4 * MIN);
  assert.deepEqual(fired, [], 'the tool clock is gone and the inactivity clock restarted at the end');
  tick(MIN);
  assert.deepEqual(fired, ['inactivity']);
});

test('a queue update is not agent activity', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  tick(4 * MIN);
  dog.onEvent({ type: 'queue_update' });
  tick(MIN);
  assert.deepEqual(fired, ['inactivity'], 'a user queuing a message says nothing about whether the agent is alive');
});

test('stop() cancels everything', (t) => {
  t.after(() => mock.timers.reset());
  const { dog, fired, tick } = setup();
  dog.onEvent({ type: 'tool_execution_start' });
  dog.stop();
  tick(60 * MIN);
  assert.deepEqual(fired, []);
});
