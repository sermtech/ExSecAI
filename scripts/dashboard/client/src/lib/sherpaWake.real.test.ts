// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { initKWSModule, createKeywordSpotter } from '@sherpaw/kws/core';
import { loadData } from '@sherpaw/preloader';
import packDataUrl from '../../public/models/kws-zh-en/preload.data?inline';
import packMetadata from '../../public/models/kws-zh-en/preload.js.metadata?raw';
import lexiconText from '../../public/models/kws-zh-en/en.phone?raw';
import heyJarvisUrl from './__fixtures__/wake/hey-jarvis.wav?inline';
import ordinarySpeechUrl from './__fixtures__/wake/ordinary-speech.wav?inline';
import { createSherpaEngineFactory, type SherpaEngine } from './sherpaWake';

/**
 * The REAL engine: the @sherpaw/kws 0.3.0 WASM, the committed model pack
 * (scripts/pack-kws-model.py) and two recorded clips, through the same
 * two-stream engine the wake worker runs. This is what proves the pack is in a
 * format sherpaw accepts and that "hey jarvis" fires while ordinary speech
 * does not ("Done when" item 3 of docs/plans/2026-10-22-sherpa-wake-engine.md).
 *
 * Fixtures: 16 kHz mono s16 WAVs made with edge-tts (en-US-GuyNeural says
 * "Hey Jarvis, what is on my schedule today?"; en-US-AriaNeural reads three
 * ordinary sentences), each with 0.6 s of trailing silence. Synthetic and
 * close-mic -- an upper bound, not a room test.
 */

const RATE = 16000;
const FEED = 1280; // 80 ms, the size the app's wake path feeds

async function bytes(dataUrl: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
}

/** Read a PCM s16 mono 16 kHz WAV, walking its chunks; anything else fails loudly. */
function readWav(buf: Uint8Array): Float32Array {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (at: number) => String.fromCharCode(...buf.subarray(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('fixture is not a WAV');
  let fmtOk = false;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      const format = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      if (format !== 1 || channels !== 1 || rate !== RATE || bits !== 16) {
        throw new Error(`fixture must be PCM s16 mono ${RATE} Hz (got fmt ${format}, ${channels} ch, ${rate} Hz, ${bits} bit)`);
      }
      fmtOk = true;
    } else if (id === 'data') {
      if (!fmtOk) throw new Error('fixture has data before fmt');
      const n = size / 2;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt16(body + i * 2, true) / 32768;
      return out;
    }
    at = body + size + (size % 2);
  }
  throw new Error('fixture has no data chunk');
}

function fires(engine: SherpaEngine, audio: Float32Array): string[] {
  engine.reset();
  const out: string[] = [];
  for (let at = 0; at < audio.length; at += FEED) {
    const hit = engine.feed(audio.subarray(at, Math.min(at + FEED, audio.length)));
    if (hit) out.push(hit);
  }
  return out;
}

/** 2 s of silence, the clip, then 1 s of silence to flush the last decode. */
function afterSilence(clip: Float32Array): Float32Array {
  const out = new Float32Array(2 * RATE + clip.length + RATE);
  out.set(clip, 2 * RATE);
  return out;
}

// Decoding is synchronous WASM over two streams: ~11 s of audio took over the 5 s
// default once the full client suite shared the CPU (measured 2026-10-22).
const DECODE_TIMEOUT_MS = 60_000;

describe('sherpa wake -- real WASM, real model pack', () => {
  let engine: SherpaEngine;
  let heyJarvis: Float32Array;
  let ordinarySpeech: Float32Array;

  beforeAll(async () => {
    const make = createSherpaEngineFactory(
      { initKWSModule, createKeywordSpotter, loadData },
      async () => ({ data: await bytes(packDataUrl), metadata: JSON.parse(packMetadata), lexicon: lexiconText }),
    );
    engine = await make(['hey jarvis']);
    heyJarvis = readWav(await bytes(heyJarvisUrl));
    ordinarySpeech = readWav(await bytes(ordinarySpeechUrl));
  }, 60_000);

  it('"hey jarvis" after 2 s of silence fires exactly once, naming the phrase', () => {
    expect(fires(engine, afterSilence(heyJarvis))).toEqual(['hey jarvis']);
  }, DECODE_TIMEOUT_MS);

  it('ordinary speech never fires', () => {
    expect(ordinarySpeech.length).toBeGreaterThan(8 * RATE);
    expect(fires(engine, afterSilence(ordinarySpeech))).toEqual([]);
  }, DECODE_TIMEOUT_MS);

  it('a word missing from the real en.phone rejects, naming it', async () => {
    const make = createSherpaEngineFactory(
      { initKWSModule, createKeywordSpotter, loadData },
      async () => ({ data: await bytes(packDataUrl), metadata: JSON.parse(packMetadata), lexicon: lexiconText }),
    );
    await expect(make(['hey zorblax'])).rejects.toThrow('not in the wake-word dictionary: ZORBLAX');
  }, 60_000);
});

