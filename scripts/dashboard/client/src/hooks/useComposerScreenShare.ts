import { useCallback, useRef, useState } from 'react';
import { useScreenShare, type ScreenFrame } from './useScreenShare';
import { canCaptureScreen } from '../lib/captureOneFrame';
import { CHAT_PROACTIVE_DEFAULT_MS } from '../lib/chatProactiveDefaults';
import type { ImageAttachment } from './useAttachments';

/**
 * The one conversion from a captured frame to a composer attachment, used by
 * both ways frames leave this hook -- the held batch a message carries, and the
 * batch a proactive turn fires with. Two copies is how one of them ends up
 * sending a shape the send lane does not recognise.
 */
function toAttachments(frames: ScreenFrame[]): ImageAttachment[] {
  return frames.map((f) => ({ type: 'image' as const, data: f.data, mimeType: f.mimeType }));
}

export interface ComposerScreenShareOptions {
  /**
   * Fire an UNREQUESTED turn carrying the frames given to it. Only ever called
   * when the person has switched `proactive` on for this share.
   */
  onProactive?: (frames: ImageAttachment[]) => void;
  /** True while a turn is running, so an interjection never lands on a busy session. */
  turnInFlight?: boolean;
}

export interface ComposerScreenShare {
  /** True while a screen is being watched. */
  active: boolean;
  /** Whether this platform can share a screen at all (no phone can). */
  supported: boolean;
  error: string | null;
  /** What the browser says was picked ('monitor' | 'window' | 'browser'), if it says. */
  displaySurface: string | null;
  start: () => Promise<void>;
  stop: () => void;
  toggle: () => Promise<void>;
  /** Whether the agent may speak up unprompted about what it sees. */
  proactive: boolean;
  setProactive: (on: boolean) => void;
  /** False when this share can never be proactive (no consumer was wired). */
  canBeProactive: boolean;
  /**
   * Hand the held frames to the message being sent, and empty the hold.
   * Returns `[]` when nothing is shared -- which is what keeps a no-share send
   * byte-identical to one made before this existed.
   */
  takeFrames: () => ImageAttachment[];
}

/**
 * What a composer's input bar needs in order to draw the share controls: the
 * REC pill with its off switch, the toggle button, and the proactive checkbox
 * where one is on offer.
 */
export interface ScreenShareControl {
  active: boolean;
  onToggle: () => void;
  /** Whether the agent may speak up unprompted. Off unless chosen, every time. */
  proactive?: boolean;
  /** Absent where proactive turns would go nowhere, so the switch is not offered. */
  onProactiveChange?: (on: boolean) => void;
}

/**
 * ONE rule about when a composer shows share controls and what they expose.
 *
 * Every composer asked this question for itself, and the three copies had
 * already begun to differ -- the workspace pair offered no proactive switch
 * because they had hand-written a narrower object, not because anything said
 * they should not have one. Here the answer comes from the share itself:
 * `supported` decides whether the control exists at all (absent, not disabled,
 * where the platform has no screen capture), and `canBeProactive` decides
 * whether the switch is offered, so a share with no consumer wired can never
 * show a dead one.
 *
 * @returns `undefined` where no control should be rendered.
 */
export function screenShareControl(
  share: ComposerScreenShare | null | undefined,
): ScreenShareControl | undefined {
  if (!share?.supported) return undefined;
  return {
    active: share.active,
    onToggle: share.toggle,
    proactive: share.proactive,
    onProactiveChange: share.canBeProactive ? share.setProactive : undefined,
  };
}

/**
 * A LIVE screen share feeding a chat composer.
 *
 * `captureOneFrame` is the one-shot shape: one click, one picture. This is the
 * other one -- the share stays open, `useScreenShare` captures on a timer and
 * HOLDS the last few frames on the machine, and the message the person actually
 * sends carries them. Nothing leaves until they ask something, which is what
 * makes an idle share cost nothing in bandwidth or tokens.
 *
 * `on-ask` is the default and the only mode a share can be in unless the person
 * asks for more. Passing `onProactive` unlocks the other one: the share then
 * fires turns with no question at all, which the surface must be ready for (a
 * NOOP contract, an interjection flag and somewhere to put an unrequested
 * answer). A surface that wires no consumer cannot be switched into it.
 */
export function useComposerScreenShare(
  { onProactive, turnInFlight = false }: ComposerScreenShareOptions = {},
): ComposerScreenShare {
  // Read once per mount: a stable capability, kept out of the render body,
  // which the React compiler treats as impure.
  const [supported] = useState(canCaptureScreen);
  /**
   * Frames released by `flushBuffered`. A ref, not state: this is read inside a
   * send handler and must hold the value written microseconds earlier by the
   * flush, which a re-render would not have delivered yet.
   */
  const pendingRef = useRef<ScreenFrame[]>([]);
  /**
   * OFF unless the person turns it on for this share, every time. Not
   * remembered: an agent that starts talking unprompted because of a checkbox
   * ticked days ago is a surprise, and surprise is the whole risk here.
   */
  const [proactive, setProactive] = useState(false);
  const canBeProactive = typeof onProactive === 'function';
  const live = proactive && canBeProactive;

  const share = useScreenShare({
    // `on-ask` HOLDS frames until asked; `proactive` delivers each changed
    // frame and decides for itself when to fire.
    mode: live ? 'proactive' : 'on-ask',
    speaking: false,
    turnInFlight,
    proactiveFloorMs: CHAT_PROACTIVE_DEFAULT_MS,
    onFrame: (frame) => { pendingRef.current.push(frame); },
    onProactive: () => {
      const frames = pendingRef.current;
      pendingRef.current = [];
      if (frames.length === 0) return;
      onProactive?.(toAttachments(frames));
    },
  });

  const start = useCallback(async () => {
    // Screen only. The camera is a different affordance with a different
    // promise, and the composer already has the phone-friendly path (a photo
    // through the paperclip).
    await share.start('screen');
  }, [share]);

  const stop = useCallback(() => {
    pendingRef.current = [];
    // Switched off with the share, so the next one starts quiet.
    setProactive(false);
    share.stop();
  }, [share]);

  const toggle = useCallback(async () => {
    if (share.active) stop();
    else await start();
  }, [share.active, start, stop]);

  /**
   * NOT memoized to a stable identity, deliberately. `useScreenShare` returns a
   * fresh object every render, so this is a fresh function every render too --
   * and every composer that calls it lists it in its own dep array, which is
   * what guarantees a send handler can never hold a copy that reads
   * `active: false` and drops the frames in silence. The cost is a handler
   * rebuilt per render, which is nothing; the alternative traded that for a
   * staleness bug that would be invisible until someone lost a screenshot.
   */
  const takeFrames = useCallback((): ImageAttachment[] => {
    if (!share.active) return [];
    pendingRef.current = [];
    // Synchronous by contract: flushBuffered calls onFrame inline for each held
    // frame, so pendingRef is populated by the time this returns.
    share.flushBuffered();
    const frames = pendingRef.current;
    // Emptied on the way out, so the SAME screen is never re-sent on the next
    // message -- a stale frame makes the model answer about a screen the person
    // has already moved on from, which reads as confusion rather than as a bug.
    pendingRef.current = [];
    return toAttachments(frames);
  }, [share]);

  return {
    active: share.active,
    supported,
    error: share.error,
    displaySurface: share.displaySurface,
    start,
    stop,
    toggle,
    takeFrames,
    proactive: live,
    setProactive,
    canBeProactive,
  };
}
