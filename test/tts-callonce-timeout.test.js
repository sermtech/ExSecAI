import test from 'node:test';
import assert from 'node:assert/strict';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';

function fakeEntry() {
  let killed = false;
  return {
    // child_process.ChildProcess surface: send() for IPC, kill() to terminate.
    worker: { send() {}, kill() { killed = true; } },
    pending: new Map(),
    pendingCount: 0,
    started: false,
    wasKilled: () => killed,
  };
}

test('_callOnce rejects and kills the worker when no reply arrives', async () => {
  const svc = new TTSService();
  const entry = fakeEntry();
  await assert.rejects(
    () => svc._callOnce(entry, { type: 'synthesize', text: 'hi' }, 50),
    /unresponsive after 50ms/,
  );
  assert.equal(entry.wasKilled(), true);
  assert.equal(entry.pending.size, 0);
  assert.equal(entry.pendingCount, 0);
});

test('_callOnce resolves normally and does not kill', async () => {
  const svc = new TTSService();
  const entry = fakeEntry();
  const p = svc._callOnce(entry, { type: 'start' }, 1000);
  const [, call] = [...entry.pending.entries()][0];
  call.resolve({ type: 'started', voices: ['af_heart'] });
  const reply = await p;
  assert.equal(reply.type, 'started');
  assert.equal(entry.wasKilled(), false);
  assert.equal(entry.pendingCount, 0);
});
