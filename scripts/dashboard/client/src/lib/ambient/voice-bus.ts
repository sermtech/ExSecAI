/**
 * Ambient mode -- a read-only view of whichever microphone is live.
 *
 * WHY THIS EXISTS RATHER THAN A PROP.
 * `useVoiceSession` is owned by `VoiceInput`, three components below
 * `ChatPanel` (ChatPanel -> ChatComposer -> ChatInputBar -> VoiceInput), and
 * the ambient overlay needs two of its values: the level and the state.
 *
 * The two obvious routes are both wrong here:
 *   - Mounting a second `useVoiceSession` in the overlay would CONTEND FOR THE
 *     CAPTURE. A connection has exactly one server-side STT stream, arbitrated
 *     first-wins by `lib/captureClaim.ts`, so a reader that opens a session
 *     could lose the user's actual dictation to a visualiser. Never.
 *   - Threading a callback down three components makes four files carry a
 *     concern none of them has, and the middle two would only forward it.
 *
 * So the microphone PUBLISHES and the overlay READS. This is the same shape as
 * `lib/tts-event-source.ts#subscribeSpeechActivity`, which exists for the same
 * reason: a value owned deep in one tree and needed by a sibling.
 *
 * KEYED BY PUBLISHER, and that is not incidental. Several `VoiceInput`s can be
 * mounted at once (the composer, the terminal, the workspace lane, the lesson
 * dock). A single last-writer-wins slot would let an idle instance blank the
 * one that is actually recording. Each publisher owns its own slot and the
 * reader picks the one that is doing something.
 */

export type VoiceBusState =
  | 'idle'
  | 'armed'
  | 'speaking'
  | 'cooldown'
  | 'capturing'
  | 'stopping';

export interface VoiceSnapshot {
  level: number;
  state: VoiceBusState;
  /** The publisher's open microphone stopped delivering and is being rebuilt
   *  (useVoiceSession micState). Absent means no. */
  micStalled?: boolean;
}

const IDLE: VoiceSnapshot = { level: 0, state: 'idle' };

const slots = new Map<string, VoiceSnapshot>();
const listeners = new Set<() => void>();
let active: VoiceSnapshot = IDLE;
/** Which publisher `active` came from. The waveform is read from the same one. */
let activeId: string | null = null;

/**
 * "Doing something" in the order that matters. `capturing` outranks the rest
 * because an open microphone is the most consequential thing on the screen.
 */
const RANK: Record<VoiceBusState, number> = {
  capturing: 5,
  stopping: 4,
  speaking: 3,
  cooldown: 2,
  armed: 1,
  idle: 0,
};

function recompute(): void {
  let best: VoiceSnapshot = IDLE;
  let bestId: string | null = null;
  for (const [id, snap] of slots) {
    if (RANK[snap.state] > RANK[best.state]) {
      best = snap;
      bestId = id;
    }
  }
  // WHICH publisher won is recorded even when the winning VALUE is unchanged.
  // Two microphones can swap places without either number moving, and the
  // waveform is read from whichever one the level came from.
  activeId = bestId;
  // Referential stability matters: `useSyncExternalStore` re-renders on a new
  // reference, and this is written on every animation frame of a live turn.
  if (best.state === active.state && best.level === active.level) return;
  active = best;
  for (const fn of listeners) fn();
}

/** Called by the microphone's own component. */
export function publishVoice(id: string, snap: VoiceSnapshot): void {
  const prev = slots.get(id);
  if (
    prev && prev.state === snap.state && prev.level === snap.level
    && !!prev.micStalled === !!snap.micStalled
  ) return;
  slots.set(id, snap);
  recompute();
}

/**
 * Is ANY publisher's microphone stalled? Asked across every slot rather than of
 * the ranked winner: while the reply is read aloud the output publisher outranks
 * the wake session, and a deaf microphone is still the fact the surface owes.
 * Read per animation frame by the overlay; a handful of slots at most.
 */
export function isAnyMicStalled(): boolean {
  for (const snap of slots.values()) if (snap.micStalled) return true;
  return false;
}

/** Called on unmount, or the last value of a dead surface wins forever. */
export function retractVoice(id: string): void {
  if (!slots.delete(id)) return;
  recompute();
}

// ---------------------------------------------------------------------------
// The waveform
//
// The scalar level above says how LOUD; this says what SHAPE. It rides the same
// bus for the same reason -- the microphone is owned three components below the
// chat panel and the overlay is a sibling -- but it is PULLED rather than
// pushed, and that is the difference that makes it work at all.
//
// A publisher hands over the accessor its audio session already exposes; the
// overlay reads it from the animation frame it was going to run anyway. The
// push version needed a 20 Hz interval, a per-frame buffer copy, and a demand
// version counter the publisher had to subscribe to so that opening the surface
// mid-turn would re-ask -- and every microphone that forgot to run all of that
// was silently invisible. The wake agent forgot, so with the wake word armed
// the band was a mirrored envelope permanently, which is the exact mode this
// surface exists for. Registering an accessor is one line and cannot be
// half-done.
//
// Frames still cost a postMessage out of the audio thread every ~32 ms, so the
// worklet is told to emit them only while a reader exists -- the demand now
// travels DOWN to the source instead of the source polling for it.
// ---------------------------------------------------------------------------

export interface WaveformFrame {
  /** Oldest sample first, oscillating about zero. Overwritten in place: read
   *  it inside the frame that asked for it, never keep it. */
  data: Float32Array;
  /** Increments once per delivered frame. A reader tells a NEW frame from a
   *  repeated one by this, never by the contents -- silence repeats. */
  seq: number;
}

export interface WaveSource {
  /** The newest frame this microphone has. */
  read: () => WaveformFrame;
  /** Turn worklet frames on or off at the source. */
  setCapture: (on: boolean) => void;
}

const waveSources = new Map<string, WaveSource>();
let waveReaders = 0;

function applyDemand(): void {
  for (const src of waveSources.values()) src.setCapture(waveReaders > 0);
}

/**
 * A microphone offers its frames. Returns the withdrawal.
 *
 * REGISTER AGAIN WHENEVER THE SESSION CHANGES. The worklet starts with frames
 * off and a new session builds a new worklet, so the ask does not survive one
 * -- in wake mode a pause destroys the microphone outright. Registering is what
 * re-asks, so the publisher keys its effect on its own voice state and the
 * question never has to be asked twice in two places.
 */
export function registerWaveSource(id: string, src: WaveSource): () => void {
  waveSources.set(id, src);
  src.setCapture(waveReaders > 0);
  return () => {
    if (waveSources.get(id) !== src) return;
    waveSources.delete(id);
    src.setCapture(false);
  };
}

/**
 * A reader declares that it wants frames; the returned function withdraws that.
 * Ref-counted because two readers must not be able to switch each other off.
 */
export function requestWaveform(): () => void {
  waveReaders++;
  applyDemand();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    waveReaders--;
    applyDemand();
  };
}

/**
 * The frame from the microphone the LEVEL is coming from, or null when nobody
 * is reading, nothing is registered, or the ranked publisher has no frames.
 *
 * ONE microphone answers both halves of the picture. A band whose height came
 * from one room and whose shape came from another would be a composite of two,
 * and nothing on screen would say so.
 */
export function readWaveform(): WaveformFrame | null {
  if (waveReaders === 0 || activeId === null) return null;
  return waveSources.get(activeId)?.read() ?? null;
}

export function subscribeVoice(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getVoiceSnapshot(): VoiceSnapshot {
  return active;
}

/** Test seam. Never call from app code. */
export function __resetVoiceBus(): void {
  slots.clear();
  active = IDLE;
  activeId = null;
  listeners.clear();
  waveSources.clear();
  waveReaders = 0;
}
