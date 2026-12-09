import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  SHERPA_WAKE_BOOST,
  SHERPA_WAKE_THRESHOLD,
  SHERPA_WAKE_ASSETS,
  SHERPA_MODEL_PATHS,
  parseLexicon,
  SHERPA_MAX_MATCHES,
  phrasesToKeywords,
  createTwoStreamSpotter,
  createSherpaEngineFactory,
  fetchSherpaPack,
  serveSherpaWake,
  loadSherpaWakeDetector,
  __resetSherpaWakeWorkerForTests,
  type NativeSpotterLike,
  type SherpaEngine,
  type SherpaPack,
  type SherpaRuntime,
  type SherpaWorkerPort,
  type SherpaWorkerRequest,
  type SherpaWorkerResponse,
} from './sherpaWake';

/**
 * The sherpa-onnx wake detector (docs/plans/2026-10-22-sherpa-wake-engine.md).
 * Everything here runs on injected fakes: no WASM, no Worker, no network. The
 * real engine on a real recording is sherpaWake.real.test.ts.
 */

const RATE = 16000;
const OFFSET = 0.8 * RATE; // 12800 samples: the second stream's late start
const DEDUPE = 1.2 * RATE; // 19200 samples

/**
 * A fake native spotter. Records every sample it is given and reports `label`
 * once its OWN cumulative sample count crosses each value in `hitAt`.
 */
function fakeSpotter(label = 'hey jarvis', hitAt: number[] = []) {
  const received: number[] = [];
  let resets = 0;
  let pending = [...hitAt];
  const spotter: NativeSpotterLike = {
    processAudio(samples) {
      for (const s of samples) received.push(s);
      const fired = pending.filter((n) => received.length >= n);
      pending = pending.filter((n) => received.length < n);
      return fired.map(() => ({ label }));
    },
    reset() { resets++; },
  };
  return { spotter, received, resets: () => resets };
}

/** Global sample index i carries the value i / 1e6, so tests can see WHICH samples a stream got. */
function ramp(start: number, n: number): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => (start + i) / 1e6);
}

async function feedAll(engine: SherpaEngine, total: number, chunk: number): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  for (let at = 0; at < total; at += chunk) out.push(engine.feed(ramp(at, Math.min(chunk, total - at))));
  return out;
}

describe('createTwoStreamSpotter -- the #3990 workaround', () => {
  it('feeds the first stream everything and the second stream from 0.8 s on, split mid-chunk', async () => {
    const a = fakeSpotter();
    const b = fakeSpotter();
    const engine = createTwoStreamSpotter([a.spotter, b.spotter]);
    await feedAll(engine, RATE, 1000); // 12800 falls inside the 13th chunk
    expect(a.received.length).toBe(RATE);
    expect(b.received.length).toBe(RATE - OFFSET);
    expect(b.received[0]).toBeCloseTo(OFFSET / 1e6, 9);
    expect(a.received[0]).toBe(0);
  });

  it('a hit on EITHER stream fires, and both streams hearing one utterance count once', async () => {
    // a hits at 2.0 s; b (0.8 s late) hears the same words 0.3 s later in global time.
    const a = fakeSpotter('hey jarvis', [2 * RATE]);
    const b = fakeSpotter('hey jarvis', [2 * RATE + 0.3 * RATE - OFFSET]);
    const engine = createTwoStreamSpotter([a.spotter, b.spotter]);
    const fires = (await feedAll(engine, 4 * RATE, 1600)).filter(Boolean);
    expect(fires).toEqual(['hey jarvis']);
  });

  it('a hit only the second stream catches still fires', async () => {
    const a = fakeSpotter();
    const b = fakeSpotter('hey jarvis', [RATE]);
    const engine = createTwoStreamSpotter([a.spotter, b.spotter]);
    const fires = (await feedAll(engine, 3 * RATE, 1600)).filter(Boolean);
    expect(fires).toEqual(['hey jarvis']);
  });

  it('the same label fires again once 1.2 s have passed', async () => {
    const a = fakeSpotter('hey jarvis', [RATE, RATE + DEDUPE + 1600]);
    const engine = createTwoStreamSpotter([a.spotter, fakeSpotter().spotter]);
    const fires = (await feedAll(engine, 4 * RATE, 1600)).filter(Boolean);
    expect(fires).toEqual(['hey jarvis', 'hey jarvis']);
  });

  it('de-dupes per label: a different label inside 1.2 s still fires', async () => {
    const a = fakeSpotter('hey jarvis', [RATE]);
    const b = fakeSpotter('hey church', [RATE + 3200 - OFFSET]);
    const engine = createTwoStreamSpotter([a.spotter, b.spotter]);
    const fires = (await feedAll(engine, 3 * RATE, 1600)).filter(Boolean);
    expect(fires).toEqual(['hey jarvis', 'hey church']);
  });

  it('reset() resets BOTH native streams, restarts the 0.8 s offset and forgets the de-dupe', async () => {
    const a = fakeSpotter('hey jarvis', [RATE, RATE + 1600]);
    const b = fakeSpotter();
    const engine = createTwoStreamSpotter([a.spotter, b.spotter]);
    await feedAll(engine, RATE, 1600); // fires at 1.0 s
    engine.reset();
    expect(a.resets()).toBe(1);
    expect(b.resets()).toBe(1);
    const bBefore = b.received.length;
    // Right after the reset the second stream is silent for another 0.8 s...
    engine.feed(ramp(0, 1600));
    expect(b.received.length).toBe(bBefore);
    // ...and the next hit is not swallowed by the pre-reset de-dupe window.
    expect(a.received.length).toBe(RATE + 1600);
  });

  it('a hit right after reset() fires even inside the old 1.2 s window', async () => {
    const a = fakeSpotter('hey jarvis', [RATE, RATE + 1600]);
    const engine = createTwoStreamSpotter([a.spotter, fakeSpotter().spotter]);
    const first = (await feedAll(engine, RATE, 1600)).filter(Boolean);
    engine.reset();
    expect(first).toEqual(['hey jarvis']);
    expect(engine.feed(ramp(0, 1600))).toBe('hey jarvis');
  });

  it('clamps samples into [-1, 1] before the native spotter (it throws on anything outside)', () => {
    const a = fakeSpotter();
    const engine = createTwoStreamSpotter([a.spotter, fakeSpotter().spotter]);
    engine.feed(Float32Array.from([1.5, -2, 0.25]));
    expect(a.received).toEqual([1, -1, 0.25]);
  });
});

describe('phrasesToKeywords -- typed phrase to phone tokens', () => {
  const LEXICON = parseLexicon("HEY HH EY1\r\nJARVIS JH AA1 R V AH0 S\nJARVIS'S JH AA1 R V IH0 S IH0 Z\n\nCHURCH CH ER1 CH\n");

  it('parses the en.phone lexicon (word, then phones), CRLF or LF', () => {
    expect(LEXICON.get('HEY')).toEqual([['HH', 'EY1']]);
    expect(LEXICON.get("JARVIS'S")).toEqual([['JH', 'AA1', 'R', 'V', 'IH0', 'S', 'IH0', 'Z']]);
    expect(LEXICON.size).toBe(4);
  });

  // A second line for a word used to OVERWRITE the first in a Map, silently -- so a
  // word could only ever be heard one way, and the dictionary's way for OWNER
  // ("OH-nyo") caught 0/30 clips while "OH-nur-oh" caught 24/30 (2026-10-22).
  it('keeps EVERY pronunciation of a word, in file order, dropping exact duplicates', () => {
    const lex = parseLexicon('OWNER R AA1 B AH0 N\nOWNER R AA1 B IH0 N\nOWNER R AA1 B AH0 N\n');
    expect(lex.get('OWNER')).toEqual([['R', 'AA1', 'B', 'AH0', 'N'], ['R', 'AA1', 'B', 'IH0', 'N']]);
  });

  it('a phrase becomes one match per COMBINATION of its words\' pronunciations, all under one label', () => {
    const lex = parseLexicon('HEY HH EY1\nHEY HH EY0\nOWNER R AA1 B AH0 N\nOWNER R AA1 B IH0 N\n');
    const [kw] = phrasesToKeywords(['hey owner'], lex);
    expect(kw.label).toBe('hey owner');
    expect(kw.matches.map((m) => m.tokens.join(' '))).toEqual([
      'HH EY1 R AA1 B AH0 N', 'HH EY1 R AA1 B IH0 N',
      'HH EY0 R AA1 B AH0 N', 'HH EY0 R AA1 B IH0 N',
    ]);
  });

  it('REFUSES a phrase whose combinations exceed the cap, naming it and the count', () => {
    const words = (w: string, n: number) => Array.from({ length: n }, (_, i) => `${w} ${w}${i}`).join('\n');
    expect(SHERPA_MAX_MATCHES).toBe(32);
    const atCap = parseLexicon(`${words('A', 4)}\n${words('B', 8)}\n`);     // 4 x 8 = 32
    expect(phrasesToKeywords(['a b'], atCap)[0].matches).toHaveLength(32);
    const over = parseLexicon(`${words('A', 6)}\n${words('B', 6)}\n`);      // 6 x 6 = 36
    expect(() => phrasesToKeywords(['a b'], over)).toThrow('too many pronunciations for "a b": 36 (max 32)');
  });

  it('comment lines (#) in a lexicon are ignored', () => {
    expect(parseLexicon('# a note about OWNER\nHEY HH EY1\n').size).toBe(1);
  });

  it('uppercases each word and looks it up; the label is the phrase as typed, trimmed', () => {
    expect(phrasesToKeywords(['  hey   Jarvis '], LEXICON)).toEqual([{
      label: 'hey   Jarvis',
      score: SHERPA_WAKE_BOOST,
      threshold: SHERPA_WAKE_THRESHOLD,
      matches: [{ tokens: ['HH', 'EY1', 'JH', 'AA1', 'R', 'V', 'AH0', 'S'] }],
    }]);
  });

  it('builds one keyword per phrase', () => {
    const kws = phrasesToKeywords(['hey jarvis', "hey jarvis's church"], LEXICON);
    expect(kws.map((k) => k.label)).toEqual(['hey jarvis', "hey jarvis's church"]);
    expect(kws[1].matches[0].tokens).toEqual(['HH', 'EY1', 'JH', 'AA1', 'R', 'V', 'IH0', 'S', 'IH0', 'Z', 'CH', 'ER1', 'CH']);
  });

  it('REJECTS a word missing from the dictionary, naming it', () => {
    expect(() => phrasesToKeywords(['hey zorblax'], LEXICON)).toThrow('not in the wake-word dictionary: ZORBLAX');
  });

  it('names every missing word, once each', () => {
    expect(() => phrasesToKeywords(['hey zorblax', 'zorblax quux'], LEXICON))
      .toThrow('not in the wake-word dictionary: ZORBLAX, QUUX');
  });

  it('tuning is the spike\'s best: boost 2.0, threshold 0.15', () => {
    expect(SHERPA_WAKE_BOOST).toBe(2.0);
    expect(SHERPA_WAKE_THRESHOLD).toBe(0.15);
  });
});

describe('createSherpaEngineFactory -- one module, two native spotters', () => {
  const PACK: SherpaPack = {
    data: new Uint8Array([1, 2, 3]),
    metadata: { files: [], remote_package_size: 3 },
    lexicon: 'HEY HH EY1\nJARVIS JH AA1 R V AH0 S\n',
  };

  function fakeRuntime() {
    const module = { tag: 'kws-module' };
    const spotters: { config: unknown; reset: ReturnType<typeof vi.fn> }[] = [];
    const runtime = {
      initKWSModule: vi.fn(async () => module),
      loadData: vi.fn(),
      createKeywordSpotter: vi.fn((_m: unknown, config: unknown) => {
        const s = { config, reset: vi.fn(), processAudio: vi.fn(() => []) };
        spotters.push(s);
        return s;
      }),
    };
    return { runtime: runtime as unknown as SherpaRuntime, raw: runtime, module, spotters };
  }

  it('inits the module and mounts the pack ONCE across several engines', async () => {
    const { runtime, raw, module } = fakeRuntime();
    const loadPack = vi.fn(async () => PACK);
    const make = createSherpaEngineFactory(runtime, loadPack);
    await make(['hey jarvis']);
    await make(['hey jarvis']);
    expect(raw.initKWSModule).toHaveBeenCalledTimes(1);
    expect(loadPack).toHaveBeenCalledTimes(1);
    expect(raw.loadData).toHaveBeenCalledTimes(1);
    expect(raw.loadData).toHaveBeenCalledWith({ module, data: PACK.data, metadata: PACK.metadata });
  });

  it('creates TWO native spotters per engine with the keywords and the packed model paths', async () => {
    const { runtime, spotters } = fakeRuntime();
    await createSherpaEngineFactory(runtime, async () => PACK)(['hey jarvis']);
    expect(spotters).toHaveLength(2);
    for (const s of spotters) {
      expect(s.config).toEqual({ model: SHERPA_MODEL_PATHS, keywords: phrasesToKeywords(['hey jarvis'], parseLexicon(PACK.lexicon)) });
    }
  });

  it('rejects an unknown word before creating any spotter', async () => {
    const { runtime, spotters } = fakeRuntime();
    await expect(createSherpaEngineFactory(runtime, async () => PACK)(['hey zorblax']))
      .rejects.toThrow('not in the wake-word dictionary: ZORBLAX');
    expect(spotters).toHaveLength(0);
  });

  it('a failed pack load is not cached: the next engine tries again', async () => {
    const { runtime } = fakeRuntime();
    const loadPack = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(PACK);
    const make = createSherpaEngineFactory(runtime, loadPack);
    await expect(make(['hey jarvis'])).rejects.toThrow('network down');
    await expect(make(['hey jarvis'])).resolves.toBeDefined();
  });
});

describe('fetchSherpaPack -- same-origin assets', () => {
  it('fetches the four committed assets from /models/kws-zh-en/', async () => {
    expect(SHERPA_WAKE_ASSETS).toEqual({
      data: '/models/kws-zh-en/preload.data',
      metadata: '/models/kws-zh-en/preload.js.metadata',
      lexicon: '/models/kws-zh-en/en.phone',
      extraLexicon: '/models/kws-zh-en/en.extra.phone',
    });
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('.data')) return new Response(new Uint8Array([7, 8]));
      if (url.endsWith('.metadata')) return new Response('{"files":[],"remote_package_size":2}');
      if (url.endsWith('en.extra.phone')) return new Response('# ours\nOWNER R AA1 B IH0 N\n');
      return new Response('HEY HH EY1\nOWNER R AA1 B AH0 N');   // no trailing newline on purpose
    });
    const pack = await fetchSherpaPack(fetchFn as unknown as typeof fetch);
    expect(Array.from(pack.data)).toEqual([7, 8]);
    expect(pack.metadata).toEqual({ files: [], remote_package_size: 2 });
    // The extra pronunciations are ADDED to the model's own, never replace them.
    expect(parseLexicon(pack.lexicon).get('OWNER')).toEqual([['R', 'AA1', 'B', 'AH0', 'N'], ['R', 'AA1', 'B', 'IH0', 'N']]);
    expect(parseLexicon(pack.lexicon).get('HEY')).toEqual([['HH', 'EY1']]);
  });

  it('a non-2xx asset rejects naming the URL and status', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('en.phone') ? new Response('nope', { status: 404 }) : new Response('{}'));
    await expect(fetchSherpaPack(fetchFn as unknown as typeof fetch))
      .rejects.toThrow('sherpa wake: model fetch failed (/models/kws-zh-en/en.phone): HTTP 404');
  });
});

// ---------------------------------------------------------------------------
// Worker protocol: the real worker-side host behind a structuredClone loopback.
// ---------------------------------------------------------------------------

function fakeEngine(script: (string | null)[] = []) {
  const fed: number[] = [];
  let resets = 0;
  const engine: SherpaEngine = {
    feed(pcm) { fed.push(pcm.length); return script.shift() ?? null; },
    reset() { resets++; },
  };
  return { engine, fed, resets: () => resets };
}

function loopbackWorker(loadEngine: (phrases: readonly string[]) => Promise<SherpaEngine>) {
  const posted: SherpaWorkerRequest[] = [];
  let terminated = 0;
  let muted = false;
  const main: SherpaWorkerPort = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown, transfer: Transferable[]) {
      const cloned = structuredClone(message, { transfer }) as SherpaWorkerRequest;
      posted.push(cloned);
      queueMicrotask(() => host({ data: cloned } as MessageEvent<SherpaWorkerRequest>));
    },
    terminate() { terminated++; },
  };
  const host = serveSherpaWake(
    { postMessage: (msg: unknown, transfer: Transferable[]) => {
      const cloned = structuredClone(msg, { transfer }) as SherpaWorkerResponse;
      if (!muted) queueMicrotask(() => main.onmessage?.({ data: cloned } as MessageEvent));
    } },
    loadEngine,
  );
  const crash = (m: string) => main.onerror?.({ message: m } as ErrorEvent);
  return { port: main, posted, crash, mute: () => { muted = true; }, terminatedCount: () => terminated };
}

describe('loadSherpaWakeDetector -- the worker proxy', () => {
  beforeEach(() => __resetSherpaWakeWorkerForTests());

  it("resolves a 'hit' detector; feed reports a fire with its phrase, else score 0", async () => {
    const e = fakeEngine([null, 'hey jarvis']);
    const w = loopbackWorker(async () => e.engine);
    const det = await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => w.port);
    expect(det.kind).toBe('hit');
    expect(await det.feed(new Float32Array(1600))).toEqual({ score: 0, fired: false });
    expect(await det.feed(new Float32Array(800))).toEqual({ score: 1, fired: true, phrase: 'hey jarvis' });
    expect(e.fed).toEqual([1600, 800]);
  });

  it('feed does not detach the caller\'s buffer', async () => {
    const w = loopbackWorker(async () => fakeEngine().engine);
    const det = await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => w.port);
    const pcm = new Float32Array(160);
    await det.feed(pcm);
    expect(pcm.length).toBe(160);
  });

  it('reset() reaches the engine, in order with the feeds around it', async () => {
    const e = fakeEngine();
    const w = loopbackWorker(async () => e.engine);
    const det = await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => w.port);
    const p = det.feed(new Float32Array(10));
    det.reset();
    await det.feed(new Float32Array(20));
    await p;
    expect(e.resets()).toBe(1);
    expect(w.posted.map((m) => m.type)).toEqual(['load', 'feed', 'reset', 'feed']);
  });

  it('rejects with the engine\'s own message (e.g. a missing word), unprefixed', async () => {
    const w = loopbackWorker(async () => { throw new Error('not in the wake-word dictionary: ZORBLAX'); });
    await expect(loadSherpaWakeDetector({ phrases: ['hey zorblax'] }, () => w.port))
      .rejects.toThrow(/^not in the wake-word dictionary: ZORBLAX$/);
  });

  it('a failed load is not cached: the next load asks the worker again', async () => {
    let calls = 0;
    const w = loopbackWorker(async () => {
      calls++;
      if (calls === 1) throw new Error('sherpa wake: model fetch failed');
      return fakeEngine().engine;
    });
    await expect(loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => w.port)).rejects.toThrow('model fetch failed');
    await expect(loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => w.port)).resolves.toBeDefined();
    expect(calls).toBe(2);
  });

  it('ONE worker per page: the same phrases share a detector, new phrases load on the same worker', async () => {
    const loads: string[][] = [];
    const w = loopbackWorker(async (phrases) => { loads.push([...phrases]); return fakeEngine().engine; });
    const create = vi.fn(() => w.port);
    const d1 = await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, create);
    const d2 = await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, create);
    await loadSherpaWakeDetector({ phrases: ['hey church'] }, create);
    expect(d1).toBe(d2);
    expect(create).toHaveBeenCalledTimes(1);
    expect(loads).toEqual([['hey jarvis'], ['hey church']]);
  });

  it('a crashed worker rejects pending and later feeds, and the next load starts a fresh worker', async () => {
    const w1 = loopbackWorker(async () => fakeEngine().engine);
    const det = await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => w1.port);
    w1.mute(); // the worker stops answering: the next feed is still pending when it dies
    const pending = det.feed(new Float32Array(10));
    w1.crash('wasm trap');
    await expect(pending).rejects.toThrow('sherpa wake: worker failed: wasm trap');
    await expect(det.feed(new Float32Array(10))).rejects.toThrow('sherpa wake: worker failed: wasm trap');
    expect(w1.terminatedCount()).toBe(1);

    const w2 = loopbackWorker(async () => fakeEngine().engine);
    const create2 = vi.fn(() => w2.port);
    await loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, create2);
    expect(create2).toHaveBeenCalledTimes(1);
  });

  it('a worker that fails to start rejects the load naming the worker', async () => {
    const w = loopbackWorker(async () => fakeEngine().engine);
    const port: SherpaWorkerPort = { ...w.port, postMessage: () => { queueMicrotask(() => port.onerror?.({ message: 'syntax error' } as ErrorEvent)); } };
    await expect(loadSherpaWakeDetector({ phrases: ['hey jarvis'] }, () => port))
      .rejects.toThrow('sherpa wake: worker failed: syntax error');
  });
});
