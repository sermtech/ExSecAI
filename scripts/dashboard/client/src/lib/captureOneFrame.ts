/**
 * captureOneFrame -- take ONE screenshot through the browser's screen picker,
 * then end the share.
 *
 * This is the attach-a-screenshot path, not the live one. `useScreenShare`
 * holds a stream open and samples it on a timer; this opens the picker, grabs a
 * single frame and releases everything before it returns. Nothing here is
 * React, so a composer can call it from a click handler.
 *
 * THE INVARIANT, and the reason this is its own module rather than a few lines
 * in a component: the stream is released on EVERY exit. A leaked track leaves
 * Chrome's "Sharing your screen" bar up over an app that shows nothing sharing,
 * and the person has no way to connect the two -- worse than failing to
 * capture. Success, encode failure, a missing 2d context, a rejected play(), a
 * share with no video track: all release.
 *
 * The arithmetic (how big a frame should be) stays in `frame-capture.ts`, which
 * is deliberately DOM-free; this file owns only the capture.
 */
import { fitTo, isBlankFrame, DEFAULT_LONG_EDGE, DEFAULT_QUALITY } from './frame-capture';

export interface CapturedFrame {
  /** base64, with NO `data:` prefix -- the wire format the server decodes. */
  data: string;
  mimeType: string;
  width: number;
  height: number;
}

/**
 * Whether this device can capture a screen at all.
 *
 * No phone can: `getDisplayMedia` does not exist on mobile Safari or Android
 * Chrome, and over an insecure origin `navigator.mediaDevices` is ABSENT rather
 * than merely denied -- the same trap the location feature hit on the LAN
 * address. A button that opens a picker the platform will never show reads as
 * broken, so the caller hides it rather than letting it fail.
 */
export function canCaptureScreen(): boolean {
  return typeof navigator?.mediaDevices?.getDisplayMedia === 'function';
}

/**
 * How many times to redraw when the capture surface hands back nothing.
 *
 * Three is enough for the observed fault -- one screenshot works, the next is
 * blank -- where the surface is a frame or two behind rather than broken. More
 * would just delay an honest refusal.
 */
const BLANK_RETRIES = 3;

/** Gap between redraws. About a frame at 60Hz, plus room for a slow compositor. */
const BLANK_RETRY_MS = 120;

/**
 * Wait until the video has actually PAINTED something.
 *
 * `play()` resolving only means playback started. `requestVideoFrameCallback`
 * fires when a frame has genuinely been presented, which is the difference
 * between drawing a screen and drawing a blank rectangle. It is Chrome-only, so
 * a browser without it falls back to one animation frame plus a short settle --
 * the retry loop below is what makes that fallback safe rather than hopeful.
 */
function waitForPaintedFrame(video: HTMLVideoElement): Promise<void> {
  const rvfc = (video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
  }).requestVideoFrameCallback;

  if (typeof rvfc === 'function') {
    return new Promise((resolve) => {
      // Bounded: a surface that never presents must not hang the button. The
      // blank check afterwards is what catches that case and says so.
      const timer = setTimeout(resolve, 1000);
      rvfc.call(video, () => { clearTimeout(timer); resolve(); });
    });
  }
  return new Promise((resolve) => setTimeout(resolve, BLANK_RETRY_MS));
}

export interface CaptureOneFrameOptions {
  longEdge?: number;
  quality?: number;
  mimeType?: string;
}

/**
 * Open the screen picker, capture one frame, and stop sharing.
 *
 * @throws whatever the picker throws -- including the user simply cancelling
 *   it, which is not a fault and is left to the caller to present.
 */
export async function captureOneFrame({
  longEdge = DEFAULT_LONG_EDGE,
  quality = DEFAULT_QUALITY,
  mimeType = 'image/jpeg',
}: CaptureOneFrameOptions = {}): Promise<CapturedFrame> {
  // A cancelled picker rejects here, before there is any stream to release.
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });

  // Every path below this line goes through the finally, which is the whole
  // point of the try starting here rather than after the checks.
  try {
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('That share produced no video.');

    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();

    await waitForPaintedFrame(video);

    const { width, height } = fitTo(video.videoWidth, video.videoHeight, longEdge);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser would not give a 2d canvas, so the screen cannot be encoded.');

    // DRAW, THEN LOOK. A capture surface can hand back an empty frame for the
    // first tick or two after it starts -- reported from real use as "one
    // screenshot works, the next is blank" -- and a blank frame encodes and
    // sends exactly like a real one. Attaching it is the worst outcome
    // available: the model answers confidently about a black rectangle and
    // nothing tells the person that is what it saw.
    let blank = true;
    for (let attempt = 0; attempt <= BLANK_RETRIES && blank; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, BLANK_RETRY_MS));
      ctx.drawImage(video, 0, 0, width, height);
      blank = isBlankFrame(ctx.getImageData(0, 0, width, height).data);
    }
    if (blank) {
      throw new Error(
        'The screen capture came back blank. Try again, and if it keeps happening pick a '
        + 'different window or share the whole screen.',
      );
    }

    const dataUrl = canvas.toDataURL(mimeType, quality);
    const comma = dataUrl.indexOf(',');
    // Sending the `data:` prefix through would not be rejected downstream -- it
    // would be decoded as part of the image and fail as a corrupt picture,
    // which is a much harder thing to diagnose than an error here.
    if (comma < 0) throw new Error('The screen could not be encoded.');

    return { data: dataUrl.slice(comma + 1), mimeType, width, height };
  } finally {
    for (const t of stream.getTracks()) t.stop();
  }
}
