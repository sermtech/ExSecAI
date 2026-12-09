// @vitest-environment jsdom
/**
 * Tests for two VAD reliability fixes (feat/voice-reliability-phase0):
 *
 * F8 -- the ONNX process queue no longer swallows errors with a bare
 * `.catch(() => {})`, and a watchdog resets the queue + surfaces an error
 * if a queued call never settles (a hung ONNX process()).
 *
 * F9 -- VAD init failure is surfaced (rethrown, not just console.error'd)
 * and the push-to-talk / "VAD not ready" fallback buffer is capped so it
 * cannot grow without bound.
 *
 * The real `@ricky0123/vad-web` FrameProcessor is used unmocked (it is pure
 * logic with no ONNX dependency). Only the ONNX leaf (`onnxruntime-web`) and
 * `fetch` (model file download) are mocked, so `useVad`'s own model-loading
 * code (loadSileroModel) runs for real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

// ---------------------------------------------------------------------------
// Controllable fake onnxruntime-web mock
// ---------------------------------------------------------------------------

// Mutable per-test hook so each test can control what session.run() does
// (resolve normally / reject / hang forever) without re-mocking the module.
let runImpl: (feeds: Record<string, unknown>) => Promise<unknown>;

vi.mock('onnxruntime-web', () => {
  class FakeTensor {
    type: string;
    data: unknown;
    dims: number[];
    constructor(type: string, data: unknown, dims: number[]) {
      this.type = type;
      this.data = data;
      this.dims = dims;
    }
  }
  return {
    Tensor: FakeTensor,
    // The real namespace exposes env.wasm; lib/ortRuntime.ts configures it
    // (single-threaded + self-hosted wasmPaths) on load, so the fake must carry
    // it too or every consumer blows up before reaching the session.
    env: { wasm: { numThreads: 0, proxy: true, simd: true, wasmPaths: undefined as unknown } },
    InferenceSession: {
      create: vi.fn(async () => ({
        run: (feeds: Record<string, unknown>) => runImpl(feeds),
        release: vi.fn(async () => {}),
      })),
    },
  };
});

function mockFetchOk() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(8),
    })),
  );
}

function mockFetchFail() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) })),
  );
}

// A "speech-positive" ONNX output so FrameProcessor emits SpeechRealStart
// quickly, useful for proving the queue is alive after a reset.
function speechOutput() {
  return { output: { data: new Float32Array([0.95]) }, stateN: { data: new Float32Array(256) } };
}
function silenceOutput() {
  return { output: { data: new Float32Array([0.01]) }, stateN: { data: new Float32Array(256) } };
}

// Import fresh each test so the module-level `cachedModel`/`modelLoadPromise`
// singleton in useVad.ts does not leak state across tests.
async function importFreshUseVad() {
  vi.resetModules();
  return await import('./useVad');
}

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 512; // matches FRAME_SAMPLES_V5 in useVad.ts

function makeOptions(onSpeechSegment: (a: Float32Array) => void, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    vadMode: 'auto' as const,
    vadSensitivity: 50,
    silenceAfterSpeechMs: 600,
    onSpeechSegment,
    ...overrides,
  };
}

beforeEach(() => {
  runImpl = async () => silenceOutput();
  mockFetchOk();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// F9(b): fallback buffer cap (pure logic path, no ONNX init needed)
// ---------------------------------------------------------------------------

describe('F9 -- push-to-talk / fallback buffer cap', () => {
  it('caps the "VAD not ready" fallback buffer so it cannot grow without bound', async () => {
    const { useVad, PTT_FALLBACK_MAX_SAMPLES } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    // Never call init() -- frameProcessorRef.current stays null, so every
    // feedAudio call takes the "VAD not ready" fallback path.
    const oneSecond = new Float32Array(SAMPLE_RATE).fill(0.1);
    // Feed far more than the cap (400s of audio against a 300s/5min cap).
    for (let i = 0; i < 400; i++) {
      act(() => result.current.feedAudio(oneSecond));
    }

    await act(async () => {
      await result.current.flush();
    });

    expect(onSpeechSegment).toHaveBeenCalledTimes(1);
    const emitted = onSpeechSegment.mock.calls[0][0] as Float32Array;
    expect(emitted.length).toBeLessThanOrEqual(PTT_FALLBACK_MAX_SAMPLES);
    // Sanity: the cap actually kicked in (we fed strictly more than the cap).
    expect(emitted.length).toBeLessThan(400 * SAMPLE_RATE);
  });

  it('keeps the most recent audio when dropping old chunks (not the oldest)', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    // First chunk is all 1s (should be dropped), later chunks are all 2s
    // (should survive -- they are the most recent audio).
    const oldChunk = new Float32Array(SAMPLE_RATE * 60).fill(1); // 60s
    act(() => result.current.feedAudio(oldChunk));
    const freshChunk = new Float32Array(SAMPLE_RATE * 60).fill(2); // 60s
    for (let i = 0; i < 5; i++) {
      act(() => result.current.feedAudio(freshChunk)); // 5 * 60s = 300s, at the cap
    }

    await act(async () => {
      await result.current.flush();
    });

    const emitted = onSpeechSegment.mock.calls[0][0] as Float32Array;
    // The old (value=1) chunk should have been dropped once the cap kicked in.
    expect(Array.from(emitted)).not.toContain(1);
    expect(emitted[0]).toBe(2);
  });

  it('does not cap ordinary short push-to-talk recordings', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() =>
      useVad(makeOptions(onSpeechSegment, { vadMode: 'push-to-talk' })),
    );

    const chunk = new Float32Array(SAMPLE_RATE * 3).fill(0.5); // 3s
    act(() => result.current.feedAudio(chunk));

    await act(async () => {
      await result.current.flush();
    });

    expect(onSpeechSegment).toHaveBeenCalledTimes(1);
    expect((onSpeechSegment.mock.calls[0][0] as Float32Array).length).toBe(SAMPLE_RATE * 3);
  });
});

// ---------------------------------------------------------------------------
// F9(a): init() failure is surfaced, not silently swallowed
// ---------------------------------------------------------------------------

describe('F9 -- init() failure surfacing', () => {
  it('rethrows and sets error state when the model fetch fails', async () => {
    mockFetchFail();
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    await act(async () => {
      await expect(result.current.init()).rejects.toThrow();
    });

    expect(result.current.error).toBeTruthy();
    expect(result.current.isReady).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('isReady/isLoading are reactive state, not frozen refs -- consumer re-renders on ready', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    expect(result.current.isReady).toBe(false);
    await act(async () => {
      await result.current.init();
    });
    expect(result.current.isReady).toBe(true);
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// F8: ONNX queue error surfacing + watchdog
// ---------------------------------------------------------------------------

describe('F8 -- ONNX process queue error surfacing + watchdog', () => {
  it('surfaces an error (does not silently swallow) when session.run() rejects', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    await act(async () => {
      await result.current.init();
    });
    expect(result.current.isReady).toBe(true);

    runImpl = async () => {
      throw new Error('boom: onnx session died');
    };

    const frame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    await act(async () => {
      result.current.feedAudio(frame);
      // Let the queued microtask chain settle.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.error).toContain('boom: onnx session died');
    });
  });

  it('recovers after a rejection -- the queue is reset, not permanently wedged', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const onSpeechStart = vi.fn();
    const { result } = renderHook(() =>
      useVad(makeOptions(onSpeechSegment, { onSpeechStart })),
    );

    await act(async () => {
      await result.current.init();
    });

    // First frame: session.run() rejects.
    runImpl = async () => {
      throw new Error('transient failure');
    };
    const badFrame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    await act(async () => {
      result.current.feedAudio(badFrame);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.error).toBeTruthy());

    // Subsequent frames: session.run() now succeeds and indicates speech.
    // SpeechRealStart only fires after minSpeechMs (250ms) of continuous
    // speech frames (~8 frames at 32ms each), so feed enough to cross that.
    runImpl = async () => speechOutput();
    const goodFrame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        result.current.feedAudio(goodFrame);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    // If the queue were still wedged behind the rejected promise, this
    // event would never fire.
    expect(onSpeechStart).toHaveBeenCalled();
  });

  it('watchdog: resets the queue and surfaces an error if process() hangs forever', async () => {
    vi.useFakeTimers();
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    await act(async () => {
      await result.current.init();
    });
    expect(result.current.isReady).toBe(true);

    // session.run() never resolves or rejects -- simulates a hung ONNX call.
    runImpl = () => new Promise(() => {});

    const hungFrame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    act(() => {
      result.current.feedAudio(hungFrame);
    });

    // Before the watchdog window elapses, no error yet.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.error).toBeNull();

    // Advance past the 10s watchdog window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });

    expect(result.current.error).toBeTruthy();
    expect(result.current.error).toMatch(/stalled/i);
  });

  it('flush() does not hang forever even if the process queue is permanently stuck', async () => {
    vi.useFakeTimers();
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    await act(async () => {
      await result.current.init();
    });

    runImpl = () => new Promise(() => {}); // hang forever
    const hungFrame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    act(() => {
      result.current.feedAudio(hungFrame);
    });

    let flushResolved = false;
    const flushPromise = result.current.flush().then(() => {
      flushResolved = true;
    });

    // flush() must not resolve before its own bounded race window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(flushResolved).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
      await flushPromise;
    });
    expect(flushResolved).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Per-turn frame stats wiring (takeFrameStats). The accumulation logic itself
// is tested in lib/vadFrameStats.test.ts; these prove the hook feeds it from
// the real FrameProcessor's events and the fallback path.
// ---------------------------------------------------------------------------

describe('takeFrameStats -- per-turn VAD frame statistics wiring', () => {
  it('counts processed frames, max score, and the continuous run (real FrameProcessor)', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    await act(async () => {
      await result.current.init();
    });

    // 3 speech frames (0.95, above the sensitivity-50 threshold of 0.5), then
    // one silence frame that breaks the run.
    const frame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    runImpl = async () => speechOutput();
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        result.current.feedAudio(frame);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    runImpl = async () => silenceOutput();
    await act(async () => {
      result.current.feedAudio(frame);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const stats = result.current.takeFrameStats();
    expect(stats.framesEnqueued).toBe(4);
    expect(stats.framesProcessed).toBe(4);
    expect(stats.maxScore).toBeCloseTo(0.95);
    expect(stats.longestRunMs).toBe(3 * 32); // 3 frames at 32ms each
    expect(stats.fallbackChunks).toBe(0);

    // Read-and-reset: a second take reports a fresh turn.
    expect(result.current.takeFrameStats().framesProcessed).toBe(0);
  });

  it('counts a VADMisfire -- speech shorter than minSpeechMs', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    await act(async () => {
      await result.current.init();
    });

    // 2 speech frames (64ms) is under minSpeechMs (250ms), so ending the
    // segment discards it as a misfire rather than emitting SpeechEnd.
    runImpl = async () => speechOutput();
    const frame = new Float32Array(FRAME_SAMPLES).fill(0.1);
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        result.current.feedAudio(frame);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    await act(async () => {
      await result.current.flush();
    });

    const stats = result.current.takeFrameStats();
    expect(stats.misfires).toBe(1);
    expect(onSpeechSegment).not.toHaveBeenCalled();
  });

  it('counts audio fed with no frame processor as fallback chunks', async () => {
    const { useVad } = await importFreshUseVad();
    const onSpeechSegment = vi.fn();
    const { result } = renderHook(() => useVad(makeOptions(onSpeechSegment)));

    // Never init() -- frameProcessorRef stays null, the silent ptt fallback.
    const chunk = new Float32Array(FRAME_SAMPLES).fill(0.1);
    act(() => result.current.feedAudio(chunk));
    act(() => result.current.feedAudio(chunk));

    const stats = result.current.takeFrameStats();
    expect(stats.fallbackChunks).toBe(2);
    expect(stats.framesEnqueued).toBe(0);
    expect(stats.framesProcessed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Realtime guard: stale-frame skipping and dropBacklog (2026-10-09). Inference
// slower than audio left 4-8 s of frames queued at turn close.
// ---------------------------------------------------------------------------

describe('stale-frame skipping and dropBacklog', () => {
  const frame = new Float32Array(FRAME_SAMPLES).fill(0.1);

  it('skips frames older than VAD_MAX_LAG_MS, counts them, and catches up', async () => {
    vi.useFakeTimers();
    const { useVad, VAD_MAX_LAG_MS } = await importFreshUseVad();
    expect(VAD_MAX_LAG_MS).toBe(300);
    const { result } = renderHook(() => useVad(makeOptions(vi.fn())));
    await act(async () => {
      await result.current.init();
    });

    // A slow model: 100 ms per frame, 20 frames arriving at once.
    runImpl = () => new Promise((resolve) => setTimeout(() => resolve(silenceOutput()), 100));
    act(() => {
      for (let i = 0; i < 20; i++) result.current.feedAudio(frame);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    const stats = result.current.takeFrameStats();
    expect(stats.framesEnqueued).toBe(20);
    expect(stats.skipped).toBeGreaterThanOrEqual(10);
    expect(stats.framesProcessed).toBeGreaterThanOrEqual(1);
    expect(stats.framesProcessed + stats.skipped).toBe(20);

    // Caught up: a fresh frame processes instead of waiting behind a backlog.
    act(() => result.current.feedAudio(frame));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    const after = result.current.takeFrameStats();
    expect(after.framesProcessed).toBe(1);
    expect(after.skipped).toBe(0);
  });

  it('dropBacklog makes queued frames skip, resets Silero state, and new frames process', async () => {
    const { useVad } = await importFreshUseVad();
    const { result } = renderHook(() => useVad(makeOptions(vi.fn())));
    await act(async () => {
      await result.current.init();
    });

    const seenStates: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    runImpl = async (feeds) => {
      calls += 1;
      seenStates.push((feeds.state as { data: Float32Array }).data[0]);
      if (calls === 1) await gate;
      return { output: { data: new Float32Array([0.01]) }, stateN: { data: new Float32Array([7]) } };
    };

    // Frame 1 is in flight (blocked); frames 2-5 sit behind it.
    act(() => {
      for (let i = 0; i < 5; i++) result.current.feedAudio(frame);
    });
    await waitFor(() => expect(calls).toBe(1)); // frame 1 is truly in flight
    act(() => result.current.dropBacklog());
    await act(async () => {
      release();
      await gate;
    });
    const total = { fed: 0, done: 0, skipped: 0 };
    await waitFor(() => {
      const s = result.current.takeFrameStats(); // read-and-reset: accumulate
      total.fed += s.framesEnqueued;
      total.done += s.framesProcessed;
      total.skipped += s.skipped;
      expect(total).toEqual({ fed: 5, done: 1, skipped: 4 });
    });
    expect(calls).toBe(1);

    // A frame fed after the drop is processed, with a freshly reset state.
    act(() => result.current.feedAudio(frame));
    await waitFor(() => expect(calls).toBe(2));
    expect(seenStates[1]).toBe(0);
    expect(result.current.error).toBeNull();
  });

  it('the F8 watchdog still fires on a genuinely hung call behind dropBacklog', async () => {
    vi.useFakeTimers();
    const { useVad } = await importFreshUseVad();
    const { result } = renderHook(() => useVad(makeOptions(vi.fn())));
    await act(async () => {
      await result.current.init();
    });

    runImpl = () => new Promise(() => {});
    act(() => {
      result.current.feedAudio(frame);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1); // frame 1 starts and hangs
    });
    act(() => {
      result.current.dropBacklog();
      result.current.feedAudio(frame);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11000);
    });
    expect(result.current.error).toMatch(/stalled/i);
  });
});
