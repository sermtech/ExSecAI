/**
 * useScreenShare -- the DOM half of screen sharing.
 *
 * Owns the MediaStream, the sampling loop and the ring of recent frames. All
 * the arithmetic (sizing, hashing, whether a change is worth a turn) lives in
 * lib/frame-capture.ts, so this file is only the parts that need a browser.
 *
 * TWO SOURCES, one lane. `screen` is getDisplayMedia, desktop Chrome/Edge only
 * -- getDisplayMedia has no support on ANY mobile browser, so a phone cannot
 * share its screen at all. `camera` is getUserMedia with the rear lens, and is
 * the ONLY path that reaches someone on a phone: they point it at the thing
 * they are stuck on.
 *
 * Audio is deliberately not requested here. The microphone already rides the
 * existing PCM16 path, and system audio through getDisplayMedia is Chrome/Edge
 * desktop only -- Firefox and Safari resolve with zero audio tracks and no
 * error at all.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_LONG_EDGE, DEFAULT_QUALITY, fitTo, hashFrame, hasChanged, isBlankFrame,
  shouldFireProactive, type FrameHash, type ShareMode,
} from '../lib/frame-capture';

export type ShareSource = 'screen' | 'camera';

/** How many unsent frames `on-ask` keeps: the moment of the ask, and two before it. */
const HELD_FRAMES = 3;

export interface ScreenFrame {
  data: string;          // base64, no data: prefix
  mimeType: string;
  source: ShareSource;
  capturedAt: number;
}

export interface UseScreenShareOptions {
  /** Send one frame. The caller owns the socket. */
  onFrame: (frame: ScreenFrame) => void;
  /** A meaningful change happened and nothing is in the way -- ask for help. */
  onProactive?: () => void;
  /** Minimum gap between proactive turns. Defaults to PROACTIVE_FLOOR_MS (20s). */
  proactiveFloorMs?: number;
  /** True while the person is talking; suppresses proactive firing. */
  speaking?: boolean;
  /** True while a turn is running; suppresses proactive firing. */
  turnInFlight?: boolean;
  mode?: ShareMode;
  /** Sampling period. 1 fps is what Gemini Live and LiveKit both use for screens. */
  intervalMs?: number;
  longEdge?: number;
  quality?: number;
  mimeType?: string;
}

export interface UseScreenShare {
  active: boolean;
  source: ShareSource | null;
  /** What the browser admits about what was picked; undefined in Firefox. */
  displaySurface: string | null;
  error: string | null;
  sentCount: number;
  start: (source: ShareSource) => Promise<void>;
  stop: () => void;
  /**
   * Send the frames held back in `on-ask` mode. The utterance IS the ask, so
   * the caller invokes this when the person says something.
   */
  flushBuffered: () => void;
}

export function useScreenShare(opts: UseScreenShareOptions): UseScreenShare {
  const {
    onFrame, onProactive, speaking = false, turnInFlight = false,
    mode = 'proactive', intervalMs = 1000, proactiveFloorMs,
    longEdge = DEFAULT_LONG_EDGE, quality = DEFAULT_QUALITY, mimeType = 'image/jpeg',
  } = opts;

  const [active, setActive] = useState(false);
  const [source, setSource] = useState<ShareSource | null>(null);
  const [displaySurface, setDisplaySurface] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sentCount, setSentCount] = useState(0);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastHashRef = useRef<FrameHash | null>(null);
  const lastFireRef = useRef<number | null>(null);
  /** Frames captured but NOT sent, for `on-ask`. Never leaves the machine until asked. */
  const heldRef = useRef<ScreenFrame[]>([]);
  /** True between the start() call and its stream being wired up. */
  const startingRef = useRef(false);
  /** False once the owner has unmounted; a share must not outlive it. */
  const mountedRef = useRef(true);

  /** The source of the CURRENT share. Owned by start(), not a render value. */
  const sourceRef = useRef<ShareSource | null>(null);

  // Read through a ref inside the sampling loop: the interval is installed once
  // per share, and closing over the render-time values would freeze the mode
  // and the speaking flag at whatever they were when sharing started. Replaced
  // wholesale rather than field by field, so a prop added later cannot be left
  // out of the mirror and silently go stale.
  const liveRef = useRef({ mode, speaking, turnInFlight, onFrame, onProactive });
  liveRef.current = { mode, speaking, turnInFlight, onFrame, onProactive };

  const stop = useCallback(() => {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    for (const t of streamRef.current?.getTracks() || []) t.stop();
    streamRef.current = null;
    videoRef.current = null;
    lastHashRef.current = null;
    lastFireRef.current = null;
    heldRef.current = [];
    setActive(false);
    setSource(null);
    setDisplaySurface(null);
  }, []);

  /** Draw one video frame, decide whether it is worth sending, and send it. */
  const sample = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth) return;
    const live = liveRef.current;
    // `off` means off. Nothing is drawn, hashed, encoded or sent -- the share
    // page promises the person that nothing from their screen is sent, and that
    // promise has to be true in the code rather than in the copy.
    if (live.mode === 'off') return;

    const { width, height } = fitTo(video.videoWidth, video.videoHeight, longEdge);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);

    const pixels = ctx.getImageData(0, 0, width, height).data;

    // A capture surface can hand back an EMPTY frame -- for the first ticks
    // after it starts, and again if the shared screen genuinely goes black.
    // Sending one would have the model answer about a black rectangle. Dropped
    // before it is hashed, so it also cannot become the baseline that makes the
    // next real frame look unchanged.
    //
    // The HOLD is emptied with it. Otherwise a screen that just went black --
    // an app crash, exactly the thing a person then asks about -- would leave
    // the last three PRE-BLACK frames sitting in the hold, and the question
    // "why did my screen just go black?" would ship a picture of it not being
    // black, which the model would describe as current.
    if (isBlankFrame(pixels)) {
      heldRef.current = [];
      return;
    }

    const hash = hashFrame(pixels, width, height);
    const changed = hasChanged(lastHashRef.current, hash);

    // UNCHANGED FRAMES ARE NOT SENT. This is the whole cost story: continuous
    // 1 fps runs dollars per hour, change-triggered runs cents, and a screen
    // someone is reading rather than editing is unchanged most of the time.
    if (!changed) return;
    lastHashRef.current = hash;

    const dataUrl = canvas.toDataURL(mimeType, quality);
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return;
    const frame: ScreenFrame = {
      data: dataUrl.slice(comma + 1),
      mimeType,
      source: sourceRef.current || 'screen',
      capturedAt: Date.now(),
    };

    // `on-ask` HOLDS the frame. Idle bandwidth is zero and nothing the agent
    // never looked at leaves the sharer's machine; the utterance releases it.
    if (live.mode === 'on-ask') {
      heldRef.current = [...heldRef.current, frame].slice(-HELD_FRAMES);
      return;
    }

    live.onFrame(frame);
    setSentCount((n) => n + 1);

    if (shouldFireProactive({
      mode: live.mode,
      changed: true,
      speaking: live.speaking,
      turnInFlight: live.turnInFlight,
      lastFireAt: lastFireRef.current,
      now: Date.now(),
      // The chat surface needs MINUTES: a declined interjection still costs a
      // full model turn on the shared session (43-58s measured on this box's
      // local vision model), where Live Assist's 20s default assumes a fast
      // hosted reader and a session of its own.
      floorMs: proactiveFloorMs,
    })) {
      lastFireRef.current = Date.now();
      live.onProactive?.();
    }
  }, [longEdge, mimeType, quality, proactiveFloorMs]);

  const start = useCallback(async (wanted: ShareSource) => {
    // The picker can sit open for many seconds, during which BOTH source
    // buttons stay clickable (`active` is still false) and the owner may
    // unmount. Without this, a second call overwrote streamRef and the first
    // stream's tracks kept running with nothing able to reach them.
    if (startingRef.current || streamRef.current) return;
    startingRef.current = true;
    setError(null);
    try {
      const media = navigator.mediaDevices;
      const stream = wanted === 'screen'
        ? await media.getDisplayMedia({ video: true })
        : await media.getUserMedia({ video: { facingMode: 'environment' } });

      // Anything that can abandon this stream must stop it FIRST. The unmount
      // cleanup already ran while the picker was open and found no stream to
      // stop, so nothing else ever will.
      const abandon = () => { for (const t of stream.getTracks()) t.stop(); };
      if (!mountedRef.current) { abandon(); return; }

      const track = stream.getVideoTracks()[0];
      if (!track) {
        abandon();
        throw new Error('That share produced no video.');
      }
      // The only signal the browser gives about what was actually picked, and
      // it is undefined in Firefox. Read, never required.
      const settings = track.getSettings() as { displaySurface?: string };
      setDisplaySurface(settings.displaySurface ?? null);

      // Chrome's own "Stop sharing" bar ends the stream out of band, so the UI
      // has to hear about it from the track rather than from its own button.
      track.addEventListener('ended', () => stop());

      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      // play() can reject, and until the assignments below run, stop() cannot
      // see this stream -- so release it here rather than orphaning it.
      try {
        await video.play();
      } catch (err) {
        abandon();
        throw err;
      }
      if (!mountedRef.current) { abandon(); return; }

      streamRef.current = stream;
      videoRef.current = video;
      if (!canvasRef.current) canvasRef.current = document.createElement('canvas');
      sourceRef.current = wanted;

      setSource(wanted);
      setActive(true);
      lastHashRef.current = null;   // the first frame of a new share is always new
      timerRef.current = setInterval(sample, intervalMs);
    } catch (err) {
      // Includes the user simply cancelling the picker, which is not a fault.
      setError(err instanceof Error ? err.message : String(err));
      stop();
    } finally {
      startingRef.current = false;
    }
  }, [intervalMs, sample, stop]);

  // Stop on unmount: a share that outlives its page keeps the camera light on.
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; stop(); };
  }, [stop]);

  const flushBuffered = useCallback(() => {
    const held = heldRef.current;
    heldRef.current = [];
    for (const frame of held) liveRef.current.onFrame(frame);
    if (held.length) setSentCount((n) => n + held.length);
  }, []);

  return { active, source, displaySurface, error, sentCount, start, stop, flushBuffered };
}
