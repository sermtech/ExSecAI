import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadWakeWordDetector,
  __resetWakeWordWorkerForTests,
  type WakeWorkerRequest,
  type WakeWorkerResponse,
  type WakeWorkerPort,
  type WakeWordModelUrls,
} from './wakeWord';

/**
 * Each distinct HEAD SET loads its own wake worker (one onnxruntime instance
 * with mel, embedding and every head). Rebinding a word on or off changes the
 * set, so an owner who rebinds many times in one tab must not accumulate a
 * worker per change: a SUPERSEDED worker is terminated once it has no call in
 * flight, and a later call on it rejects with a named error rather than hanging.
 */

const CHUNK = 1280;
const setOf = (...ids: string[]): WakeWordModelUrls => ({
  mel: '/m/mel.onnx', embedding: '/m/emb.onnx',
  heads: Object.fromEntries(ids.map((id) => [id, `/m/${id}.onnx`])),
});
const configOf = (...ids: string[]) => ({
  heads: ids.map((id) => ({ id, threshold: 0.5 })), refractoryMs: 400, chunkSamples: CHUNK,
});

function manualWorker() {
  const posted: WakeWorkerRequest[] = [];
  let terminated = 0;
  const port: WakeWorkerPort & { reply: (r: WakeWorkerResponse) => void } = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) { posted.push(message as WakeWorkerRequest); },
    terminate() { terminated++; },
    reply(r) { port.onmessage?.({ data: r } as MessageEvent); },
  };
  return { port, posted, terminatedCount: () => terminated };
}

/** Load `ids` on a fresh manual worker and answer its load. */
async function loadOn(w: ReturnType<typeof manualWorker>, ...ids: string[]) {
  const load = loadWakeWordDetector(setOf(...ids), configOf(...ids), () => w.port);
  w.port.reply({ type: 'loaded' });
  return load;
}

beforeEach(() => __resetWakeWordWorkerForTests());

describe('a superseded wake worker is retired', () => {
  it('an idle worker is terminated as soon as a different head set has loaded', async () => {
    const a = manualWorker();
    const b = manualWorker();
    await loadOn(a, 'hey_jarvis');
    const pending = loadWakeWordDetector(setOf('hey_jarvis', 'hey_phoenix'), configOf('hey_jarvis', 'hey_phoenix'), () => b.port);
    // Not before the new set is ready: a failed load must leave the old one working.
    expect(a.terminatedCount()).toBe(0);
    b.port.reply({ type: 'loaded' });
    await pending;
    expect(a.terminatedCount()).toBe(1);
    expect(b.terminatedCount()).toBe(0);
  });

  it('a failed load of the new set leaves the old worker alive', async () => {
    const a = manualWorker();
    const b = manualWorker();
    await loadOn(a, 'hey_jarvis');
    const pending = loadWakeWordDetector(setOf('hey_phoenix'), configOf('hey_phoenix'), () => b.port);
    b.port.reply({ type: 'load-error', message: 'wake word: wake head "hey_phoenix" model failed to load' });
    await expect(pending).rejects.toThrow(/hey_phoenix/);
    expect(a.terminatedCount()).toBe(0);
  });

  it('a call in flight finishes first, THEN the worker is terminated; a later call rejects naming why', async () => {
    const a = manualWorker();
    const b = manualWorker();
    const old = await loadOn(a, 'hey_jarvis');
    // Start a feed on the old detector: its first stage (mel) is now in flight.
    const feeding = old.feed(new Float32Array(CHUNK));
    await Promise.resolve();
    const mel = a.posted.find((m) => m.type === 'run');
    if (!mel || mel.type !== 'run') throw new Error('expected a mel run in flight');

    await loadOn(b, 'hey_phoenix');
    expect(a.terminatedCount()).toBe(0);           // still owes an answer

    a.port.reply({ type: 'result', id: mel.id, output: new Float32Array(32 * 5) });
    await expect(feeding).resolves.toMatchObject({ score: null, fired: false });
    expect(a.terminatedCount()).toBe(1);

    await expect(old.feed(new Float32Array(CHUNK))).rejects.toThrow(/retired/);
  });

  it('many rebinds in one tab leave exactly one live worker', async () => {
    const workers = Array.from({ length: 6 }, () => manualWorker());
    const sets = [['a'], ['a', 'b'], ['b'], ['a'], ['a', 'c'], ['c']];
    for (let i = 0; i < sets.length; i++) await loadOn(workers[i], ...sets[i]);
    const alive = workers.filter((w) => w.terminatedCount() === 0);
    expect(alive).toEqual([workers[5]]);
    for (const w of workers) expect(w.terminatedCount()).toBeLessThanOrEqual(1);
  });

  it('re-loading the CURRENT set shares its worker and retires nothing', async () => {
    const a = manualWorker();
    await loadOn(a, 'hey_jarvis');
    let created = 0;
    await loadWakeWordDetector(setOf('hey_jarvis'), { ...configOf('hey_jarvis'), heads: [{ id: 'hey_jarvis', threshold: 0.8 }] },
      () => { created++; return manualWorker().port; });
    expect(created).toBe(0);
    expect(a.terminatedCount()).toBe(0);
  });
});
