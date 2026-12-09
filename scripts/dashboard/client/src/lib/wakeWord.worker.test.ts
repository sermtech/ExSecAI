import { describe, it, expect, beforeEach } from 'vitest';
import {
  createWakeWordDetector,
  createWorkerStages,
  serveWakeWordStages,
  loadWakeWordDetector,
  __resetWakeWordWorkerForTests,
  type WakeWordStages,
  type WakeWorkerRequest,
  type WakeWorkerResponse,
  type WakeWorkerPort,
  type WakeWordModelUrls,
} from './wakeWord';

/**
 * The wake-word INFERENCE runs in a dedicated Web Worker so it does not share
 * the main thread's single-threaded onnxruntime instance with the Silero VAD
 * (measured 2026-10-09: sharing it dropped the VAD to ~0.79x realtime). These
 * tests drive the main-thread proxy (createWorkerStages) and the worker-side
 * host (serveWakeWordStages) through fake Workers -- no real Worker, no ONNX.
 */

const CHUNK = 1280;
const URLS: WakeWordModelUrls = { mel: '/m/mel.onnx', embedding: '/m/emb.onnx', heads: { w: '/m/wake.onnx' } };
const CONFIG = { heads: [{ id: 'w', threshold: 0.5 }], refractoryMs: 400, chunkSamples: CHUNK };

/** A fake Worker that records what is posted and lets the test answer by hand. */
function manualWorker() {
  const posted: { msg: WakeWorkerRequest; transfer: Transferable[] }[] = [];
  let terminated = 0;
  const port: WakeWorkerPort & { reply: (r: WakeWorkerResponse) => void; crash: (m: string) => void } = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown, transfer: Transferable[]) {
      posted.push({ msg: message as WakeWorkerRequest, transfer });
    },
    terminate() { terminated++; },
    reply(r) { port.onmessage?.({ data: r } as MessageEvent); },
    crash(m) { port.onerror?.({ message: m } as ErrorEvent); },
  };
  return { port, posted, terminatedCount: () => terminated };
}

/**
 * A fake Worker wired to the REAL worker-side host. Messages cross with
 * structuredClone + the transfer list, which genuinely detaches transferred
 * buffers -- so a sender that transferred an array it still needs breaks here
 * exactly as it would in a browser.
 */
function loopbackWorker(stages: WakeWordStages) {
  let terminated = 0;
  const main: WakeWorkerPort = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown, transfer: Transferable[]) {
      const cloned = structuredClone(message, { transfer }) as WakeWorkerRequest;
      queueMicrotask(() => host({ data: cloned } as MessageEvent<WakeWorkerRequest>));
    },
    terminate() { terminated++; },
  };
  const host = serveWakeWordStages(
    {
      postMessage(message: unknown, transfer: Transferable[]) {
        const cloned = structuredClone(message, { transfer }) as WakeWorkerResponse;
        queueMicrotask(() => main.onmessage?.({ data: cloned } as MessageEvent));
      },
    },
    async () => stages,
  );
  return { main, terminatedCount: () => terminated };
}

/** Deterministic stub stages that record every input (copied, so detaching cannot hide it). */
function recordingStages() {
  const seen = { mel: [] as number[][], embed: [] as number[][], wake: [] as number[][], x: [] as number[][] };
  let n = 0;
  let m = 0;
  const stages: WakeWordStages = {
    mel: async (a) => {
      seen.mel.push(Array.from(a));
      const out = new Float32Array(8 * 32);
      for (let i = 0; i < out.length; i++) out[i] = (a[i % a.length] / 32768) * 3 + (i % 7);
      return out;
    },
    embed: async (w) => {
      seen.embed.push(Array.from(w));
      const out = new Float32Array(96);
      for (let i = 0; i < 96; i++) out[i] = w[i * 3] * 0.01;
      return out;
    },
    heads: {
      w: async (f) => {
        seen.wake.push(Array.from(f));
        n++;
        // A recorded-looking score trace: low, a peak above threshold, low again.
        return new Float32Array([n % 9 === 4 ? 0.93 : 0.05 + (n % 5) * 0.06]);
      },
      // A second head with its own trace, peaking on different chunks (and on
      // some of the same ones, so "highest wins" is exercised).
      x: async (f) => {
        seen.x.push(Array.from(f));
        m++;
        return new Float32Array([m % 7 === 4 || m % 9 === 4 ? 0.88 : 0.02 * (m % 4)]);
      },
    },
  };
  return { stages, seen };
}

/** A recorded feature sequence: 40 feeds of varied length and content. */
function recordedFeeds(): Float32Array[] {
  const feeds: Float32Array[] = [];
  let seed = 7;
  for (let i = 0; i < 40; i++) {
    const len = [640, 1280, 1900, 2560, 300][i % 5];
    const a = new Float32Array(len);
    for (let j = 0; j < len; j++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      a[j] = (seed / 0x7fffffff) * 2 - 1;
    }
    feeds.push(a);
  }
  return feeds;
}

beforeEach(() => __resetWakeWordWorkerForTests());

describe('createWorkerStages -- the main-thread proxy', () => {
  it('posts a run request with a transferred COPY and resolves with the reply', async () => {
    const { port, posted } = manualWorker();
    const stages = createWorkerStages(port, ['w']);
    const input = new Float32Array([1, 2, 3]);

    const p = stages.mel(input);
    expect(posted).toHaveLength(1);
    const { msg, transfer } = posted[0];
    expect(msg.type).toBe('run');
    if (msg.type !== 'run') throw new Error('unreachable');
    expect(msg.stage).toBe('mel');
    expect(Array.from(msg.input)).toEqual([1, 2, 3]);
    // The posted buffer is transferred, and it is NOT the caller's buffer: the
    // detector keeps melFrames as rolling state and passes it straight to embed.
    expect(transfer).toEqual([msg.input.buffer]);
    expect(msg.input.buffer).not.toBe(input.buffer);

    port.reply({ type: 'result', id: msg.id, output: new Float32Array([9, 8]) });
    expect(Array.from(await p)).toEqual([9, 8]);
  });

  it('matches replies to requests by id, whatever order they arrive in', async () => {
    const { port, posted } = manualWorker();
    const stages = createWorkerStages(port, ['w']);
    const a = stages.mel(new Float32Array(1));
    const b = stages.embed(new Float32Array(2));
    const c = stages.heads.w(new Float32Array(3));
    const ids = posted.map((p) => (p.msg.type === 'run' ? p.msg.id : -1));
    expect(new Set(ids).size).toBe(3);

    port.reply({ type: 'result', id: ids[2], output: new Float32Array([3]) });
    port.reply({ type: 'result', id: ids[0], output: new Float32Array([1]) });
    port.reply({ type: 'result', id: ids[1], output: new Float32Array([2]) });
    expect(Array.from(await a)).toEqual([1]);
    expect(Array.from(await b)).toEqual([2]);
    expect(Array.from(await c)).toEqual([3]);
  });

  it('rejects a call whose stage failed in the worker, naming the stage', async () => {
    const { port, posted } = manualWorker();
    const stages = createWorkerStages(port, ['w']);
    const p = stages.embed(new Float32Array(4));
    const msg = posted[0].msg;
    if (msg.type !== 'run') throw new Error('unreachable');
    port.reply({ type: 'error', id: msg.id, message: 'bad dims' });
    await expect(p).rejects.toThrow(/embed.*bad dims/);
  });

  it('a worker crash rejects every pending call with its stage name, and later calls at once', async () => {
    const { port, terminatedCount } = manualWorker();
    const stages = createWorkerStages(port, ['w']);
    const m = stages.mel(new Float32Array(1));
    const w = stages.heads.w(new Float32Array(1));
    port.crash('wasm trap');
    await expect(m).rejects.toThrow(/mel.*wasm trap/);
    await expect(w).rejects.toThrow(/wake.*wasm trap/);
    await expect(stages.embed(new Float32Array(1))).rejects.toThrow(/embed.*wasm trap/);
    expect(terminatedCount()).toBe(1);
  });
});

describe('serveWakeWordStages -- the worker-side host', () => {
  it('answers a run with the stage output, transferred, and a stage error with its message', async () => {
    const replies: { msg: WakeWorkerResponse; transfer: Transferable[] }[] = [];
    const host = serveWakeWordStages(
      { postMessage: (m: unknown, t: Transferable[]) => { replies.push({ msg: m as WakeWorkerResponse, transfer: t }); } },
      async () => ({
        mel: async (a) => new Float32Array([a[0] * 2]),
        embed: async () => { throw new Error('embedding exploded'); },
        heads: { w: async () => new Float32Array([0.5]) },
      }),
    );
    host({ data: { type: 'load', urls: URLS } } as MessageEvent<WakeWorkerRequest>);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies[0].msg).toEqual({ type: 'loaded' });

    host({ data: { type: 'run', id: 1, stage: 'mel', input: new Float32Array([4]) } } as MessageEvent<WakeWorkerRequest>);
    host({ data: { type: 'run', id: 2, stage: 'embed', input: new Float32Array([4]) } } as MessageEvent<WakeWorkerRequest>);
    await new Promise((r) => setTimeout(r, 0));
    const r1 = replies.find((r) => r.msg.type === 'result');
    expect(r1?.msg).toMatchObject({ type: 'result', id: 1 });
    if (r1?.msg.type !== 'result') throw new Error('unreachable');
    expect(Array.from(r1.msg.output)).toEqual([8]);
    expect(r1.transfer).toEqual([r1.msg.output.buffer]);
    expect(replies.find((r) => r.msg.type === 'error')?.msg).toEqual({ type: 'error', id: 2, message: 'embedding exploded' });
  });

  it('reports a model load failure as load-error with the message', async () => {
    const replies: WakeWorkerResponse[] = [];
    const host = serveWakeWordStages(
      { postMessage: (m: unknown) => { replies.push(m as WakeWorkerResponse); } },
      async () => { throw new Error('wake word: embedding model failed to load: 404'); },
    );
    host({ data: { type: 'load', urls: URLS } } as MessageEvent<WakeWorkerRequest>);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies).toEqual([{ type: 'load-error', message: 'wake word: embedding model failed to load: 404' }]);
  });
});

describe('loadWakeWordDetector -- in a worker', () => {
  it('rejects the load, naming the worker, when the worker fails to start', async () => {
    const { port } = manualWorker();
    const load = loadWakeWordDetector(URLS, CONFIG, () => port);
    port.crash('Failed to fetch module script');
    await expect(load).rejects.toThrow(/wake word: worker.*Failed to fetch module script/);
  });

  it('rejects the load with the worker\'s own message when a model fails to load', async () => {
    const { port, posted, terminatedCount } = manualWorker();
    const load = loadWakeWordDetector(URLS, CONFIG, () => port);
    expect(posted[0].msg).toEqual({ type: 'load', urls: URLS });
    port.reply({ type: 'load-error', message: 'wake word: mel model failed to load: 404' });
    await expect(load).rejects.toThrow('wake word: mel model failed to load: 404');
    expect(terminatedCount()).toBe(1);
  });

  it('shares ONE worker across detectors (a threshold rebuild must not leak a worker)', async () => {
    let created = 0;
    const { stages } = recordingStages();
    const factory = () => { created++; return loopbackWorker(stages).main; };
    await loadWakeWordDetector(URLS, CONFIG, factory);
    await loadWakeWordDetector(URLS, { ...CONFIG, heads: [{ id: 'w', threshold: 0.8 }] }, factory);
    expect(created).toBe(1);
  });

  it('starts a fresh worker after a failed load', async () => {
    const workers = [manualWorker(), manualWorker()];
    let i = 0;
    const factory = () => workers[i++].port;
    const first = loadWakeWordDetector(URLS, CONFIG, factory);
    workers[0].port.crash('boom');
    await expect(first).rejects.toThrow(/boom/);
    const second = loadWakeWordDetector(URLS, CONFIG, factory);
    workers[1].port.reply({ type: 'loaded' });
    await expect(second).resolves.toBeDefined();
    expect(i).toBe(2);
  });

  it('starts a fresh worker when the shared one crashes after loading', async () => {
    const workers = [manualWorker(), manualWorker()];
    let i = 0;
    const factory = () => workers[i++].port;
    const first = loadWakeWordDetector(URLS, CONFIG, factory);
    workers[0].port.reply({ type: 'loaded' });
    await first;
    workers[0].port.crash('worker OOM');
    const second = loadWakeWordDetector(URLS, CONFIG, factory);
    expect(i).toBe(2);
    workers[1].port.reply({ type: 'loaded' });
    await expect(second).resolves.toBeDefined();
  });

  it('a detector on worker stages behaves identically to one on main-thread stages', async () => {
    const direct = recordingStages();
    const viaWorker = recordingStages();
    const a = createWakeWordDetector(direct.stages, CONFIG);
    const b = await loadWakeWordDetector(URLS, CONFIG, () => loopbackWorker(viaWorker.stages).main);

    const ra = [];
    const rb = [];
    const feeds = recordedFeeds();
    for (let i = 0; i < feeds.length; i++) {
      if (i === 25) { a.reset(); b.reset(); }
      // Feed b a copy: a and b must see equal input, and nothing may be detached.
      ra.push(await a.feed(feeds[i]));
      rb.push(await b.feed(feeds[i].slice()));
    }
    expect(rb).toEqual(ra);
    expect(ra.some((r) => r.fired)).toBe(true);
    expect(viaWorker.seen).toEqual(direct.seen);
  });
});

describe('several wake heads in the worker', () => {
  const HEADS: WakeWordModelUrls = { mel: '/m/mel.onnx', embedding: '/m/emb.onnx', heads: { w: '/m/wake.onnx', x: '/m/x.onnx' } };
  const HEADS_CONFIG = { heads: [{ id: 'w', threshold: 0.5 }, { id: 'x', threshold: 0.5 }], refractoryMs: 400, chunkSamples: CHUNK };

  it("a run for a head carries the stage 'wake' and the head id", async () => {
    const { port, posted } = manualWorker();
    const stages = createWorkerStages(port, ['w', 'x']);
    expect(Object.keys(stages.heads)).toEqual(['w', 'x']);
    const p = stages.heads.x(new Float32Array([1]));
    const msg = posted[0].msg;
    expect(msg).toMatchObject({ type: 'run', stage: 'wake', head: 'x' });
    if (msg.type !== 'run') throw new Error('unreachable');
    port.reply({ type: 'result', id: msg.id, output: new Float32Array([0.7]) });
    expect(Array.from(await p)).toEqual([expect.closeTo(0.7, 5)]);
  });

  it('a head failing in the worker rejects naming the head id', async () => {
    const { port, posted } = manualWorker();
    const stages = createWorkerStages(port, ['w', 'x']);
    const p = stages.heads.x(new Float32Array(1));
    const msg = posted[0].msg;
    if (msg.type !== 'run') throw new Error('unreachable');
    port.reply({ type: 'error', id: msg.id, message: 'bad dims' });
    await expect(p).rejects.toThrow(/wake head "x".*bad dims/);
  });

  it('the host runs the named head, and refuses an unknown head naming it', async () => {
    const replies: WakeWorkerResponse[] = [];
    const host = serveWakeWordStages(
      { postMessage: (m: unknown) => { replies.push(m as WakeWorkerResponse); } },
      async () => ({
        mel: async () => new Float32Array(1),
        embed: async () => new Float32Array(1),
        heads: { w: async () => new Float32Array([0.1]), x: async () => new Float32Array([0.9]) },
      }),
    );
    host({ data: { type: 'load', urls: HEADS } } as MessageEvent<WakeWorkerRequest>);
    await new Promise((r) => setTimeout(r, 0));
    host({ data: { type: 'run', id: 1, stage: 'wake', head: 'x', input: new Float32Array(1) } } as MessageEvent<WakeWorkerRequest>);
    host({ data: { type: 'run', id: 2, stage: 'wake', head: 'ghost', input: new Float32Array(1) } } as MessageEvent<WakeWorkerRequest>);
    await new Promise((r) => setTimeout(r, 0));
    const r1 = replies.find((r) => r.type === 'result');
    if (r1?.type !== 'result') throw new Error('no result');
    expect(r1.id).toBe(1);
    expect(r1.output[0]).toBeCloseTo(0.9, 5);
    const e2 = replies.find((r) => r.type === 'error');
    expect(e2).toMatchObject({ type: 'error', id: 2 });
    if (e2?.type !== 'error') throw new Error('no error');
    expect(e2.message).toMatch(/ghost/);
  });

  it('the load request carries the head URL map', () => {
    const { port, posted } = manualWorker();
    void loadWakeWordDetector(HEADS, HEADS_CONFIG, () => port);
    expect(posted[0].msg).toEqual({ type: 'load', urls: HEADS });
  });

  it('a failed head load rejects with the worker message naming the head', async () => {
    const { port } = manualWorker();
    const load = loadWakeWordDetector(HEADS, HEADS_CONFIG, () => port);
    port.reply({ type: 'load-error', message: 'wake word: wake head "x" model failed to load (/m/x.onnx): 404' });
    await expect(load).rejects.toThrow(/wake head "x"/);
  });

  it('a different head URL set loads a fresh worker; the same set in another order shares one', async () => {
    let created = 0;
    const { stages } = recordingStages();
    const factory = () => { created++; return loopbackWorker(stages).main; };
    await loadWakeWordDetector(HEADS, HEADS_CONFIG, factory);
    await loadWakeWordDetector(
      { mel: HEADS.mel, embedding: HEADS.embedding, heads: { x: '/m/x.onnx', w: '/m/wake.onnx' } }, HEADS_CONFIG, factory);
    expect(created).toBe(1);
    await loadWakeWordDetector(URLS, CONFIG, factory);
    expect(created).toBe(2);
    await loadWakeWordDetector(
      { ...HEADS, heads: { w: '/m/wake.onnx', x: '/m/x-v2.onnx' } }, HEADS_CONFIG, factory);
    expect(created).toBe(3);
  });

  it('a two-head detector on worker stages behaves identically to one on main-thread stages', async () => {
    const direct = recordingStages();
    const viaWorker = recordingStages();
    const a = createWakeWordDetector(direct.stages, HEADS_CONFIG);
    const b = await loadWakeWordDetector(HEADS, HEADS_CONFIG, () => loopbackWorker(viaWorker.stages).main);
    const ra = [];
    const rb = [];
    const feeds = recordedFeeds();
    for (let i = 0; i < feeds.length; i++) {
      if (i === 25) { a.reset(); b.reset(); }
      ra.push(await a.feed(feeds[i]));
      rb.push(await b.feed(feeds[i].slice()));
    }
    expect(rb).toEqual(ra);
    const firedHeads = new Set(ra.filter((r) => r.fired).map((r) => r.head));
    expect(firedHeads).toEqual(new Set(['w', 'x']));
    expect(viaWorker.seen).toEqual(direct.seen);
  });
});
