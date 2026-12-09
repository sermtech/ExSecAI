// @vitest-environment jsdom
/**
 * useAudioSession -- the microphone leaf. First tests for it, added because two
 * real defects live here and neither was reachable from the capture hook's suite
 * (which mocks this module out entirely):
 *
 *  - opening the mic had no in-flight guard, so a second press during a slow
 *    open built a SECOND MediaStream and AudioContext and orphaned the first;
 *    after a handful of presses Chrome's per-page AudioContext limit is hit and
 *    voice is dead until reload.
 *  - a suspended AudioContext delivers NO audio frames, yet every setup step
 *    succeeds, so the UI showed a live red microphone that captured silence
 *    forever with no error. (Reachable on iOS, where a context can be created
 *    suspended or 'interrupted'.)
 *
 * jsdom has no WebAudio, so the fakes below are the smallest thing that lets the
 * real hook run: getUserMedia, AudioContext + audioWorklet, AudioWorkletNode.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useAudioSession } from './useAudioSession';

type Gate = { promise: Promise<void>; release: () => void };

let gumCalls = 0;
let gumGate: Gate | null = null;
/** Holds `audioWorklet.addModule` open. The SECOND await in an open, and a
 *  different teardown window from the permission prompt: by then the stream and
 *  the context are installed in refs. */
let workletGate: Gate | null = null;

function openGate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((r) => { release = r; });
  return { promise, release };
}

function openWorkletGate() {
  workletGate = openGate();
  return workletGate;
}
let contextsCreated = 0;
/** State every fake AudioContext reports; 'suspended' models the iOS case. */
let contextState: 'running' | 'suspended' = 'running';

function openGumGate() {
  gumGate = openGate();
  return gumGate;
}

/** The most recently constructed context, so a test can suspend it under the
 *  hook (what iOS does mid-turn) and read back whether resume was attempted. */
let lastContext: FakeAudioContext | null = null;

class FakeAudioContext {
  sampleRate = 16000;
  state = contextState;
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => { if (workletGate) await workletGate.promise; }) };
  constructor() { contextsCreated++; }
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
  createGain() { return { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 0 } }; }
  /** Counted rather than spied: a vi.fn arrow here captures `this` from the
   *  class field, which the repo's lint rules refuse. */
  resumeCalls = 0;
  async resume() { this.resumeCalls++; this.state = 'running'; }
  async suspend() { this.state = 'suspended'; }
  async close() { }
}

class FakeAudioWorkletNode {
  port = { postMessage: vi.fn(), onmessage: null as ((e: MessageEvent) => void) | null };
  connect = vi.fn();
  disconnect = vi.fn();
}

let lastWorkletNode: FakeAudioWorkletNode | null = null;

/** Constructor shim that records the context, so a test can suspend it under the
 *  hook. Same trick as makeWorkletNode below -- a constructor returning an
 *  object hands that object back to `new`. */
function makeAudioContext() {
  lastContext = new FakeAudioContext();
  return lastContext;
}

/** Constructor shim that records the node, so a test can reach its port. */
function makeWorkletNode() {
  lastWorkletNode = new FakeAudioWorkletNode();
  return lastWorkletNode;
}

/** Push one audio frame through the hook's real port handler. */
function deliverFrame() {
  lastWorkletNode?.port.onmessage?.(
    { data: { type: 'audio', buffer: new Float32Array(128).buffer } } as MessageEvent,
  );
}

function fakeStream() {
  const track = {
    stop: vi.fn(), kind: 'audio', enabled: true,
    // Assigned by the hook; the DEVICE-drop tests fire it. Spec note the tests
    // rely on: our own track.stop() does NOT fire 'ended' -- only an external
    // ending (device unplugged, OS revoke, another app taking it) does.
    onended: null as (() => void) | null,
  };
  return { getAudioTracks: () => [track], getTracks: () => [track], _track: track };
}

let lastStream: ReturnType<typeof fakeStream>;
/** Errors the NEXT getUserMedia calls reject with, one per call, in order. Empty
 *  means grant. The re-acquire tests script a device that is gone for a while. */
let gumFailures: Error[] = [];
/** The constraints of every getUserMedia call, so a re-open can be held to the
 *  SAME ones the session opened with. */
let gumConstraints: MediaStreamConstraints[] = [];

beforeEach(() => {
  gumCalls = 0;
  gumGate = null;
  gumFailures = [];
  gumConstraints = [];
  workletGate = null;
  contextsCreated = 0;
  contextState = 'running';
  lastContext = null;
  lastWorkletNode = null;
  vi.stubGlobal('AudioContext', makeAudioContext);
  vi.stubGlobal('AudioWorkletNode', makeWorkletNode);
  vi.stubGlobal('navigator', {
    ...navigator,
    mediaDevices: {
      getUserMedia: async (constraints: MediaStreamConstraints) => {
        gumCalls++;
        gumConstraints.push(constraints);
        if (gumGate) await gumGate.promise;
        const failure = gumFailures.shift();
        if (failure) throw failure;
        lastStream = fakeStream();
        return lastStream;
      },
    },
  });
});

afterEach(() => {
  // Unmount every hook so its destroySession runs: a leaked session would hold
  // module-scoped mic liveness across tests and poison the liveness suite.
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(onError = vi.fn()) {
  const onAudioData = vi.fn();
  const view = renderHook(() => useAudioSession({
    preRecordingBufferMs: 500,
    noiseSuppression: true,
    echoCancellation: true,
    autoGainControl: true,
    onAudioData,
    onError,
  }));
  return { view, onError, onAudioData };
}

describe('opening the microphone is not re-entrant', () => {
  it('a second open during a slow one reuses it instead of building a second context', async () => {
    // The 15s watchdog in the capture hook invites exactly this: the user gets an
    // error, presses again, and the first attempt is still in flight.
    const gate = openGumGate();
    const { view } = mount();

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => { first = view.result.current.initSession(); });
    act(() => { second = view.result.current.initSession(); });

    await act(async () => { gate.release(); await Promise.all([first, second]); });

    expect(gumCalls).toBe(1);
    expect(contextsCreated).toBe(1);
  });

  it('still opens normally on a later press once the first attempt finished', async () => {
    const { view } = mount();
    await act(async () => { await view.result.current.initSession(); });
    expect(contextsCreated).toBe(1);
    // Already active: a repeat open is a no-op, not a second context.
    await act(async () => { await view.result.current.initSession(); });
    expect(contextsCreated).toBe(1);
  });
});

describe('publishing mic liveness', () => {
  // The signal the SSE stream provider consults before pausing a hidden tab.
  // The remote wake disarm travels ONLY on that stream, so a session that held
  // the mic without publishing would sever its own kill switch (the measured
  // 2026-08-27 deferred-disarm incident; see lib/micLiveness.ts).
  it('is live exactly while the session is, and released on destroy', async () => {
    const { isMicLive } = await import('../lib/micLiveness');
    const { view } = mount();
    expect(isMicLive()).toBe(false);
    await act(async () => { await view.result.current.initSession(); });
    expect(isMicLive()).toBe(true);
    act(() => { view.result.current.destroySession(); });
    expect(isMicLive()).toBe(false);
    // Double destroy must not corrupt the count for anyone else's session.
    act(() => { view.result.current.destroySession(); });
    expect(isMicLive()).toBe(false);
  });

  it('never goes live when the destroy landed mid-open', async () => {
    const { isMicLive } = await import('../lib/micLiveness');
    const gate = openGumGate();
    const { view } = mount();
    let open!: Promise<void>;
    act(() => { open = view.result.current.initSession(); });
    act(() => { view.result.current.destroySession(); });
    await act(async () => { gate.release(); await open; });
    expect(isMicLive()).toBe(false);
  });
});

describe('handing the microphone back', () => {
  it('stops a stream that arrives AFTER the session was destroyed', async () => {
    // Switching the wake agent off during the permission prompt is exactly this
    // window, and the prompt is unbounded. The assignment lands after
    // destroySession has cleared the refs, so nothing can ever reach those tracks
    // again: the browser shows a live microphone for the life of the page.
    const gate = openGumGate();
    const { view } = mount();

    let open!: Promise<void>;
    act(() => { open = view.result.current.initSession(); });
    act(() => { view.result.current.destroySession(); });
    await act(async () => { gate.release(); await open; });

    expect(lastStream._track.stop).toHaveBeenCalledTimes(1);
    expect(view.result.current.isSessionActive).toBe(false);
  });

  it('does not come up ACTIVE when the destroy landed mid-build', async () => {
    // The second window: getUserMedia has answered and the context is installed,
    // but the worklet module is still loading. Without a check here the session
    // reports itself active a moment after being destroyed -- a live mic with no
    // owner, which no consumer will ever stop.
    const gate = openWorkletGate();
    const { view } = mount();

    let open!: Promise<void>;
    act(() => { open = view.result.current.initSession(); });
    await act(async () => { await Promise.resolve(); });  // into addModule
    act(() => { view.result.current.destroySession(); });
    await act(async () => { gate.release(); await open; });

    expect(view.result.current.isSessionActive).toBe(false);
    expect(lastStream._track.stop).toHaveBeenCalled();
    expect(lastWorkletNode?.disconnect).toHaveBeenCalled();
  });

  it('opens a fresh one on the next start', async () => {
    // The other half of releasing on off: turning the agent back on must build a
    // new stream rather than find a dead session and do nothing.
    const { view } = mount();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.destroySession(); });
    expect(lastStream._track.stop).toHaveBeenCalledTimes(1);

    await act(async () => { await view.result.current.initSession(); });
    expect(gumCalls).toBe(2);
    expect(contextsCreated).toBe(2);
    expect(view.result.current.isSessionActive).toBe(true);
  });
});

describe('a microphone that opens but delivers nothing', () => {
  it('reports an error instead of showing a live mic that captures silence', async () => {
    // Every setup step succeeds on a suspended context; only the absence of
    // frames reveals it. Measured in real Chrome: 0 frames in 3 seconds.
    vi.useFakeTimers();
    contextState = 'suspended';
    const { view, onError } = mount();

    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    expect(onError).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).toMatch(/no audio/i);
  });

  it('stays quiet once frames are actually arriving', async () => {
    vi.useFakeTimers();
    const { view, onError } = mount();

    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    act(() => { deliverFrame(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not complain after the user stops recording', async () => {
    vi.useFakeTimers();
    contextState = 'suspended';
    const { view, onError } = mount();

    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    act(() => { view.result.current.stopRecording(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('a microphone the BROWSER drops mid-session', () => {
  // The no-audio watchdog above only guards the OPEN: once the first frame
  // arrives it is disarmed for good, so a track that DIES later -- Bluetooth
  // profile switch during long TTS playback, another app taking the device,
  // an OS privacy revoke -- used to leave a ZOMBIE session: pill green, state
  // armed, zero frames reaching the detector. Owner case 2026-08-28: five
  // "hey jarvis" into a dead microphone with nothing in the trace.
  //
  // Since 2026-10-08 the drop is RE-OPENED before it is reported: over Remote
  // Desktop the forwarded microphone blips, the browser reports the track
  // ENDED, and routing that straight to onError switched the wake agent off
  // for a device that was back a moment later (spec
  // docs/plans/2026-10-08-tts-priority-lazy-cues-mic-reacquire.md).
  function mountWithReacquire() {
    const onError = vi.fn();
    const onMicDropped = vi.fn();
    const onMicReconnected = vi.fn();
    const view = renderHook(() => useAudioSession({
      preRecordingBufferMs: 500,
      noiseSuppression: true,
      echoCancellation: true,
      autoGainControl: true,
      onAudioData: vi.fn(),
      onError,
      onMicDropped,
      onMicReconnected,
    }));
    return { view, onError, onMicDropped, onMicReconnected };
  }

  const deviceGone = () => new DOMException('Could not start audio source', 'NotReadableError');

  it('re-opens the microphone with the SAME constraints and keeps the session', async () => {
    vi.useFakeTimers();
    const { view, onError, onMicDropped, onMicReconnected } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });
    const dropped = lastStream;
    expect(gumCalls).toBe(1);

    act(() => { dropped._track.onended?.(); });
    // The turn is abandoned at once -- its audio is gone -- but nothing is
    // reported as an error and nothing is re-opened before the first backoff.
    expect(onMicDropped).toHaveBeenCalledTimes(1);
    expect(gumCalls).toBe(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(500); });

    expect(gumCalls).toBe(2);
    expect(gumConstraints[1]).toEqual(gumConstraints[0]);
    expect(onMicReconnected).toHaveBeenCalledTimes(1);
    expect(onMicReconnected.mock.calls[0][0]).toEqual({ attempt: 1 });
    expect(onError).not.toHaveBeenCalled();
    expect(view.result.current.isSessionActive).toBe(true);
    // The new track is watched too, so a SECOND drop is also survived.
    expect(lastStream).not.toBe(dropped);
    expect(typeof lastStream._track.onended).toBe('function');
  });

  it('backs off 0.5 s, 1.5 s and 3 s, and succeeds on the third attempt', async () => {
    vi.useFakeTimers();
    const { view, onError, onMicReconnected } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });
    gumFailures = [deviceGone(), deviceGone()];

    act(() => { lastStream._track.onended?.(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(499); });
    expect(gumCalls).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(gumCalls).toBe(2);                                   // attempt 1 fails

    await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
    expect(gumCalls).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(gumCalls).toBe(3);                                   // attempt 2 fails

    await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
    expect(gumCalls).toBe(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(gumCalls).toBe(4);                                   // attempt 3 succeeds

    expect(onMicReconnected).toHaveBeenCalledTimes(1);
    expect(onMicReconnected.mock.calls[0][0]).toEqual({ attempt: 3 });
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports the drop through the error surface only after all three attempts fail', async () => {
    vi.useFakeTimers();
    const { view, onError, onMicReconnected } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });
    gumFailures = [deviceGone(), deviceGone(), deviceGone()];

    act(() => { lastStream._track.onended?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(onError).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });

    expect(gumCalls).toBe(4);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).toMatch(/microphone.*(ended|dropped)/i);
    expect(onMicReconnected).not.toHaveBeenCalled();

    // And it stops there: no fourth attempt.
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(gumCalls).toBe(4);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('never retries a REVOKED permission', async () => {
    vi.useFakeTimers();
    const { view, onError, onMicReconnected } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });
    gumFailures = [new DOMException('Permission denied', 'NotAllowedError')];

    act(() => { lastStream._track.onended?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });

    expect(gumCalls).toBe(2);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).toMatch(/denied/i);
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(gumCalls).toBe(2);
    expect(onMicReconnected).not.toHaveBeenCalled();
  });

  it('a destroy during the backoff cancels the re-open', async () => {
    vi.useFakeTimers();
    const { view, onError, onMicReconnected } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });

    act(() => { lastStream._track.onended?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    act(() => { view.result.current.destroySession(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });

    expect(gumCalls).toBe(1);
    expect(onError).not.toHaveBeenCalled();
    expect(onMicReconnected).not.toHaveBeenCalled();
  });

  it('stops a stream the re-open is handed AFTER the session was destroyed', async () => {
    vi.useFakeTimers();
    const { view, onError, onMicReconnected } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });

    act(() => { lastStream._track.onended?.(); });
    const gate = openGumGate();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(gumCalls).toBe(2);                     // in flight, held at the gate
    act(() => { view.result.current.destroySession(); });
    await act(async () => { gate.release(); await vi.advanceTimersByTimeAsync(0); });

    expect(lastStream._track.stop).toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onMicReconnected).not.toHaveBeenCalled();
    expect(view.result.current.isSessionActive).toBe(false);
  });

  it('says nothing when the ending is our OWN teardown', async () => {
    // destroySession stops the tracks itself; a late 'ended' from a stream we
    // already abandoned is not news, and reporting it would put an error chip
    // over a microphone the user just switched off on purpose.
    vi.useFakeTimers();
    const { view, onError, onMicDropped } = mountWithReacquire();
    await act(async () => { await view.result.current.initSession(); });
    const track = lastStream._track;

    act(() => { view.result.current.destroySession(); });
    act(() => { track.onended?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });

    expect(onError).not.toHaveBeenCalled();
    expect(onMicDropped).not.toHaveBeenCalled();
    expect(gumCalls).toBe(1);
  });
});

describe('a microphone that goes quiet MID-TURN', () => {
  /**
   * The third failure shape, and the one neither guard above can see: the track
   * is alive, the session is active, and the AudioContext stops pumping. iOS
   * does this whenever another audio session interrupts -- our own TTS, a call,
   * a screen lock -- and it is not an 'ended' track, so the drop handler never
   * runs; and the no-audio watchdog was disarmed for good by the turn's first
   * frame, so nothing is left watching.
   *
   * Measured on the owner's iPhone, CONFIG/phoenix-diag.log 2026-09-11
   * 17:37:39Z through 17:38:06Z: phase "capturing", audioState "suspended",
   * framesTotal frozen at 78 and framesDelta 0 for 27 seconds, then the socket
   * died and the server finalized 76 characters. He heard the beep, spoke, and
   * the app recorded nothing while showing a live microphone.
   */
  function mountWithStall() {
    const onError = vi.fn();
    const onAudioStall = vi.fn();
    const onAudioData = vi.fn();
    const view = renderHook(() => useAudioSession({
      preRecordingBufferMs: 500,
      noiseSuppression: true,
      echoCancellation: true,
      autoGainControl: true,
      onAudioData,
      onError,
      onAudioStall,
    }));
    return { view, onError, onAudioStall };
  }

  it('reports the stall instead of letting the user talk into nothing', async () => {
    vi.useFakeTimers();
    const { view, onAudioStall } = mountWithStall();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });

    // Frames flow normally for a while -- this is what disarms the OPEN
    // watchdog and leaves today's session unguarded.
    for (let i = 0; i < 10; i++) {
      act(() => { deliverFrame(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    }
    expect(onAudioStall).not.toHaveBeenCalled();

    // ...and then they stop.
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(onAudioStall).toHaveBeenCalledTimes(1);
  });

  it('tries to resume the context it found suspended', async () => {
    vi.useFakeTimers();
    const { view } = mountWithStall();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    act(() => { deliverFrame(); });

    // What iOS actually does: the context goes quiet under us mid-turn.
    lastContext!.state = 'suspended';
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(lastContext!.resumeCalls).toBeGreaterThan(0);
  });

  it('fires once per stall, not once per check', async () => {
    // The recorded outage ran 27 seconds. A per-tick callback would put 54
    // error chips and 54 cues on top of one fault.
    vi.useFakeTimers();
    const { view, onAudioStall } = mountWithStall();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    act(() => { deliverFrame(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });

    expect(onAudioStall).toHaveBeenCalledTimes(1);
  });

  it('arms again once frames come back, so a second stall is still reported', async () => {
    vi.useFakeTimers();
    const { view, onAudioStall } = mountWithStall();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    act(() => { deliverFrame(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(onAudioStall).toHaveBeenCalledTimes(1);

    act(() => { deliverFrame(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(onAudioStall).toHaveBeenCalledTimes(2);
  });

  it('says nothing while the microphone is merely not recording', async () => {
    // Between turns there is no forwarding and therefore no frames, which is
    // the normal state of an armed wake agent -- not a fault.
    vi.useFakeTimers();
    const { view, onAudioStall } = mountWithStall();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });
    act(() => { deliverFrame(); });
    act(() => { view.result.current.stopRecording(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });

    expect(onAudioStall).not.toHaveBeenCalled();
  });

  it('does not fire before the OPEN watchdog has had its say', async () => {
    // A turn that never produced a first frame is already reported, loudly, by
    // the 3 s no-audio watchdog. Two reports for one fault is one too many.
    vi.useFakeTimers();
    contextState = 'suspended';
    const { view, onError, onAudioStall } = mountWithStall();
    await act(async () => { await view.result.current.initSession(); });
    act(() => { view.result.current.startRecording(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onAudioStall).not.toHaveBeenCalled();
  });
});
