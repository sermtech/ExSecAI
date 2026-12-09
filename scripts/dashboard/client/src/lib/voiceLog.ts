/**
 * Voice tracing. The capture path had NO logging, so "the mic button spins
 * forever" was indistinguishable from a dozen different causes: a dropped
 * stt_start, a getUserMedia that never settles, an AudioWorklet module that
 * never loads, a state machine that ignored the event.
 *
 * Every stage of a mic press now emits one line, and the last 200 lines are kept
 * on `window.__voiceLog` so a user on a device with no accessible console (the
 * phone, or just someone who does not want to open devtools) can copy them out:
 *
 *     copy(__voiceLog())        // in the console
 *     __voiceLog()              // returns the text
 *
 * That surface still assumes a console. The device this actually fails on -- an
 * iPhone -- has none, so `takeVoiceLog` exists beside it: it hands back what is
 * NEW since the last committed take, which is what a periodic POST needs. See
 * `hooks/useWakeAgent.ts`, which ships it to `/api/voice-trace`.
 *
 * Timestamps are relative to the first line, in milliseconds, because what
 * matters is WHERE the gap is.
 */

const RING_SIZE = 200;
const ring: string[] = [];
let origin = 0;

/**
 * Lines ever written, and lines already committed by a take. The ring holds only
 * the last 200, so these two counters are the only way to tell "you have seen
 * everything" from "the ring overwrote 50 lines while you were not looking" --
 * and that distinction is the whole point of the drain. Both are monotonic.
 */
let totalWritten = 0;
let drainedThrough = 0;

/** The most a drain can ever hand back: the whole ring, plus the one line that
 *  reports what was lost. The default cap, so an unqualified drain never
 *  truncates and only a caller asking for a smaller payload can lose a line. */
const MAX_DRAIN = RING_SIZE + 1;

function stamp(): string {
  const now = performance.now();
  if (!origin) origin = now;
  return `+${Math.round(now - origin)}ms`;
}

/**
 * Trace one voice-pipeline step. `detail` is stringified shallowly -- keep it to
 * primitives, since this runs on the audio path.
 */
export function voiceLog(stage: string, detail?: Record<string, unknown>): void {
  const parts = detail
    ? Object.entries(detail).map(([k, v]) => `${k}=${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`)
    : [];
  const line = `[voice ${stamp()}] ${stage}${parts.length ? ' ' + parts.join(' ') : ''}`;
  ring.push(line);
  totalWritten++;
  if (ring.length > RING_SIZE) ring.shift();
  // console.info rather than log: it survives a "warnings and errors only"
  // filter less often, and this is diagnostic output the user is asked for.
  console.info(line);
}

/** The trace so far, newest last. Exposed on window for copy/paste. Reads the
 *  ring and consumes nothing, so draining and dumping do not interfere. */
export function voiceLogDump(): string {
  return ring.join('\n');
}

/**
 * The lines written since the last COMMITTED take, newest last, plus a `commit()`
 * that marks exactly those lines consumed. Two phases because the shipping POST
 * can fail: a drain that consumed up front lost the trace of the very failure
 * (network down) it exists to report. Until `commit()` runs, the next take returns
 * the same lines again, plus anything written since. `lines` empty means
 * genuinely nothing new -- callers use that to decide whether to send at all.
 * Committing is monotonic, so a stale commit cannot rewind a newer one.
 *
 * A LOST LINE IS SAID OUT LOUD. The ring is bounded and overwrites, so lines
 * really do disappear between commits (including while a POST keeps failing); a
 * caller cap can cost more. Either way the first entry becomes
 * `[voice] --- N lines dropped ---` with the total. A trace with an unmarked
 * hole in it reads as "nothing happened there", and this investigation has
 * already gone the wrong way twice on exactly that.
 *
 * `limit` bounds the returned array INCLUDING that marker, so a burst cannot
 * ship an unbounded payload.
 */
export function takeVoiceLog(limit: number = MAX_DRAIN): { lines: string[]; commit: () => void } {
  const through = totalWritten;
  const commit = (): void => {
    if (through > drainedThrough) drainedThrough = through;
  };
  const firstInRing = totalWritten - ring.length;
  // Lines that were written, never committed, and are no longer in the ring.
  let dropped = Math.max(0, firstInRing - drainedThrough);
  let lines = ring.slice(Math.max(0, drainedThrough - firstInRing));

  if (dropped === 0 && lines.length <= limit) return { lines, commit };

  // One slot goes to the marker, so honouring the cap may itself cost lines --
  // counted into the same total rather than reported separately, because the
  // reader only cares how many are missing.
  const keep = Math.max(0, limit - 1);
  if (lines.length > keep) {
    dropped += lines.length - keep;
    lines = lines.slice(lines.length - keep);
  }
  if (dropped === 0) return { lines, commit };
  return { lines: [`[voice] --- ${dropped} lines dropped ---`, ...lines], commit };
}

/**
 * Who called the function that is logging -- the three frames above it, joined
 * innermost-first. "Something ended the session" is unactionable; a pointer
 * handler, an unmount and a reconnect effect all look identical without this.
 *
 * The slice skips the `Error` header, this helper's own frame and the caller's,
 * so the frames reported are the caller's callers. Best effort: stack formats
 * differ between engines, and this is diagnostic output, not control flow.
 */
export function voiceCaller(): string {
  return (new Error().stack || '')
    .split('\n')
    .slice(3, 6)
    .map((frame) => frame.trim())
    .join(' <- ');
}

if (typeof window !== 'undefined') {
  (window as unknown as { __voiceLog: () => string }).__voiceLog = voiceLogDump;
}
