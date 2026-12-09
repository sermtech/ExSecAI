// @vitest-environment jsdom
/**
 * `captureOneFrame` -- one screenshot, then the share is over.
 *
 * The load-bearing property is NOT that it returns a picture; it is that the
 * screen-capture stream is always released. A one-off capture that leaks its
 * track leaves Chrome's "Sharing your screen" bar up over a UI that shows
 * nothing sharing, and the person has no way to connect the two. That is worse
 * than failing to capture at all, so every exit -- success, encode failure,
 * a stream with no video, a rejected play(), a cancelled picker -- has to stop
 * the tracks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { captureOneFrame, canCaptureScreen } from './captureOneFrame';

function fakeTrack() {
  return {
    stopped: false,
    kind: 'video',
    getSettings: () => ({ displaySurface: 'monitor' }),
    stop() { this.stopped = true; },
    addEventListener() {},
  };
}

function fakeStream(tracks: ReturnType<typeof fakeTrack>[]) {
  return { getTracks: () => tracks, getVideoTracks: () => tracks } as unknown as MediaStream;
}

const SIDE = 64;

/** RGBA for a frame with real structure -- half dark, half bright. */
function realPixels(n = 4096) {
  const px = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = i % 2 === 0 ? 10 : 230;
    px[i * 4] = v; px[i * 4 + 1] = v; px[i * 4 + 2] = v; px[i * 4 + 3] = 255;
  }
  return px;
}

/** RGBA for a frame with nothing in it. */
function blankPixels(n = 4096) {
  return new Uint8ClampedArray(n * 4);
}

/** What the stubbed canvas hands back; a test can swap it per draw. */
let pixels: () => Uint8ClampedArray = realPixels;
let track: ReturnType<typeof fakeTrack>;
let getDisplayMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  pixels = realPixels;
  track = fakeTrack();
  getDisplayMedia = vi.fn(async () => fakeStream([track]));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getDisplayMedia },
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true, value: vi.fn(async () => {}),
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, value: SIDE });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, value: SIDE });
  // A frame WITH structure by default, so the blank guard is quiet unless a
  // test asks for an empty one.
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ drawImage: () => {}, getImageData: () => ({ data: pixels() }) }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
    configurable: true, value: () => 'data:image/jpeg;base64,QUJD',
  });
});

afterEach(() => { vi.restoreAllMocks(); });

describe('captureOneFrame', () => {
  it('returns the encoded frame with the base64 payload only', async () => {
    const frame = await captureOneFrame();
    expect(frame.mimeType).toBe('image/jpeg');
    // No `data:image/jpeg;base64,` prefix: the server takes raw base64, and a
    // prefix that survives to the wire is decoded as garbage rather than
    // rejected, so it fails as a corrupt picture rather than as an error.
    expect(frame.data).toBe('QUJD');
  });

  it('STOPS THE TRACKS on the happy path -- one frame, not a live share', async () => {
    await captureOneFrame();
    expect(track.stopped).toBe(true);
  });

  it('stops the tracks even when the encode throws', async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
      configurable: true,
      value: () => { throw new Error('canvas is tainted'); },
    });
    await expect(captureOneFrame()).rejects.toThrow(/tainted/);
    expect(track.stopped).toBe(true);
  });

  it('stops the tracks when the canvas yields no 2d context', async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true, value: () => null,
    });
    await expect(captureOneFrame()).rejects.toThrow();
    expect(track.stopped).toBe(true);
  });

  it('stops the tracks when play() rejects', async () => {
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true, value: vi.fn(async () => { throw new Error('autoplay blocked'); }),
    });
    await expect(captureOneFrame()).rejects.toThrow(/autoplay blocked/);
    expect(track.stopped).toBe(true);
  });

  it('refuses a share that produced no video, and still releases it', async () => {
    const audioOnly = fakeTrack();
    getDisplayMedia.mockResolvedValue({
      getTracks: () => [audioOnly],
      getVideoTracks: () => [],
    } as unknown as MediaStream);
    await expect(captureOneFrame()).rejects.toThrow(/no video/i);
    expect(audioOnly.stopped).toBe(true);
  });

  it('propagates a cancelled picker as-is, with nothing to stop', async () => {
    // The user closing the picker is not a fault, and the caller decides how to
    // present it. There is no stream at all in this case.
    getDisplayMedia.mockRejectedValue(
      Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }),
    );
    await expect(captureOneFrame()).rejects.toThrow(/Permission denied/);
  });

  it('scales to the requested long edge and encodes at the requested quality', async () => {
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, value: 3200 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, value: 1800 });
    const toDataURL = vi.fn(() => 'data:image/jpeg;base64,QUJD');
    Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', { configurable: true, value: toDataURL });

    const frame = await captureOneFrame({ longEdge: 1280, quality: 0.7 });

    expect(toDataURL).toHaveBeenCalledWith('image/jpeg', 0.7);
    // 3200x1800 fitted to a 1280 long edge -> 1280x720.
    expect(frame.width).toBe(1280);
    expect(frame.height).toBe(720);
  });

  it('asks for the screen, not the camera', async () => {
    await captureOneFrame();
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
  });
});

describe('canCaptureScreen', () => {
  it('is true where getDisplayMedia exists', () => {
    expect(canCaptureScreen()).toBe(true);
  });

  it('is FALSE on a device with no screen-capture API at all', () => {
    // Every phone. The button must not render there: a control that opens a
    // picker the platform will never show is worse than an absent one, because
    // the person concludes the feature is broken rather than unavailable.
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: () => {} },
    });
    expect(canCaptureScreen()).toBe(false);
  });

  it('is FALSE when mediaDevices is missing entirely (insecure origin)', () => {
    // Over plain http the whole API is ABSENT, not merely denied -- the same
    // trap the location feature hit, where the LAN address served http and the
    // capability simply did not exist.
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    expect(canCaptureScreen()).toBe(false);
  });
});

describe('a frame with no picture in it', () => {
  it('RETRIES rather than returning the blank one', async () => {
    // `play()` resolving does not mean the compositor has delivered anything.
    // The first draw can be empty and the next one fine, which is exactly the
    // reported symptom: one screenshot works, the next is blank.
    let draws = 0;
    pixels = () => (++draws === 1 ? blankPixels() : realPixels());

    const frame = await captureOneFrame();
    expect(draws).toBeGreaterThan(1);
    expect(frame.data).toBe('QUJD');
  });

  it('REFUSES loudly when every attempt is blank', async () => {
    // Attaching a blank screenshot is the worst outcome available: the model
    // answers confidently about a black rectangle and the person has no way to
    // tell that is what happened.
    pixels = blankPixels;
    await expect(captureOneFrame()).rejects.toThrow(/blank|no picture/i);
  });

  it('still releases the stream when it refuses', async () => {
    pixels = blankPixels;
    await expect(captureOneFrame()).rejects.toThrow();
    expect(track.stopped).toBe(true);
  });

  it('does not retry a frame that is fine', async () => {
    let draws = 0;
    pixels = () => { draws++; return realPixels(); };
    await captureOneFrame();
    expect(draws).toBe(1);
  });
});

describe('waiting for a painted frame', () => {
  it('AWAITS requestVideoFrameCallback before drawing, where the browser has it', async () => {
    // This is the belt; the blank check is the braces. Without it the draw
    // happens the instant play() resolves, which is the moment a screen capture
    // is least likely to have presented anything.
    const order: string[] = [];
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value(cb: () => void) { order.push('rvfc'); setTimeout(cb, 0); return 1; },
    });
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: () => ({
        drawImage: () => { order.push('draw'); },
        getImageData: () => ({ data: realPixels() }),
      }),
    });

    await captureOneFrame();
    expect(order[0]).toBe('rvfc');
    expect(order).toContain('draw');
  });

  it('does not hang when the surface never presents a frame', async () => {
    // A capture that never paints must not wedge the button forever; the blank
    // check is what turns that into a message the person can act on.
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value() { /* never calls back */ return 1; },
    });
    pixels = realPixels;
    const frame = await captureOneFrame();
    expect(frame.data).toBe('QUJD');
  }, 15000);
});
