// @vitest-environment jsdom
/**
 * useTtsPlayback (Option B rebuild): playback is an AudioWorklet queue. These
 * tests verify the SESSION/stop semantics and that accepted chunks are fed to
 * the worklet -- the actual audio output (the worklet's realtime process loop)
 * is verified by reading + the drainSampleQueue mirror test in lib/pcm.test.ts,
 * and finally by the owner live (jsdom has no real AudioWorklet).
 *
 * Web Audio (AudioContext / AudioWorkletNode) is mocked below.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTtsPlayback } from './useTtsPlayback';

const createdNodes: FakeWorkletNode[] = [];

class FakePort {
  postMessage = vi.fn();
  onmessage: ((e: MessageEvent) => void) | null = null;
}
class FakeWorkletNode {
  port = new FakePort();
  connect = vi.fn();
  disconnect = vi.fn();
  constructor() { createdNodes.push(this); }
  writes() { return this.port.postMessage.mock.calls.filter((c) => c[0]?.type === 'write'); }
  clears() { return this.port.postMessage.mock.calls.filter((c) => c[0]?.type === 'clear'); }
}
class FakeGain {
  gain = { value: 1 };
  connect() {}
  disconnect() {}
}
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = 'running';
  currentTime = 0;
  sampleRate = 24000;
  destination = {};
  audioWorklet = { addModule: vi.fn(() => Promise.resolve()) };
  constructor() { FakeAudioContext.instances.push(this); }
  createGain() { return new FakeGain(); }
  // The ambient output tap (2026-08-20) hangs an AnalyserNode off the gain so
  // the surface can draw the voice you hear. Passive: nothing here is
  // connected onward, so it cannot affect what these tests measure.
  createAnalyser() {
    return {
      fftSize: 2048,
      smoothingTimeConstant: 0.2,
      getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0),
      connect: () => {},
      disconnect: () => {},
    };
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  suspend() { this.state = 'suspended'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
  addEventListener() {}
}

/** One PCM16 chunk (2 samples) for `sessionId`. */
function pcmChunk(sessionId: string, id: string) {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setInt16(0, 1000, true);
  new DataView(buf).setInt16(2, -1000, true);
  return { ttsSessionId: sessionId, chunkId: id, sequence: 1, audioBuffer: buf, sampleRate: 24000, durationMs: 10 };
}

/** Let the async addModule().then() (node creation + pending flush) settle. */
async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

beforeEach(() => {
  createdNodes.length = 0;
  FakeAudioContext.instances = [];
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
});

describe('useTtsPlayback session + stop semantics', () => {
  it('stop() signals the server with the active session id (so synthesizeStream aborts)', () => {
    const { result } = renderHook(() => useTtsPlayback(80));
    const stopSignal = vi.fn();
    act(() => {
      result.current.setStopSignalSender(stopSignal);
      result.current.beginSession('sess-1');
      result.current.stop();
    });
    expect(stopSignal).toHaveBeenCalledTimes(1);
    expect(stopSignal).toHaveBeenCalledWith('sess-1');
  });

  it('late chunks of a stopped session are dropped, not played', async () => {
    const { result } = renderHook(() => useTtsPlayback(80));
    act(() => {
      result.current.beginSession('sess-1');
      result.current.enqueuePcmChunk(pcmChunk('sess-1', 'c1'));
    });
    expect(result.current.isPlaying).toBe(true);

    act(() => { result.current.stop(); });
    expect(result.current.isPlaying).toBe(false);

    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    act(() => { result.current.enqueuePcmChunk(pcmChunk('sess-1', 'c2-late')); });

    expect(result.current.isPlaying).toBe(false);
    expect(result.current.getCurrentSessionId()).toBe(null);
    expect(result.current.isSessionStopped('sess-1')).toBe(true);
  });

  it('a fresh beginSession after stop re-arms playback', async () => {
    const { result } = renderHook(() => useTtsPlayback(80));
    act(() => {
      result.current.beginSession('sess-1');
      result.current.stop();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    act(() => {
      result.current.beginSession('sess-2');
      result.current.enqueuePcmChunk(pcmChunk('sess-2', 'c1'));
    });
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.getCurrentSessionId()).toBe('sess-2');
  });

  it('after Stop a NEW session plays even without an explicit beginSession (denylist, not accept-only-if-match)', () => {
    const { result } = renderHook(() => useTtsPlayback(80));
    act(() => {
      result.current.beginSession('sess-stopped');
      result.current.enqueuePcmChunk(pcmChunk('sess-stopped', 's1'));
      result.current.stop();
      // Fresh turn, fresh id; start signal handled elsewhere/lost. Must still play.
      result.current.enqueuePcmChunk(pcmChunk('sess-next', 'n1'));
    });
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.getCurrentSessionId()).toBe('sess-next');
    expect(result.current.isSessionStopped('sess-stopped')).toBe(true);
    expect(result.current.isSessionStopped('sess-next')).toBe(false);
  });
});

describe('useTtsPlayback feeds every accepted chunk to the worklet', () => {
  it('a multi-chunk stream posts one write per chunk to the playback worklet', async () => {
    const { result } = renderHook(() => useTtsPlayback(80));
    act(() => {
      result.current.beginSession('sess-long');
      for (let i = 0; i < 5; i++) result.current.enqueuePcmChunk(pcmChunk('sess-long', `c${i}`));
    });
    await settle();
    const node = createdNodes.at(-1)!;
    expect(node.writes().length).toBe(5);
    expect(result.current.isPlaying).toBe(true);
  });

  it('stop() clears the worklet queue', async () => {
    const { result } = renderHook(() => useTtsPlayback(80));
    act(() => {
      result.current.beginSession('sess-c');
      result.current.enqueuePcmChunk(pcmChunk('sess-c', 'c0'));
    });
    await settle();
    const node = createdNodes.at(-1)!;
    act(() => { result.current.stop(); });
    expect(node.clears().length).toBeGreaterThanOrEqual(1);
  });
});
