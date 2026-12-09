// Pocket-specific behaviour on top of the shared contract
// (test/tts-engine-contract.test.js): the pinned binary check, the server spec,
// and the refusals pocket makes that kokoro does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { TtsError } from '../scripts/core/tts-engines.js';
import { POCKET_RELEASE, POCKET_INSTALL_COMMAND } from '../scripts/dashboard/server/lib/tts/engines/pocket/pin.js';
import { pocketExePath, checkPocketBinary } from '../scripts/dashboard/server/lib/tts/engines/pocket/binary.js';
import { pocketServerSpec } from '../scripts/dashboard/server/lib/tts/engines/pocket/server-spec.js';
import { createPocketEngine } from '../scripts/dashboard/server/lib/tts/engines/pocket/engine.js';
import { startFakePocketServer } from './fixtures/fake-pocket-server.mjs';

// ---- the binary ---------------------------------------------------------------

test('the exe lives under CODE_ROOT/vendor/pocket-tts', () => {
  assert.equal(pocketExePath('C:/repo'), path.join('C:/repo', 'vendor', 'pocket-tts', 'pocket-tts.exe'));
});

test('a missing binary is ENGINE_NOT_INSTALLED naming the install command', async () => {
  const execFileImpl = async () => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; throw e; };
  await assert.rejects(checkPocketBinary('C:/nope/pocket-tts.exe', { execFileImpl }), (e) =>
    e instanceof TtsError && e.code === 'ENGINE_NOT_INSTALLED' && e.message.includes(POCKET_INSTALL_COMMAND));
});

test('a binary of another version is refused, naming both versions', async () => {
  const execFileImpl = async () => ({ stdout: 'pocket-tts 9.9.9\n' });
  await assert.rejects(checkPocketBinary('x.exe', { execFileImpl }), (e) =>
    e.code === 'ENGINE_NOT_INSTALLED' && /9\.9\.9/.test(e.message) && e.message.includes(POCKET_RELEASE.version));
});

test('the pinned version passes', async () => {
  await checkPocketBinary('x.exe', { execFileImpl: async () => ({ stdout: `pocket-tts ${POCKET_RELEASE.version}\r\n` }) });
});

// ---- the server spec ----------------------------------------------------------

test('one loopback int8 server per model, threads via RAYON, pid and log in CONFIG', () => {
  const spec = pocketServerSpec({ exePath: 'C:/v/pocket-tts.exe', model: 'portuguese', configDir: 'C:/data/CONFIG', threads: 4 });
  assert.deepEqual(spec.args(5123), ['serve', '--host', '127.0.0.1', '--port', '5123', '--language', 'portuguese', '--quantize']);
  assert.equal(spec.env.RAYON_NUM_THREADS, '4');
  assert.equal(spec.pidFile, path.join('C:/data/CONFIG', '.pocket-tts-portuguese.pid'));
  assert.equal(spec.logFile, path.join('C:/data/CONFIG', 'pocket-tts-portuguese.log'));
});

test('the server is told where the weight cache is, never left to guess from HOME', () => {
  // The exe finds the HF cache through HOME, which Git Bash sets and cmd.exe does
  // not: the dashboard, started from cmd, missed every cached file and died
  // reaching for the network while every shell test passed (2026-10-30).
  const spec = pocketServerSpec({ exePath: 'x', model: 'english', configDir: 'c', threads: 1, hubCache: 'E:/hf/hub' });
  assert.equal(spec.env.HF_HUB_CACHE, 'E:/hf/hub');
});

// ---- engine refusals and routing ---------------------------------------------

async function engineWithFake(over = {}, fakeOpts = {}) {
  const fake = await startFakePocketServer({ gapMs: 2, ...fakeOpts });
  const models = [];
  const engine = createPocketEngine({
    ensureBinary: async () => {},
    makeServer: (model) => { models.push(model); return { ensure: async () => fake.url, kill: () => {} }; },
    ...over,
  });
  return { fake, models, engine, close: async () => { engine.shutdown(); await fake.close(); } };
}

const drain = async (it) => { const out = []; for await (const c of it) out.push(c); return out; };

test('a speed other than 1.0 is refused, never silently dropped (D6)', async () => {
  const t = await engineWithFake();
  try {
    await t.engine.start({ voice: 'george' });
    await assert.rejects(drain(t.engine.stream('Hi.', { voice: 'george', speed: 1.3 })), (e) => e.code === 'SPEED_UNSUPPORTED');
    await assert.rejects(t.engine.synthesize('Hi.', { voice: 'george', speed: 1.3 }), (e) => e.code === 'SPEED_UNSUPPORTED');
    assert.equal(t.fake.state.requests.length, 0, 'nothing reached the server');
  } finally { await t.close(); }
});

test('a kokoro voice id is VOICE_UNKNOWN before any request', async () => {
  const t = await engineWithFake();
  try {
    await t.engine.start({ voice: 'george' });
    await assert.rejects(drain(t.engine.stream('Hi.', { voice: 'bm_george' })), (e) => e.code === 'VOICE_UNKNOWN');
    assert.equal(t.fake.state.requests.length, 0);
  } finally { await t.close(); }
});

test('each language model gets its own server, started on first use', async () => {
  const t = await engineWithFake();
  try {
    await t.engine.start({ voice: 'george', language: 'english' });
    await drain(t.engine.stream('Hi.', { voice: 'george', language: 'english' }));
    await drain(t.engine.stream('Oi.', { voice: 'rafael', language: 'portuguese' }));
    await drain(t.engine.stream('Hi again.', { voice: 'george', language: 'english' }));
    // English stays resident beside the other language, so switching back starts nothing.
    assert.deepEqual(t.models, ['english', 'portuguese']);
  } finally { await t.close(); }
});

test('a missing binary fails start() and leaves the engine not ready', async () => {
  const t = await engineWithFake({
    ensureBinary: async () => { throw new TtsError('ENGINE_NOT_INSTALLED', `run ${POCKET_INSTALL_COMMAND}`); },
  });
  try {
    await assert.rejects(t.engine.start({ voice: 'george' }), (e) => e.code === 'ENGINE_NOT_INSTALLED');
    assert.equal(t.engine.isReady, false);
  } finally { await t.close(); }
});

test('streamed speech has its edge silence trimmed; one-shot audio does not (as kokoro)', async () => {
  // 30 chunks of 480 samples: 10 silent (200 ms), 10 loud, 10 silent
  const t = await engineWithFake({}, { chunks: 30, edgeChunks: 10 });
  try {
    await t.engine.start({ voice: 'george' });
    const streamed = (await drain(t.engine.stream('Hi.', { voice: 'george' }))).reduce((n, c) => n + c.audio.length / 2, 0);
    const oneShot = (await t.engine.synthesize('Hi.', { voice: 'george' })).audio.length - 44;
    assert.equal(oneShot / 2, 30 * 480, 'one-shot keeps every sample');
    // DEFAULT_EDGE_TRIM at 24 kHz: 30 ms lead pad = 720 samples, 150 ms tail pad = 3600
    assert.equal(streamed, 720 + 10 * 480 + 3600);
  } finally { await t.close(); }
});

// ---- found by the independent review, 2026-10-30 ---------------------------

test('a synthesize aborted mid-way REJECTS (AbortError), never resolves with clipped audio', async () => {
  // A clipped cue resolved as success is written to disk under its final name and
  // never re-rendered (voice-cue-render renderMissing).
  const t = await engineWithFake({}, { chunks: 40, gapMs: 10 });
  try {
    await t.engine.start({ voice: 'george' });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);
    await assert.rejects(t.engine.synthesize('A long cue line.', { voice: 'george', priority: 'background' }, ac.signal),
      (e) => e.name === 'AbortError');
  } finally { await t.close(); }
});

test('changing to a third language releases the previous non-English server; English stays resident', async () => {
  const fake = await startFakePocketServer({ gapMs: 2 });
  const killed = [];
  const engine = createPocketEngine({
    ensureBinary: async () => {},
    makeServer: (model) => ({ ensure: async () => fake.url, kill: (reason) => killed.push(`${model}:${reason}`) }),
  });
  try {
    await engine.start({ voice: 'george', language: 'english' });
    await drain(engine.stream('Hi.', { voice: 'george', language: 'english' }));
    await drain(engine.stream('Oi.', { voice: 'rafael', language: 'portuguese' }));
    assert.deepEqual(killed, [], 'English survives a switch to Portuguese');
    await drain(engine.stream('Hallo.', { voice: 'george', language: 'german' }));
    assert.deepEqual(killed, ['portuguese:language changed to german']);
  } finally { engine.shutdown(); await fake.close(); }
});

test('auto: each reply is voiced by the model of the language it is written in; a piece too short to tell keeps the last one', async () => {
  const t = await engineWithFake();
  const auto = { voice: 'george', language: 'auto' };
  try {
    await t.engine.start(auto);
    await drain(t.engine.stream('Guten Morgen, das ist ein Test und es ist nicht schwer.', auto));
    await drain(t.engine.stream('Ok.', auto));
    await drain(t.engine.stream('Bom dia, você pode me dar três dicas para aprender?', auto));
    await drain(t.engine.stream('This is the answer and it is short.', auto));
    assert.deepEqual(t.models, ['english', 'german', 'portuguese'],
      'warm on English, German for the German reply, "Ok." stayed German, then Portuguese; English was still resident');
    assert.equal(t.fake.state.requests.length, 4);
  } finally { await t.close(); }
});
