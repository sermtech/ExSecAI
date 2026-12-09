/**
 * THE CAPTURE CLAIM -- one microphone at a time per connection.
 *
 * A server connection holds EXACTLY ONE streaming STT session (see
 * `server/lib/realtime-av.js`: one `sttStream`, one `sttStreamKey`, one
 * `sttTurnId`). That is a fact to design around, not to change. Since Phase 4d
 * the visible chat socket carries TWO client capture sessions -- the composer's
 * microphone and the hands-free wake agent -- and nothing stopped them both
 * opening a turn on it. What happened then depended only on their configs:
 *
 *  - SAME config (both `vadMode:'auto'`): the second `stt_start` matched the live
 *    stream's key, so the server no-oped and KEPT the first session's ownership.
 *    Both clients then streamed audio into that one stream, and the transcript --
 *    the spoken command -- came back attributed to the composer, which TYPED IT
 *    INTO THE COMPOSER instead of asking the agent.
 *  - DIFFERENT config (composer in push-to-talk): the key differed, so the
 *    server replaced the live stream and the finalize carrying the composer's
 *    in-flight transcript was killed.
 *
 * Both are the same missing rule: only one capture session per socket may hold
 * the stream at a time. This is that rule, as a tiny explicit object owned by the
 * socket hook (so its scope is exactly the connection it protects).
 *
 * POLICY: FIRST-WINS, deliberately.
 *   - A wake word firing while the user is dictating is the ambiguous case -- the
 *     user's own dictated speech is in the room and can trip the detector -- so it
 *     must never be allowed to interrupt an explicit, in-progress dictation and
 *     throw away what the user has said so far.
 *   - The reverse (the user presses the mic during a wake turn) is rarer, ends
 *     within a second or two, and the loser is told LOUDLY (an error the mic
 *     button shows) so pressing again works. Last-wins would mean an interrupted
 *     capture whose audio is already half-streamed -- the exact mis-delivery
 *     above, just with the roles swapped.
 *
 * Failing LOUDLY is half the design. A denied claim never falls back to "stream
 * anyway": that is the behaviour that mis-delivered a spoken command.
 */

/** An opaque owner token. Object identity, so two sessions can never collide. */
export type CaptureOwner = object;

export interface CaptureClaim {
  /**
   * Take the connection's single capture stream for `owner`. True when `owner`
   * holds it afterwards -- which includes a re-entrant claim by the CURRENT
   * holder (a session cycling turns mid-dictation must not lose its own claim).
   */
  claim(owner: CaptureOwner, label: string): boolean;
  /** Give it up. A release from anyone but the holder is ignored, so a late
   *  teardown cannot hand the microphone away from whoever holds it now. */
  release(owner: CaptureOwner): void;
  /** The holder's label, for a diagnosable message on the losing side. */
  heldBy(): string | null;
}

export function createCaptureClaim(): CaptureClaim {
  let owner: CaptureOwner | null = null;
  let label: string | null = null;

  return {
    claim(candidate, candidateLabel) {
      if (owner !== null && owner !== candidate) return false;
      owner = candidate;
      label = candidateLabel;
      return true;
    },
    release(candidate) {
      if (owner !== candidate) return;
      owner = null;
      label = null;
    },
    heldBy() {
      return owner === null ? null : label;
    },
  };
}
