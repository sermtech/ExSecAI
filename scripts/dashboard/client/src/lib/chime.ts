// ---------------------------------------------------------------------------
// Shared WebAudio cue engine
// ---------------------------------------------------------------------------
//
// Single source of truth for every short cue in the client: the Phoenix
// wake/idle beeps AND the chat-finish chime. iOS caps concurrent AudioContexts
// (~4) and each throwaway `new AudioContext()` per cue -- alongside the mic and
// TTS contexts -- can brush that ceiling and destabilise the session. So a
// single lazily-created context is reused for all cues and never closed.

let sharedBeepCtx: AudioContext | null = null;

export function getBeepCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedBeepCtx || (sharedBeepCtx.state as string) === 'closed') {
    sharedBeepCtx = new Ctor();
  }
  const s = sharedBeepCtx.state as string;
  if (s === 'suspended' || s === 'interrupted') sharedBeepCtx.resume().catch(() => {});
  return sharedBeepCtx;
}

// Play one sine tone. `startOffsetSec` schedules it ahead of `ctx.currentTime`
// so callers can sequence several tones on the same context (see playChime).
function tone(ctx: AudioContext, freq: number, durationMs: number, startOffsetSec = 0): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.15, ctx.currentTime);
  osc.connect(gain);
  gain.connect(ctx.destination);
  const startAt = ctx.currentTime + startOffsetSec;
  osc.start(startAt);
  osc.stop(startAt + durationMs / 1000);
  // Disconnect the nodes when the tone ends, but KEEP the shared context open.
  osc.onended = () => {
    try {
      osc.disconnect();
      gain.disconnect();
    } catch {
      /* ignore */
    }
  };
}

// A single short cue beep (used by the Phoenix wake/idle FSM).
export function beep(freq: number, durationMs: number): void {
  try {
    const ctx = getBeepCtx();
    if (!ctx) return;
    tone(ctx, freq, durationMs);
  } catch {
    // best-effort cue; never block a phase transition on audio failures
  }
}

/**
 * The OFFLINE cue: two short low beeps. Distinct from the wake chirp (one high
 * beep) so "I heard you" and "I cannot reach the server" are never confused.
 */
export function offlineCue(): void {
  try {
    const ctx = getBeepCtx();
    if (!ctx) return;
    tone(ctx, 330, 120);
    tone(ctx, 330, 120, 0.21);   // 120 ms beep + 90 ms gap
  } catch {
    // best-effort cue
  }
}

// ---------------------------------------------------------------------------
// Per-agent earcons
// ---------------------------------------------------------------------------
//
// WHY THESE ARE NOT SPEECH, when the owner explicitly asked for spoken cues:
// this one fires while an STT turn is OPEN. A spoken "work agent listening"
// would be transcribed straight into the live partial -- which is exactly where
// the head-anchored address matcher reads -- corrupting the prompt and possibly
// breaking the very match that triggered it. Spoken cues therefore play only at
// boundaries where no turn is open (sent / cancelled / reply finished), and
// mid-turn agent identity is carried by a motif instead.
//
// A two-tone motif rather than one pitch: a single tone is hard to tell from the
// wake beep, and an interval is recognisable across the room volume the wake
// beep is tuned for.
const EARCON_BASE_HZ = [660, 550, 770, 495, 880, 587] as const;

/**
 * Play the motif for roster position `index`.
 *
 * Wraps around rather than falling silent past the end of the table: a seventh
 * rostered agent sharing the sixth's motif is confusing, while no sound at all
 * reads as "it did not hear me" and gets the whole turn repeated.
 */
export function playEarcon(index: number): void {
  try {
    const ctx = getBeepCtx();
    if (!ctx) return;
    const base = EARCON_BASE_HZ[Math.abs(index) % EARCON_BASE_HZ.length];
    tone(ctx, base, 90, 0);
    tone(ctx, base * 1.5, 90, 0.1);
  } catch {
    // best-effort; an earcon must never interfere with the turn it annotates
  }
}

// ---------------------------------------------------------------------------
// Pre-rendered cue playback
// ---------------------------------------------------------------------------
//
// THROUGH THE SHARED CONTEXT, NOT `new Audio()`. Measured on the owner's iPhone
// (Brave, iOS 18.5) 2026-08-26: every spoken cue started and ended in the SAME
// millisecond -- `cue-start` and `cue-end` on one timestamp -- because a FRESH
// media element created outside a user gesture is refused by the iOS autoplay
// policy, and the rejection was reported as "could not play" and nothing was
// heard. The wake word, the routing and the delivery had all worked; only the
// sound was missing.
//
// The context above does not have that problem: it is unlocked once by a real
// gesture and never closed, which is the whole reason this module exists. So a
// cue is decoded into it and played as a buffer source, exactly like the beeps.
//
// Decoded buffers are cached by URL. A cue is played over and over for the life
// of the page, and re-fetching plus re-decoding a WAV each time is latency on
// the one path that must not have any.
const cueBuffers = new Map<string, AudioBuffer>();

export async function playCueUrl(url: string, volume = 1): Promise<boolean> {
  try {
    const ctx = getBeepCtx();
    if (!ctx) return false;

    let buffer = cueBuffers.get(url);
    if (!buffer) {
      const res = await fetch(url);
      if (!res.ok) return false;
      buffer = await ctx.decodeAudioData(await res.arrayBuffer());
      cueBuffers.set(url, buffer);
    }

    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, volume));
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(ctx.destination);

    await new Promise<void>((resolve) => {
      // Resolve on `ended` so the caller can hold the reply gate for exactly as
      // long as the cue is audible, and serialize the next one behind it.
      source.onended = () => {
        try { source.disconnect(); gain.disconnect(); } catch { /* already gone */ }
        resolve();
      };
      source.start();
    });
    return true;
  } catch {
    // A cue is a feedback sound. Every caller falls back to a beep.
    return false;
  }
}

// The chat-finish chime: two ascending tones so it is audibly distinct from the
// Phoenix single-tone cues. Best-effort; a suspended/blocked context is a no-op.
export function playChime(): void {
  try {
    const ctx = getBeepCtx();
    if (!ctx) return;
    tone(ctx, 660, 120, 0);
    tone(ctx, 990, 120, 0.13);
  } catch {
    // best-effort; never let audio failures surface to the chat flow
  }
}
