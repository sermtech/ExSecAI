/**
 * One-time migration of voice settings from localStorage into the server's
 * CONFIG/voice.json (Phase 2 of the voice cleanup).
 *
 * The app kept voice settings in THREE browser stores which provably diverged --
 * the wake-word agent read a different store than the microphone did, so
 * changing the Language never reached it. The server file is now the single
 * source of truth; this carries a user's existing choices across so the switch
 * is invisible to them.
 *
 * Written as a pure function over a `readItem` accessor so every mapping and
 * failure mode is testable without a browser or a network.
 *
 * Design constraints, each one deliberate:
 *  - runs EXACTLY once (marker key), because after migration the server is
 *    authoritative and re-applying stale browser values would undo later edits;
 *  - only KNOWN keys are forwarded. The server rejects an unknown/invalid value
 *    with 400, and one junk key from an old build would fail the whole request
 *    and lose the good settings with it;
 *  - values of the wrong type are dropped rather than sent, for the same reason;
 *  - corrupt JSON in one store must not prevent the others from migrating;
 *  - legacy keys are NOT deleted here. They cost nothing, and keeping them means
 *    a rollback to an older build still finds its settings.
 */

export const LEGACY_KEYS = {
  stt: 'pi-stt-settings',
  tts: 'pi-tts-settings',
  phoenix: 'pi-phoenix-settings',
} as const;

/** Set once the migration has been attempted, so it never runs twice. */
export const MIGRATION_MARKER = 'pi-voice-settings-migrated';

export interface VoicePatch {
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  wake?: Record<string, unknown>;
}

type Reader = (key: string) => string | null;

function parse(read: Reader, key: string): Record<string, unknown> | null {
  try {
    const raw = read(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null; // corrupt store: skip it, migrate whatever else is valid
  }
}

/** Copy `from[key]` to `into[as]` only when it is present AND the right type. */
function take(
  into: Record<string, unknown>,
  from: Record<string, unknown>,
  key: string,
  type: 'string' | 'number' | 'boolean',
  as: string = key,
): void {
  const value = from[key];
  if (typeof value === type) into[as] = value;
}

/**
 * Build the /api/voice PATCH that carries a user's legacy browser settings, or
 * null when there is nothing to do (already migrated, or nothing usable found).
 */
export function buildMigrationPatch(read: Reader): VoicePatch | null {
  if (read(MIGRATION_MARKER)) return null;

  const patch: VoicePatch = {};

  const stt = parse(read, LEGACY_KEYS.stt);
  if (stt) {
    const input: Record<string, unknown> = {};
    // engineId is deliberately NOT carried: it is pinned to 'server-stt' and a
    // stale value (e.g. an old 'moonshine-tiny') must never take effect.
    take(input, stt, 'vadMode', 'string');
    take(input, stt, 'defaultMode', 'string');
    take(input, stt, 'preRecordingBufferMs', 'number');
    take(input, stt, 'silenceAfterSpeechMs', 'number');
    take(input, stt, 'vadSensitivity', 'number');
    take(input, stt, 'noiseSuppression', 'boolean');
    take(input, stt, 'echoCancellation', 'boolean');
    take(input, stt, 'autoGainControl', 'boolean');
    if (Object.keys(input).length) patch.input = input;
  }

  const tts = parse(read, LEGACY_KEYS.tts);
  if (tts) {
    const output: Record<string, unknown> = {};
    take(output, tts, 'enabled', 'boolean');
    take(output, tts, 'autoPlay', 'boolean', 'autoplay');   // renamed
    take(output, tts, 'voice', 'string');
    take(output, tts, 'speed', 'number');
    take(output, tts, 'volume', 'number');
    if (Object.keys(output).length) patch.output = output;
  }

  const phoenix = parse(read, LEGACY_KEYS.phoenix);
  if (phoenix) {
    const wake: Record<string, unknown> = {};
    // `enabled` is NOT carried, since 2026-08-18. The switch is now a lease
    // naming ONE device (`wake.listener`) and this legacy boolean names none, so
    // there is nothing here to migrate it into -- and guessing would arm a
    // microphone in whichever room the guess landed in.
    take(wake, phoenix, 'wakeThreshold', 'number', 'threshold');    // renamed
    take(wake, phoenix, 'bargeInEnabled', 'boolean', 'bargeIn');    // renamed
    if (Object.keys(wake).length) patch.wake = wake;
  }

  return Object.keys(patch).length ? patch : null;
}
