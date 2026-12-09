import { describe, it, expect } from 'vitest';
import {
  buildMigrationPatch,
  MIGRATION_MARKER,
  LEGACY_KEYS,
} from './voiceSettingsMigration';

/** Build a fake localStorage reader from a plain object. */
function reader(store: Record<string, string>) {
  return (key: string) => (key in store ? store[key] : null);
}

describe('voice settings migration (localStorage -> server)', () => {
  it('returns null when there is nothing to migrate', () => {
    expect(buildMigrationPatch(reader({}))).toBeNull();
  });

  it('returns null once the marker is set, so it runs exactly once', () => {
    const store = {
      [MIGRATION_MARKER]: '1',
      [LEGACY_KEYS.stt]: JSON.stringify({ vadMode: 'push-to-talk' }),
    };
    expect(buildMigrationPatch(reader(store))).toBeNull();
  });

  it('maps STT settings into the input section', () => {
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.stt]: JSON.stringify({
        engineId: 'server-stt',            // pinned, must NOT be sent
        vadMode: 'push-to-talk',
        defaultMode: 'auto-send',
        preRecordingBufferMs: 750,
        silenceAfterSpeechMs: 900,
        vadSensitivity: 65,
        noiseSuppression: false,
        echoCancellation: true,
        autoGainControl: false,
      }),
    }));
    expect(patch?.input).toEqual({
      vadMode: 'push-to-talk',
      defaultMode: 'auto-send',
      preRecordingBufferMs: 750,
      silenceAfterSpeechMs: 900,
      vadSensitivity: 65,
      noiseSuppression: false,
      echoCancellation: true,
      autoGainControl: false,
    });
    expect((patch?.input as Record<string, unknown>).engineId).toBeUndefined();
  });

  it('maps TTS settings into output, renaming autoPlay -> autoplay', () => {
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.tts]: JSON.stringify({
        enabled: true, autoPlay: false, voice: 'am_puck', speed: 1.25, volume: 40,
      }),
    }));
    expect(patch?.output).toEqual({
      enabled: true, autoplay: false, voice: 'am_puck', speed: 1.25, volume: 40,
    });
  });

  it('maps Phoenix settings into wake, renaming wakeThreshold/bargeInEnabled', () => {
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.phoenix]: JSON.stringify({
        enabled: true, wakeThreshold: 0.72, bargeInEnabled: true,
      }),
    }));
    // The legacy `enabled` is DROPPED, not renamed: the switch is a lease naming
    // one device now, and this boolean names none. Carrying it would either write
    // a dead key or arm a device nobody chose.
    expect(patch?.wake).toEqual({ threshold: 0.72, bargeIn: true });
  });

  it('merges all three stores into one patch', () => {
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.stt]: JSON.stringify({ vadMode: 'push-to-talk' }),
      [LEGACY_KEYS.tts]: JSON.stringify({ volume: 10 }),
      [LEGACY_KEYS.phoenix]: JSON.stringify({ wakeThreshold: 0.8 }),
    }));
    expect(patch).toEqual({
      input: { vadMode: 'push-to-talk' },
      output: { volume: 10 },
      wake: { threshold: 0.8 },
    });
  });

  it('ignores unknown keys rather than sending them to the server', () => {
    // The server rejects a bad value with 400; sending junk from an old build
    // would fail the whole migration and lose the good settings with it.
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.stt]: JSON.stringify({ vadMode: 'auto', somethingOld: 'x', engineId: 'moonshine' }),
    }));
    expect(patch).toEqual({ input: { vadMode: 'auto' } });
  });

  it('survives corrupt JSON in one store and still migrates the others', () => {
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.stt]: '{not json',
      [LEGACY_KEYS.tts]: JSON.stringify({ volume: 55 }),
    }));
    expect(patch).toEqual({ output: { volume: 55 } });
  });

  it('drops values of the wrong type instead of failing the migration', () => {
    const patch = buildMigrationPatch(reader({
      [LEGACY_KEYS.stt]: JSON.stringify({ vadSensitivity: 'loud', noiseSuppression: 'yes' }),
      [LEGACY_KEYS.tts]: JSON.stringify({ volume: 30 }),
    }));
    expect(patch).toEqual({ output: { volume: 30 } });
  });

  it('returns null when the stores exist but hold nothing usable', () => {
    expect(buildMigrationPatch(reader({ [LEGACY_KEYS.stt]: JSON.stringify({}) }))).toBeNull();
  });
});
