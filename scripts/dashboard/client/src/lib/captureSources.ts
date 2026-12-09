/**
 * What a screen share actually gave us, and what to tell the user when it gave
 * us nothing. Pure: this module never calls `getDisplayMedia`, never touches a
 * `MediaStream`, and holds no state. The hook owns the picker; the decision
 * about its result lives here so it can be tested without a browser.
 *
 * THREE VERIFIED FACTS ARE ENCODED HERE. They are the reason the system lane is
 * awkward, and they are not re-derivable from the spec text:
 *
 *  1. Chrome REFUSES audio-only display capture. `getDisplayMedia({audio: true,
 *     video: false})` THROWS -- there is no supported audio-only path. The only
 *     way to system audio is to ask for video AND audio and stop the video track
 *     the instant the stream resolves (`SYSTEM_AUDIO_DISPLAY_CONSTRAINTS`).
 *  2. On Windows Chrome the audio you get depends on WHAT was shared. "Entire
 *     Screen" carries system audio ONLY if the user ticked the share-audio
 *     checkbox; a TAB share carries that tab's audio only; a WINDOW share
 *     typically carries none at all.
 *  3. So the picker resolving is not success. A stream with zero audio tracks
 *     must be stopped whole, must create NO system track, and must tell the user
 *     the specific thing to do differently.
 *
 * Sources: W3C public-webrtc 2021Dec/0091, webrtc/samples#1315,
 * electron/electron#46369. Behaviour changed as recently as Chrome 137, so this
 * is a snapshot worth re-checking rather than a law.
 *
 * OBSERVED 2026-07-31, one cell of fact 2, in real Chrome on this Windows box
 * (`test/manual/capture-share-audio-matrix.mjs`): Entire Screen auto-selected
 * WITHOUT the checkbox yields `audioTracks: 0` and `displaySurface: "monitor"`
 * -- so the refusal path is real, and `shareKindFromDisplaySurface` routes it to
 * the `screen` message, which is the one that names the checkbox. The other
 * cells are STILL only documentation: there is no Chrome flag for the "Also
 * share system audio" checkbox, so the case that would prove the system lane can
 * work at all cannot be automated and needs a human at a keyboard. The system
 * lane has still never recorded a byte.
 */

/**
 * The ONLY constraints that reach system audio in Chrome. `video: true` is not
 * a mistake and must not be "cleaned up" to false -- see fact 1 above. The
 * caller stops the video track immediately; we never render or upload a frame.
 */
export const SYSTEM_AUDIO_DISPLAY_CONSTRAINTS: MediaStreamConstraints = Object.freeze({
  video: true,
  audio: true,
});

/** What the user picked, as far as the browser will admit. */
export type ShareKind = 'screen' | 'tab' | 'window' | 'unknown';

/**
 * Map a video track's `displaySurface` setting onto what the user actually
 * picked. Kept pure and separate so the hook's one line of DOM reading
 * (`stream.getVideoTracks()[0]?.getSettings().displaySurface`) carries no logic.
 *
 * `monitor` / `browser` / `window` are the spec's values; anything else -- an
 * older Chrome, a non-Chromium browser, or a track that reports nothing -- is
 * `unknown`, which gets the message that covers every case.
 */
export function shareKindFromDisplaySurface(surface: string | null | undefined): ShareKind {
  switch (surface) {
    case 'monitor': return 'screen';
    case 'browser': return 'tab';
    case 'window': return 'window';
    default: return 'unknown';
  }
}

/** What the hook observed once the picker resolved. */
export interface ShareResult {
  /** `stream.getAudioTracks().length > 0`. */
  hasAudioTrack: boolean;
  shareKind: ShareKind;
}

/**
 * `ok` means: keep the audio track, stop the video track (which we only asked
 * for to satisfy Chrome), and open the system lane.
 *
 * Anything else means: stop the WHOLE stream, open no lane, and show `message`.
 * There is no half-state where a system track exists without audio -- an empty
 * lane would record silence for hours and look like it was working.
 */
export type ShareDecision =
  | { ok: true; stopVideoTrack: true }
  | { ok: false; stopStream: true; message: string };

/**
 * Every refusal names the fix, because "no audio was shared" leaves the user
 * with nothing to do. The two things that DO work on Windows are Entire Screen
 * with the checkbox, and sharing the meeting's own tab, so every message ends at
 * one of those.
 */
const NO_AUDIO_MESSAGES: Readonly<Record<ShareKind, string>> = Object.freeze({
  screen:
    'Entire Screen was shared without system audio. Share it again and tick '
    + '"Also share system audio", or share the meeting\'s tab instead.',
  tab:
    'That tab was shared without its audio. Share it again and turn on '
    + '"Also share tab audio", or share Entire Screen with "Also share system audio".',
  window:
    'A shared window carries no audio on Windows. Share Entire Screen and tick '
    + '"Also share system audio", or share the meeting\'s tab instead.',
  unknown:
    'The share carried no audio. Pick Entire Screen and tick "Also share system '
    + 'audio", or share the meeting\'s tab.',
});

/**
 * Decide what to do with a resolved display-media stream.
 *
 * Note what is NOT checked: which surface was shared. A window share that
 * somehow carries audio is fine -- the audio track is the only thing that
 * matters, and the surface only shapes the advice when there is none.
 */
export function describeShareResult(result: ShareResult): ShareDecision {
  if (result.hasAudioTrack) return { ok: true, stopVideoTrack: true };
  return { ok: false, stopStream: true, message: NO_AUDIO_MESSAGES[result.shareKind] };
}
