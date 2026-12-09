import { test } from 'node:test';
import assert from 'node:assert';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';

test('fake backend streams text_delta then turn_end to subscribers', async () => {
  const b = makeFakeBackend();
  const events = [];
  b.subscribe((e) => events.push(e));
  await b.prompt({ text: 'hello' });
  assert.deepEqual(events.map((e) => e.type), ['text_delta', 'turn_end']);
  assert.equal(events[0].delta, 'hello');
  assert.equal(events[1].text, 'hello');
});

test('getOrCreateSession is implied by prompt and sets started', async () => {
  const b = makeFakeBackend();
  assert.equal(b.started, false);
  await b.prompt({ text: 'x' });
  assert.equal(b.started, true);
});

test('subscribe returns an unsubscribe that stops delivery', async () => {
  const b = makeFakeBackend();
  const events = [];
  const off = b.subscribe((e) => events.push(e));
  off();
  await b.prompt({ text: 'hi' });
  assert.equal(events.length, 0);
});

test('history accumulates user + assistant turns', async () => {
  const b = makeFakeBackend();
  await b.prompt({ text: 'one' });
  await b.prompt({ text: 'two' });
  assert.deepEqual(b.getMessageHistory(), [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 'one' },
    { role: 'user', content: 'two' },
    { role: 'assistant', content: 'two' },
  ]);
});

test('abort during a turn stops further events', async () => {
  // A script that aborts itself after the first delta, then would emit more.
  const b = makeFakeBackend({
    script: (input) => [
      { type: 'text_delta', delta: 'part1' },
      { type: 'text_delta', delta: 'part2' },
      { type: 'turn_end', text: input.text },
    ],
  });
  const events = [];
  b.subscribe((e) => { events.push(e); if (e.delta === 'part1') b.abort(); });
  await b.prompt({ text: 'stop me' });
  assert.deepEqual(events.map((e) => e.delta), ['part1']);
  assert.equal(events.length, 1);
});

test('seedTranscript replaces history (resume support)', async () => {
  const b = makeFakeBackend();
  b.seedTranscript([
    { role: 'user', content: 'prior q' },
    { role: 'assistant', content: 'prior a' },
  ]);
  assert.deepEqual(b.getMessageHistory(), [
    { role: 'user', content: 'prior q' },
    { role: 'assistant', content: 'prior a' },
  ]);
});

test('capabilities default to a streaming, image-capable, transcript-resume backend', () => {
  const b = makeFakeBackend();
  assert.deepEqual(b.capabilities, { images: true, toolStreaming: true, nativeResume: false });
  const claude = makeFakeBackend({ name: 'claude-code', capabilities: { nativeResume: true } });
  assert.equal(claude.name, 'claude-code');
  assert.equal(claude.capabilities.nativeResume, true);
});
