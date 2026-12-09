// THE PORT, tested once for every engine (docs/plans/2026-10-29-pocket-tts-rust-engine.md).
// Each harness builds a real adapter over a fake engine process and exposes probes;
// every case below runs against every harness, so an adapter that drifts from the
// port fails one shared test rather than passing its own private ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SERVER_TTS_ENGINES } from '../scripts/core/tts-engines.js';
import { TtsError, assertSpeechEngine } from '../scripts/dashboard/server/lib/tts/contract.js';
import { TTSService } from '../scripts/dashboard/server/lib/tts-service.js';
import { createKokoroEngine } from '../scripts/dashboard/server/lib/tts/engines/kokoro.js';
import { installFakeKokoro } from './fixtures/fake-kokoro-worker.js';
import { createPocketEngine } from '../scripts/dashboard/server/lib/tts/engines/pocket/engine.js';
import { startFakePocketServer } from './fixtures/fake-pocket-server.mjs';

/**
 * A harness: make({ isAllowed }) -> { engine, voice, workStopped(), hangNext(), cleanup() }
 *   workStopped(): resolves true once the engine has stopped generating after an abort
 *   hangNext():    the next request hangs inside the engine
 */
export const HARNESSES = [
  {
    name: 'kokoro',
    make({ isAllowed = () => true } = {}) {
      const tts = new TTSService({ isAllowed });
      tts._synthTimeoutMs = 300;
      const fake = installFakeKokoro(tts);
      return {
        engine: createKokoroEngine(tts),
        voice: 'bm_george',
        async workStopped() {
          for (let i = 0; i < 50; i++) {
            if (fake.log.some((l) => l.startsWith('stopped:'))) return true;
            await new Promise((r) => setTimeout(r, 10));
          }
          return false;
        },
        hangNext() { fake.hangNext = true; },
        cleanup() { tts.shutdown(); },
      };
    },
  },
  {
    name: 'pocket',
    async make({ isAllowed = () => true } = {}) {
      const fake = await startFakePocketServer();
      const killed = [];
      const engine = createPocketEngine({
        ensureBinary: async () => {},
        makeServer: (model) => ({ ensure: async () => fake.url, kill: (reason) => killed.push(`${model}:${reason}`) }),
        isAllowed,
        synthTimeoutMs: 300,
      });
      return {
        engine,
        voice: 'george',
        async workStopped() {
          for (let i = 0; i < 50; i++) {
            if (fake.state.stopped > 0) return true;
            await new Promise((r) => setTimeout(r, 10));
          }
          return false;
        },
        hangNext() { fake.state.hangNext = true; },
        async cleanup() { engine.shutdown(); await fake.close(); },
      };
    },
  },
];

const TEXT = 'One sentence. Two sentences. Three sentences.';

for (const h of HARNESSES) {
  test(`[${h.name}] satisfies the port shape and declares its capabilities`, async () => {
    const t = await h.make();
    try {
      assertSpeechEngine(t.engine);
      assert.equal(t.engine.capabilities, SERVER_TTS_ENGINES[t.engine.id]);
      assert.equal(t.engine.isReady, false, 'nothing runs before start()');
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] the gate: a refused start throws ENGINE_DISABLED and leaves it not ready`, async () => {
    const t = await h.make({ isAllowed: () => false });
    try {
      await assert.rejects(t.engine.start({ voice: t.voice }), (e) => e instanceof TtsError && e.code === 'ENGINE_DISABLED');
      assert.equal(t.engine.isReady, false);
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] start, then list voices`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      assert.equal(t.engine.isReady, true);
      const voices = await t.engine.listVoices();
      assert.ok(Array.isArray(voices) && voices.includes(t.voice), `voices include ${t.voice}`);
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] every voice it lists has a display group`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      for (const v of t.engine.listVoices()) {
        const g = t.engine.voiceGroup(v);
        assert.ok(typeof g === 'string' && g.length > 1, `${v} -> ${g}`);
      }
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] stream yields PCM16 chunks at a known sample rate`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      const chunks = [];
      for await (const c of t.engine.stream(TEXT, { voice: t.voice })) chunks.push(c);
      assert.ok(chunks.length > 0);
      for (const c of chunks) {
        assert.ok(c.audio instanceof Uint8Array, 'audio is bytes');
        assert.equal(c.audio.length % 2, 0, 'whole PCM16 samples');
        assert.equal(c.sampleRate, 24000);
      }
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] synthesize returns a WAV file`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      const r = await t.engine.synthesize('Hello there.', { voice: t.voice });
      assert.equal(Buffer.from(r.audio).subarray(0, 4).toString('latin1'), 'RIFF');
      assert.equal(r.sampleRate, 24000);
      const bg = await t.engine.synthesize('A cue.', { voice: t.voice, priority: 'background' });
      assert.equal(Buffer.from(bg.audio).subarray(0, 4).toString('latin1'), 'RIFF', 'the background lane works too');
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] an abort ends the stream AND stops the engine's work`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      const ac = new AbortController();
      let n = 0;
      for await (const _ of t.engine.stream(TEXT, { voice: t.voice }, ac.signal)) {
        if (++n === 1) ac.abort();
      }
      assert.ok(n <= 2, `at most one chunk after the abort, got ${n}`);
      assert.equal(await t.workStopped(), true, 'the engine stopped generating, not just forwarding');
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] a hung engine throws a TtsError, never a clean early end`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      t.hangNext();
      await assert.rejects(async () => {
        for await (const _ of t.engine.stream(TEXT, { voice: t.voice })) { /* drain */ }
      }, (e) => e instanceof TtsError && e.code === 'ENGINE_HUNG');
    } finally { await t.cleanup(); }
  });

  test(`[${h.name}] release is not terminal: start works again afterwards`, async () => {
    const t = await h.make();
    try {
      await t.engine.start({ voice: t.voice });
      t.engine.release('test');
      assert.equal(t.engine.isReady, false);
      await t.engine.start({ voice: t.voice });
      assert.equal(t.engine.isReady, true);
    } finally { await t.cleanup(); }
  });
}
