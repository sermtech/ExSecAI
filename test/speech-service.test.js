// L4, the facade (docs/plans/2026-10-29-pocket-tts-rust-engine.md): the API every
// caller already used on TTSService, now dispatching per call to the engine
// voice.json selects. Two recording fake engines stand in for kokoro and pocket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SERVER_TTS_ENGINES, TtsError } from '../scripts/core/tts-engines.js';
import { createSpeechService } from '../scripts/dashboard/server/lib/tts/speech-service.js';

function fakeEngine(id, voices) {
  const calls = [];
  return {
    calls,
    id,
    capabilities: SERVER_TTS_ENGINES[id],
    isReady: false,
    currentVoice: voices[0],
    async start(opts) { calls.push(['start', opts]); this.isReady = true; },
    listVoices() { return [...voices]; },
    voiceGroup(v) { return `${id}:${v[0]}`; },
    async *stream(text, opts) { calls.push(['stream', text, opts]); yield { audio: new Uint8Array(2), sampleRate: 24000 }; },
    async synthesize(text, opts, signal) { calls.push(['synthesize', text, opts, !!signal]); return { audio: Buffer.from('RIFF'), sampleRate: 24000 }; },
    release(reason) { calls.push(['release', reason]); this.isReady = false; },
    shutdown() { calls.push(['shutdown']); this.isReady = false; },
  };
}

function setup(initial = { engine: 'pocket', voice: 'george', speed: 1, language: 'english' }) {
  let settings = initial;
  const kokoro = fakeEngine('kokoro', ['af_heart', 'bm_george']);
  const pocket = fakeEngine('pocket', ['alba', 'george']);
  let allowed = true;
  const svc = createSpeechService({
    engines: { kokoro, pocket },
    settings: () => (typeof settings === 'function' ? settings() : settings),
    isAllowed: () => allowed,
  });
  return { svc, kokoro, pocket, set: (s) => { settings = s; }, allow: (a) => { allowed = a; } };
}

const drain = async (it) => { const out = []; for await (const c of it) out.push(c); return out; };

test('refuses to wire an engine set that differs from the declared table', () => {
  assert.throws(() => createSpeechService({ engines: { kokoro: fakeEngine('kokoro', ['a']) }, settings: () => ({}), isAllowed: () => true }), /pocket/);
});

test('dispatches to the engine voice.json selects, with its voice and language', async () => {
  const { svc, pocket, kokoro } = setup();
  await svc.start();
  await drain(svc.synthesizeStream('Hi.'));
  assert.deepEqual(pocket.calls[0], ['start', { voice: 'george', language: 'english' }]);
  assert.deepEqual(pocket.calls[1], ['stream', 'Hi.', { voice: 'george', speed: 1, language: 'english' }]);
  assert.equal(kokoro.calls.length, 0);
});

test('an explicit voice and speed from a caller win over the settings', async () => {
  const { svc, kokoro } = setup({ engine: 'kokoro', voice: 'bm_george', speed: 1.3, language: 'en-US' });
  await svc.synthesize('Cue.', { voice: 'af_heart', speed: 1.4, priority: 'background', signal: new AbortController().signal });
  assert.deepEqual(kokoro.calls[0], ['synthesize', 'Cue.', { voice: 'af_heart', speed: 1.4, language: 'en-US', priority: 'background' }, true]);
});

test('switching engine releases the one no longer selected, with no restart (AC5)', async () => {
  const t = setup({ engine: 'kokoro', voice: 'bm_george', speed: 1, language: 'en-US' });
  await t.svc.start();
  assert.equal(t.kokoro.isReady, true);
  t.set({ engine: 'pocket', voice: 'george', speed: 1, language: 'english' });
  await drain(t.svc.synthesizeStream('Now pocket.'));
  assert.deepEqual(t.kokoro.calls.at(-1), ['release', 'engine switched to pocket']);
  assert.equal(t.pocket.calls.some((c) => c[0] === 'stream'), true);
});

test('isReady, currentVoice and listVoices describe the SELECTED engine', async () => {
  const t = setup();
  assert.equal(t.svc.isReady, false);
  await t.svc.start();
  assert.equal(t.svc.isReady, true);
  assert.equal(t.svc.currentVoice, 'george');
  assert.deepEqual(t.svc.listVoices(), ['alba', 'george']);
});

test('isReady is false (not a throw) when the settings cannot resolve; start() then reports why', async () => {
  const t = setup(() => { throw new TtsError('LANGUAGE_UNSUPPORTED', 'Pocket TTS cannot speak "ja-JP"'); });
  assert.equal(t.svc.isReady, false);
  await assert.rejects(t.svc.start(), (e) => e.code === 'LANGUAGE_UNSUPPORTED');
});

test('isAllowed reflects the one gate', () => {
  const t = setup();
  assert.equal(t.svc.isAllowed, true);
  t.allow(false);
  assert.equal(t.svc.isAllowed, false);
});

test('release and shutdown reach every engine', () => {
  const t = setup();
  t.svc.release('voice off');
  assert.deepEqual(t.kokoro.calls.at(-1), ['release', 'voice off']);
  assert.deepEqual(t.pocket.calls.at(-1), ['release', 'voice off']);
  t.svc.shutdown();
  assert.deepEqual(t.pocket.calls.at(-1), ['shutdown']);
});

test('resolve() gives the cache key parts, and engines() is what the client may know', () => {
  const t = setup();
  assert.deepEqual(t.svc.resolve({}), { engine: 'pocket', voice: 'george', speed: 1, language: 'english' });
  const list = t.svc.engines();
  assert.deepEqual(list.map((e) => e.id).sort(), ['kokoro', 'pocket']);
  const pocket = list.find((e) => e.id === 'pocket');
  assert.equal(pocket.active, true);
  assert.equal(pocket.label, 'Pocket TTS');
  assert.equal(pocket.capabilities.speed, false);
  assert.deepEqual(pocket.voices, [{ id: 'alba', group: 'pocket:a' }, { id: 'george', group: 'pocket:g' }]);
});
