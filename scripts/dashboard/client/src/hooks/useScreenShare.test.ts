// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useScreenShare, type ShareSource, type UseScreenShare } from './useScreenShare';

/** A fake track that records whether it was stopped and can end itself. */
function fakeTrack(settings: Record<string, unknown> = {}) {
  const listeners: Record<string, (() => void)[]> = {};
  return {
    stopped: false,
    kind: 'video',
    getSettings: () => settings,
    stop() { this.stopped = true; },
    addEventListener(ev: string, fn: () => void) { (listeners[ev] ||= []).push(fn); },
    fire(ev: string) { for (const fn of listeners[ev] || []) fn(); },
  };
}

function fakeStream(track: ReturnType<typeof fakeTrack> | null) {
  const tracks = track ? [track] : [];
  return { getTracks: () => tracks, getVideoTracks: () => tracks } as unknown as MediaStream;
}

let displayTrack: ReturnType<typeof fakeTrack>;
let cameraTrack: ReturnType<typeof fakeTrack>;
let getDisplayMedia: ReturnType<typeof vi.fn>;
let getUserMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  displayTrack = fakeTrack({ displaySurface: 'monitor' });
  cameraTrack = fakeTrack({});
  getDisplayMedia = vi.fn(async () => fakeStream(displayTrack));
  getUserMedia = vi.fn(async () => fakeStream(cameraTrack));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getDisplayMedia, getUserMedia },
  });
  // jsdom has no video pipeline; the hook only needs play() to resolve and a
  // non-zero videoWidth for sampling, both of which the sampling tests stub.
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true, value: vi.fn(async () => {}),
  });
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const noop = () => {};

/**
 * start(), with the act()/await pair every ordinary call site needs. The two
 * race tests below deliberately do NOT use this: they have to hold the picker
 * promise open across a second call, so they drive start() by hand.
 */
async function startShare(
  result: { current: UseScreenShare },
  source: ShareSource = 'screen',
) {
  await act(async () => { await result.current.start(source); });
}

describe('useScreenShare', () => {
  it('screen sharing goes through getDisplayMedia, camera through getUserMedia', async () => {
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));

    await startShare(result);
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(result.current.source).toBe('screen');
    // The only thing the browser will admit about what was picked.
    expect(result.current.displaySurface).toBe('monitor');

    act(() => result.current.stop());
    await startShare(result, 'camera');
    // The rear lens: this is the phone path, and the only one that reaches a
    // mobile user at all, since getDisplayMedia has no mobile support anywhere.
    expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment' } });
    expect(result.current.source).toBe('camera');
  });

  it('never asks for audio -- the microphone rides the existing PCM16 path', async () => {
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));
    await startShare(result);
    // System audio via getDisplayMedia is Chrome/Edge desktop only, and Firefox
    // and Safari resolve with zero audio tracks and NO error, so asking would
    // mean silently believing we had audio we do not have.
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true });
  });

  it('stops the tracks, so the camera light goes out', async () => {
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));
    await startShare(result);
    act(() => result.current.stop());
    expect(displayTrack.stopped).toBe(true);
    expect(result.current.active).toBe(false);
  });

  it('notices the browser\'s own Stop sharing bar', async () => {
    // Chrome ends the stream out of band; a UI that only listens to its own
    // button goes on claiming it is sharing after the share is over.
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));
    await startShare(result);
    expect(result.current.active).toBe(true);
    act(() => displayTrack.fire('ended'));
    expect(result.current.active).toBe(false);
  });

  it('a cancelled picker is reported, not thrown, and leaves nothing running', async () => {
    getDisplayMedia.mockRejectedValueOnce(new Error('Permission denied'));
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));
    await startShare(result);
    expect(result.current.error).toMatch(/Permission denied/);
    expect(result.current.active).toBe(false);
  });

  it('a share with no video track fails loudly and releases the stream', async () => {
    getDisplayMedia.mockResolvedValueOnce(fakeStream(null));
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));
    await startShare(result);
    expect(result.current.error).toMatch(/no video/i);
    expect(result.current.active).toBe(false);
  });

  it('unmounting stops the share', async () => {
    const { result, unmount } = renderHook(() => useScreenShare({ onFrame: noop }));
    await startShare(result);
    unmount();
    expect(displayTrack.stopped).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// MODE MUST GATE SENDING, not just proactive firing.
//
// The share page tells the person "Nothing from the screen is sent" for `off`
// and "never on its own" for `on-ask`. Both were false: mode was consulted only
// when deciding whether to fire an unprompted turn, so every changed frame was
// transmitted in every mode. A promise made in the UI about where someone's
// screen goes is the one thing here that must not be approximate.
// ---------------------------------------------------------------------------

/**
 * The stubbed video's side, in pixels. Under the 1280 long edge, so the hook
 * samples the frame at this size too and the buffer below must match it.
 */
const STUB_SIDE = 64;

/** Give the hook a video whose frames jsdom will not otherwise provide. */
function stubVideoPipeline() {
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, value: STUB_SIDE });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, value: STUB_SIDE });
  let n = 0;
  const pixelCount = STUB_SIDE * STUB_SIDE;
  const ctx = {
    drawImage: () => {},
    // A different picture every call, so "changed" is always true and the only
    // thing that can stop a send is the mode.
    getImageData: () => {
      n++;
      const px = new Uint8ClampedArray(pixelCount * 4);
      for (let i = 0; i < pixelCount; i++) {
        const v = (i * 7 + n * 97) % 256;
        px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255;
      }
      return { data: px };
    },
  };
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ctx });
  Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
    configurable: true, value: () => 'data:image/jpeg;base64,AAAA',
  });
}

describe('mode gates transmission', () => {
  beforeEach(stubVideoPipeline);

  it('off sends NOTHING, however much the screen changes', async () => {
    const onFrame = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame, mode: 'off' }));
    await startShare(result);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(onFrame).not.toHaveBeenCalled();
    expect(result.current.sentCount).toBe(0);
  });

  it('on-ask sends nothing on its own, and everything when asked', async () => {
    const onFrame = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame, mode: 'on-ask' }));
    await startShare(result);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(onFrame).not.toHaveBeenCalled();

    // The utterance is the ask. Only now does anything leave the machine.
    act(() => { result.current.flushBuffered(); });
    expect(onFrame).toHaveBeenCalled();
  });

  it('proactive sends changed frames as they happen', async () => {
    const onFrame = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame, mode: 'proactive' }));
    await startShare(result);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(onFrame).toHaveBeenCalled();
  });
});

describe('start() races', () => {
  it('a second start while the picker is still open is REFUSED, not raced', async () => {
    // Both buttons stay clickable while the first picker is open, because
    // `active` is still false. Racing them overwrote streamRef and left the
    // first stream's tracks running with nothing able to reach them, so the
    // second call is simply refused instead.
    let releaseFirst: (s: MediaStream) => void = () => {};
    getDisplayMedia.mockImplementationOnce(() => new Promise((res) => { releaseFirst = res; }));
    const { result } = renderHook(() => useScreenShare({ onFrame: noop }));

    let firstStart!: Promise<void>;
    act(() => { firstStart = result.current.start('screen'); });
    await startShare(result, 'camera');
    expect(getUserMedia).not.toHaveBeenCalled();

    await act(async () => { releaseFirst(fakeStream(displayTrack)); await firstStart; });
    expect(result.current.source).toBe('screen');

    act(() => result.current.stop());
    expect(displayTrack.stopped).toBe(true);
    expect(cameraTrack.stopped).toBe(false);   // never acquired, so nothing leaked
  });

  it('unmounting while the picker is open still releases the stream', async () => {
    let release: (s: MediaStream) => void = () => {};
    getDisplayMedia.mockImplementationOnce(() => new Promise((res) => { release = res; }));
    const { result, unmount } = renderHook(() => useScreenShare({ onFrame: noop }));

    let pending!: Promise<void>;
    act(() => { pending = result.current.start('screen'); });
    unmount();                                    // cleanup runs with no stream yet
    await act(async () => { release(fakeStream(displayTrack)); await pending; });

    // Nothing can call stop() any more, so the hook has to refuse to wire up a
    // share whose owner is gone.
    expect(displayTrack.stopped).toBe(true);
  });
});

it('honours a mode change made DURING an active share', async () => {
  // The whole reason the sampling loop reads through a ref: setInterval is
  // installed once per share, so a closure over render-time props would freeze
  // `mode` at whatever it was when sharing started. Someone switching to
  // "Do not look" mid-share would go on transmitting.
  //
  // Found because blanking the mirror entirely still passed every other test.
  stubVideoPipeline();
  const onFrame = vi.fn();
  const { result, rerender } = renderHook(
    ({ mode }) => useScreenShare({ onFrame, mode }),
    { initialProps: { mode: 'proactive' as const } },
  );
  await act(async () => { await result.current.start('screen'); });
  await act(async () => { vi.advanceTimersByTime(2000); });
  expect(onFrame).toHaveBeenCalled();

  rerender({ mode: 'off' as unknown as 'proactive' });
  onFrame.mockClear();
  await act(async () => { vi.advanceTimersByTime(5000); });
  expect(onFrame).not.toHaveBeenCalled();
});

describe('the proactive floor is configurable', () => {
  beforeEach(stubVideoPipeline);

  it('honours proactiveFloorMs instead of the 20s live-assist default', async () => {
    // The chat surface needs MINUTES, not seconds: a declined interjection
    // still costs a FULL model turn on the shared session, measured at 43-58s
    // on this machine's local vision model. At the 20s default the model would
    // be permanently busy answering questions nobody asked.
    const onProactive = vi.fn();
    const { result } = renderHook(() => useScreenShare({
      onFrame: noop, onProactive, mode: 'proactive', proactiveFloorMs: 120000,
    }));
    await startShare(result);

    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(onProactive).toHaveBeenCalledTimes(1);   // the first is always allowed

    // Well past the 20s default, nowhere near 120s.
    await act(async () => { vi.advanceTimersByTime(30000); });
    expect(onProactive).toHaveBeenCalledTimes(1);

    await act(async () => { vi.advanceTimersByTime(95000); });
    expect(onProactive).toHaveBeenCalledTimes(2);
  });
});

describe('a frame with no picture in it is not sent', () => {
  /** Stub the pipeline so every sampled frame is empty. */
  function stubBlankPipeline() {
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, value: STUB_SIDE });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, value: STUB_SIDE });
    const ctx = {
      drawImage: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(STUB_SIDE * STUB_SIDE * 4) }),
    };
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ctx });
    Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
      configurable: true, value: () => 'data:image/jpeg;base64,AAAA',
    });
  }

  it('a blank frame is never delivered, however many ticks pass', async () => {
    // A capture surface can hand back nothing for the first ticks after it
    // starts. Sending that would have the model answer about a black rectangle
    // -- and in on-ask mode it would sit in the hold, so the NEXT message the
    // person sent would carry it.
    stubBlankPipeline();
    const onFrame = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame, mode: 'proactive' }));
    await startShare(result);
    await act(async () => { vi.advanceTimersByTime(10000); });

    expect(onFrame).not.toHaveBeenCalled();
    expect(result.current.sentCount).toBe(0);
  });

  it('a blank frame does not fire a proactive turn either', async () => {
    stubBlankPipeline();
    const onProactive = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame: noop, onProactive, mode: 'proactive' }));
    await startShare(result);
    await act(async () => { vi.advanceTimersByTime(10000); });
    expect(onProactive).not.toHaveBeenCalled();
  });

  it('a real frame still goes through', async () => {
    // The guard must not swallow ordinary frames -- stubVideoPipeline paints a
    // different picture every call.
    stubVideoPipeline();
    const onFrame = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame, mode: 'proactive' }));
    await startShare(result);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(onFrame).toHaveBeenCalled();
  });
});

describe('a screen that goes black invalidates the hold', () => {
  it('on-ask does not ship PRE-BLACK frames after the screen goes blank', async () => {
    // The case this exists for: an app crashes to a black window, and the
    // person asks "why did my screen just go black?". Without this, the hold
    // still contains the last frames from BEFORE it went black, and the model
    // describes a screen that is no longer there as if it were current.
    stubVideoPipeline();
    const onFrame = vi.fn();
    const { result } = renderHook(() => useScreenShare({ onFrame, mode: 'on-ask' }));
    await startShare(result);
    // Real frames accumulate in the hold. DELIBERATELY NOT FLUSHED: an earlier
    // version of this test drained the hold here, so it was empty either way
    // and the assertion below held no matter what the code did.
    await act(async () => { vi.advanceTimersByTime(3000); });

    // Now the screen goes black -- an app crash, the thing a person then asks
    // about -- while the pre-black frames are still held.
    const blank = { drawImage: () => {}, getImageData: () => ({ data: new Uint8ClampedArray(64 * 64 * 4) }) };
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => blank });
    await act(async () => { vi.advanceTimersByTime(3000); });

    act(() => { result.current.flushBuffered(); });
    expect(onFrame).not.toHaveBeenCalled();
  });
});
