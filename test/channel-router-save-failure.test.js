/**
 * A FAILED SAVE MUST NOT LEAVE THE CHAT "RUNNING" FOREVER.
 *
 * On 2026-10-25 a General chat turn finished, but persisting the reply threw
 * (EPERM on the chat file's rename). The throw escaped the turn_end/agent_end
 * branch BEFORE `_broadcastEvent`, so no client got `agent_end`, the fleet row
 * stayed `running` (lane activity is fed from the broadcast), and the
 * un-cleared stream text was appended a SECOND time at agent_end.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelRouter } from '../scripts/dashboard/server/lib/channel-router.js';

function makeRouter({ appendHistory }) {
  let handler = null;
  let buf = '';
  const activity = [];
  const router = new ChannelRouter(process.cwd(), {
    piEvents: (fn) => { handler = fn; return () => { handler = null; }; },
    laneActivity: (e) => activity.push(e.type),
    appendHistory,
    streamText: { get: () => buf, set: (t) => { buf = t; }, clear: () => { buf = ''; } },
  });
  const seen = [];
  router.registerChannel('websocket', (e) => seen.push(e));
  router.activeChannel = 'websocket';
  const emit = (e) => handler(e);
  return { router, seen, activity, emit };
}

function runAnswer(emit, text) {
  emit({ type: 'agent_start' });
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
  emit({ type: 'turn_end' });
  emit({ type: 'agent_end' });
}

test('the turn still ends when saving the reply throws', () => {
  const appended = [];
  const { seen, activity, emit } = makeRouter({
    appendHistory: (msg) => { appended.push(msg); throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); },
  });

  runAnswer(emit, 'the answer');

  const types = seen.map((e) => e.type);
  assert.ok(types.includes('turn_end'), 'clients are told the turn ended');
  assert.ok(types.includes('agent_end'), 'clients are told the run ended');
  assert.ok(activity.includes('agent_end'), 'the activity row leaves running');
  assert.equal(appended.length, 1, 'the reply is appended once, not replayed at agent_end');
});

test('the save failure is reported, not swallowed', () => {
  const { seen, emit } = makeRouter({
    appendHistory: () => { throw new Error('EPERM: operation not permitted, rename'); },
  });

  runAnswer(emit, 'the answer');

  const errors = seen.filter((e) => e.type === 'api_error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /could not be saved.*EPERM/);
});

test('a normal save is unchanged: one append, no error', () => {
  const appended = [];
  const { seen, emit } = makeRouter({ appendHistory: (msg) => appended.push(msg) });

  runAnswer(emit, 'the answer');

  assert.equal(appended.length, 1);
  assert.equal(appended[0].content, 'the answer');
  assert.deepEqual(seen.filter((e) => e.type === 'api_error'), []);
  assert.ok(seen.some((e) => e.type === 'agent_end'));
});
