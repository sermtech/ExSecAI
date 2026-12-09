import { describe, it, expect, vi } from 'vitest';
import { createWakeWordDetector, createOrtStages, type WakeWordStages } from './wakeWord';

// createOrtStages is exercised against a fake onnxruntime: each session is
// created from a URL, and a URL listed in failUrls rejects like a 404.
const ortFake = vi.hoisted(() => ({ failUrls: new Set<string>(), created: [] as string[] }));
vi.mock('./ortRuntime', () => ({
  loadOrt: async () => ({
    Tensor: class {},
    InferenceSession: {
      create: async (url: string) => {
        ortFake.created.push(url);
        if (ortFake.failUrls.has(url)) throw new Error('404 Not Found');
        return {
          inputNames: ['in'],
          outputNames: ['out'],
          run: async () => ({ out: { data: new Float32Array([url.length / 100]) } }),
        };
      },
    },
  }),
}));

/**
 * Unit tests for the openWakeWord 3-stage pipeline (mel -> embedding -> wake),
 * with the ONNX stages stubbed so the pure logic -- input scaling, chunking,
 * mel-frame accumulation, the 76-frame embedding window, the 16-embedding wake
 * context, thresholding, and the refractory gate -- is verified without the
 * real models. Shapes/constants come from the verified openWakeWord pipeline
 * (utils.py + hey-buddy JS): 1280-sample 80ms chunks @ 16kHz, mel output 32
 * bins/frame transformed by x/10+2, embedding window [1,76,32,1] -> 96-dim,
 * wake input [1,16,96].
 */

const CHUNK = 1280;
/** The single head every pre-multi-head test runs as (today's jarvis detector). */
const J = 'hey_jarvis';
const MEL_FRAMES_PER_CHUNK = 8; // real model yields (1760/160 - 3) = 8 for a 480+1280 input

/** A stub stage set that records what it receives and returns fixed-shape data. */
function makeStages(wakeScore: () => number) {
  const calls = { melInputs: [] as Float32Array[], embedWindows: [] as Float32Array[], wakeFeats: [] as Float32Array[] };
  const stages: WakeWordStages = {
    mel: async (audioInt16Range: Float32Array) => {
      calls.melInputs.push(audioInt16Range);
      // 8 frames x 32 bins, arbitrary values (pre-transform).
      return new Float32Array(MEL_FRAMES_PER_CHUNK * 32).fill(10);
    },
    embed: async (window: Float32Array) => {
      calls.embedWindows.push(window);
      return new Float32Array(96).fill(0.25);
    },
    heads: {
      [J]: async (feat: Float32Array) => {
        calls.wakeFeats.push(feat);
        return new Float32Array([wakeScore()]);
      },
    },
  };
  return { stages, calls };
}

const silence = () => new Float32Array(CHUNK);

describe('createWakeWordDetector -- warmup and shapes', () => {
  it('returns no fire and null score until 76 mel frames are accumulated', async () => {
    const { stages } = makeStages(() => 0.9);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 2000, chunkSamples: CHUNK });

    // 76 frames need ceil(76/8) = 10 chunks. The first 9 chunks (72 frames) warm up.
    for (let i = 0; i < 9; i++) {
      const r = await det.feed(silence());
      expect(r.fired).toBe(false);
      expect(r.score).toBeNull();
    }
    // 10th chunk crosses 76 frames -> embedding + wake run, real score returned.
    const r = await det.feed(silence());
    expect(r.score).not.toBeNull();
  });

  it('scales [-1,1] audio into int16 range before the mel model (x32768)', async () => {
    const { stages, calls } = makeStages(() => 0);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 2000, chunkSamples: CHUNK });
    const chunk = new Float32Array(CHUNK).fill(1.0);
    await det.feed(chunk);
    const melIn = calls.melInputs[0];
    // The chunk region (after the 480-sample context) must be scaled to +32768.
    expect(melIn[melIn.length - 1]).toBeCloseTo(32768, 0);
  });

  it('feeds the embedding a [76,32] window and the wake head a [16,96] feature', async () => {
    const { stages, calls } = makeStages(() => 0.1);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 2000, chunkSamples: CHUNK });
    for (let i = 0; i < 10; i++) await det.feed(silence());
    expect(calls.embedWindows[0].length).toBe(76 * 32);
    expect(calls.wakeFeats[0].length).toBe(16 * 96);
  });
});

describe('createWakeWordDetector -- kind', () => {
  it("is a 'score' detector (callers may apply their own score bar)", () => {
    const { stages } = makeStages(() => 0);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    expect(det.kind).toBe('score');
  });
});

describe('createWakeWordDetector -- thresholding and refractory', () => {
  async function warm(det: { feed: (a: Float32Array) => Promise<unknown> }) {
    for (let i = 0; i < 10; i++) await det.feed(silence());
  }

  it('fires when the wake score crosses the threshold', async () => {
    const { stages } = makeStages(() => 0.8);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    await warm(det);
    const r = await det.feed(silence());
    expect(r.fired).toBe(true);
    expect(r.score).toBeCloseTo(0.8, 5);
  });

  it('does not fire below the threshold', async () => {
    const { stages } = makeStages(() => 0.3);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    await warm(det);
    const r = await det.feed(silence());
    expect(r.fired).toBe(false);
  });

  it('suppresses a second fire inside the refractory window, then fires again after it', async () => {
    const { stages } = makeStages(() => 0.9);
    // refractory 2000ms = 32000 samples = 25 chunks of 1280.
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 2000, chunkSamples: CHUNK });
    // Warm with 9 chunks (72 frames) so the wake head has NOT scored yet; the
    // 10th feed below is the first scored chunk and thus the first fire.
    for (let i = 0; i < 9; i++) await det.feed(silence());
    const first = await det.feed(silence());
    expect(first.fired).toBe(true);

    let firesInWindow = 0;
    // 24 more chunks (~1920ms) -- still inside the 2000ms refractory.
    for (let i = 0; i < 24; i++) {
      const r = await det.feed(silence());
      if (r.fired) firesInWindow++;
    }
    expect(firesInWindow).toBe(0);

    // A couple more chunks push past 2000ms -> allowed to fire again.
    let firedAfter = false;
    for (let i = 0; i < 3; i++) {
      const r = await det.feed(silence());
      if (r.fired) firedAfter = true;
    }
    expect(firedAfter).toBe(true);
  });

  it('reset() clears the warmup so it must re-accumulate context', async () => {
    const { stages } = makeStages(() => 0.9);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    await warm(det);
    det.reset();
    const r = await det.feed(silence());
    expect(r.score).toBeNull();
  });
});

describe('createWakeWordDetector -- arbitrary input lengths', () => {
  it('accumulates sub-chunk feeds and processes on chunk boundaries', async () => {
    const { stages, calls } = makeStages(() => 0.1);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    // Feed 1280 samples as two 640-sample halves: exactly one chunk should process.
    await det.feed(new Float32Array(640));
    expect(calls.melInputs.length).toBe(0);
    await det.feed(new Float32Array(640));
    expect(calls.melInputs.length).toBe(1);
  });

  it('processes multiple chunks from one large feed and reports any fire', async () => {
    const { stages, calls } = makeStages(() => 0.9);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    // 10 chunks in a single feed -> warms up and fires within this one call.
    const r = await det.feed(new Float32Array(CHUNK * 10));
    expect(calls.melInputs.length).toBe(10);
    expect(r.fired).toBe(true);
  });

  it('serializes overlapping (un-awaited) feeds with no lost or duplicated chunks', async () => {
    const { stages, calls } = makeStages(() => 0.1);
    const det = createWakeWordDetector(stages, { heads: [{ id: J, threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK });
    // Fire five feeds back-to-back WITHOUT awaiting between them (the always-on
    // caller does exactly this). Each carries one chunk; all five must process
    // exactly once, in order.
    const pending = [0, 1, 2, 3, 4].map(() => det.feed(silence()));
    await Promise.all(pending);
    expect(calls.melInputs.length).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Several wake heads over ONE shared mel + embedding pipeline (rebindable wake
// words, docs/plans/2026-10-25-rebindable-wake-words.md, phase 3).
// ---------------------------------------------------------------------------

/** Stages with one head per key of `scores`; each head reads its score from the (mutable) map. */
function makeMultiStages(scores: Record<string, number>) {
  const calls = { mel: 0, embed: 0, heads: {} as Record<string, number> };
  const heads: WakeWordStages['heads'] = {};
  for (const id of Object.keys(scores)) {
    calls.heads[id] = 0;
    heads[id] = async () => { calls.heads[id]++; return new Float32Array([scores[id]]); };
  }
  const stages: WakeWordStages = {
    mel: async () => { calls.mel++; return new Float32Array(MEL_FRAMES_PER_CHUNK * 32).fill(10); },
    embed: async () => { calls.embed++; return new Float32Array(96).fill(0.25); },
    heads,
  };
  return { stages, calls };
}

/** 9 chunks: the next feed is the first scored chunk. */
async function warmTo76(det: { feed: (a: Float32Array) => Promise<unknown> }) {
  for (let i = 0; i < 9; i++) await det.feed(silence());
}

const AB = (ta = 0.5, tb = 0.5) => [{ id: 'a', threshold: ta }, { id: 'b', threshold: tb }];

describe('createWakeWordDetector -- several heads', () => {
  it('runs mel and embedding ONCE per chunk and every head once, scoring the max', async () => {
    const { stages, calls } = makeMultiStages({ a: 0.2, b: 0.4 });
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 0, chunkSamples: CHUNK });
    await warmTo76(det);
    const r = await det.feed(silence());
    expect(calls.mel).toBe(10);
    expect(calls.embed).toBe(1);
    expect(calls.heads).toEqual({ a: 1, b: 1 });
    expect(r.score).toBeCloseTo(0.4, 5);
    expect(r.fired).toBe(false);
    expect(r.head).toBeUndefined();
  });

  it('reports WHICH head fired', async () => {
    const { stages } = makeMultiStages({ a: 0.1, b: 0.8 });
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 0, chunkSamples: CHUNK });
    await warmTo76(det);
    const r = await det.feed(silence());
    expect(r).toEqual({ score: expect.closeTo(0.8, 5), fired: true, head: 'b' });
  });

  it('holds each head to ITS OWN threshold', async () => {
    const { stages } = makeMultiStages({ a: 0.7, b: 0.6 });
    const det = createWakeWordDetector(stages, { heads: AB(0.9, 0.5), refractoryMs: 0, chunkSamples: CHUNK });
    await warmTo76(det);
    const r = await det.feed(silence());
    // a scores higher but is under its own bar; b qualifies.
    expect(r.fired).toBe(true);
    expect(r.head).toBe('b');
    expect(r.score).toBeCloseTo(0.7, 5);
  });

  it('when two heads qualify in one chunk, only the highest fires and starts ITS refractory', async () => {
    const { stages } = makeMultiStages({ a: 0.7, b: 0.9 });
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 2000, chunkSamples: CHUNK });
    await warmTo76(det);
    expect((await det.feed(silence())).head).toBe('b');
    // b is now refractory; a never fired, so it is free and fires on the next chunk.
    const second = await det.feed(silence());
    expect(second.fired).toBe(true);
    expect(second.head).toBe('a');
  });

  it("one head's refractory does not block another head", async () => {
    const scores = { a: 0.9, b: 0.1 };
    const { stages } = makeMultiStages(scores);
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 2000, chunkSamples: CHUNK });
    await warmTo76(det);
    expect((await det.feed(silence())).head).toBe('a');
    scores.b = 0.6; // a still scores higher but is refractory; b is over its bar and free
    const r = await det.feed(silence());
    expect(r.fired).toBe(true);
    expect(r.head).toBe('b');
    expect(r.score).toBeCloseTo(0.9, 5);
  });

  it('a head re-arms after ITS OWN refractory window', async () => {
    const { stages } = makeMultiStages({ a: 0.9, b: 0.1 });
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 2000, chunkSamples: CHUNK });
    await warmTo76(det);
    expect((await det.feed(silence())).head).toBe('a');
    // 2000 ms = 25 chunks. 24 more: a still refractory, b under its bar.
    for (let i = 0; i < 24; i++) expect((await det.feed(silence())).fired).toBe(false);
    expect((await det.feed(silence())).head).toBe('a');
  });

  it("reset() clears every head's refractory as well as the warmup", async () => {
    const { stages } = makeMultiStages({ a: 0.9, b: 0.8 });
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 60000, chunkSamples: CHUNK });
    await warmTo76(det);
    expect((await det.feed(silence())).head).toBe('a');
    expect((await det.feed(silence())).head).toBe('b');
    det.reset();
    expect((await det.feed(silence())).score).toBeNull();
    for (let i = 0; i < 8; i++) await det.feed(silence());
    // Without the reset both heads would still be inside their 60 s refractory.
    expect((await det.feed(silence())).head).toBe('a');
  });

  it('refuses, naming the id, a configured head the stages do not provide', () => {
    const { stages } = makeMultiStages({ a: 0.1 });
    expect(() => createWakeWordDetector(stages, {
      heads: [{ id: 'a', threshold: 0.5 }, { id: 'hey_ghost', threshold: 0.5 }], refractoryMs: 0, chunkSamples: CHUNK,
    })).toThrow(/hey_ghost/);
  });

  it('refuses an empty head list and a duplicated head id', () => {
    const { stages } = makeMultiStages({ a: 0.1 });
    expect(() => createWakeWordDetector(stages, { heads: [], refractoryMs: 0, chunkSamples: CHUNK }))
      .toThrow(/at least one head/);
    expect(() => createWakeWordDetector(stages, {
      heads: [{ id: 'a', threshold: 0.5 }, { id: 'a', threshold: 0.6 }], refractoryMs: 0, chunkSamples: CHUNK,
    })).toThrow(/"a".*twice/);
  });

  it('a head returning an empty output rejects the feed, naming the head', async () => {
    const { stages } = makeMultiStages({ a: 0.1 });
    stages.heads.b = async () => new Float32Array(0);
    const det = createWakeWordDetector(stages, { heads: AB(), refractoryMs: 0, chunkSamples: CHUNK });
    await warmTo76(det);
    await expect(det.feed(silence())).rejects.toThrow(/wake head "b".*empty/);
  });
});

describe('createOrtStages -- one session per head', () => {
  const URLS = { mel: '/m/mel.onnx', embedding: '/m/emb.onnx', heads: { hey_jarvis: '/m/j.onnx', hey_phoenix: '/m/phoenix.onnx' } };

  it('opens mel, embedding and every head, and runs each head by id', async () => {
    ortFake.created.length = 0;
    ortFake.failUrls.clear();
    const stages = await createOrtStages(URLS);
    expect([...ortFake.created].sort()).toEqual(['/m/emb.onnx', '/m/j.onnx', '/m/mel.onnx', '/m/phoenix.onnx']);
    expect(Object.keys(stages.heads).sort()).toEqual(['hey_jarvis', 'hey_phoenix']);
    // The fake session answers url.length / 100, so the phoenix head is told apart from jarvis.
    expect((await stages.heads.hey_phoenix(new Float32Array(16 * 96)))[0]).toBeCloseTo(0.15, 5);
    expect((await stages.heads.hey_jarvis(new Float32Array(16 * 96)))[0]).toBeCloseTo(0.09, 5);
  });

  it('a head model that fails to load rejects, naming the head id and its URL', async () => {
    ortFake.failUrls.clear();
    ortFake.failUrls.add('/m/phoenix.onnx');
    await expect(createOrtStages(URLS)).rejects.toThrow(/wake head "hey_phoenix".*\/m\/phoenix\.onnx.*404/);
  });

  it('refuses an empty head map', async () => {
    ortFake.failUrls.clear();
    await expect(createOrtStages({ mel: '/m/mel.onnx', embedding: '/m/emb.onnx', heads: {} }))
      .rejects.toThrow(/at least one head/);
  });
});
