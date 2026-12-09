/**
 * RED phase: the background recorder's audio chain, and its PER-DEVICE overrides.
 *
 * WHY PER DEVICE. A phone on a table and a desk PC in a quiet room need
 * different values -- gain, echo cancellation and noise suppression are
 * properties of the ROOM and the microphone, not of the account. The wake-word
 * tuning made the same judgement and stored its overrides in localStorage,
 * which is per ORIGIN: this app is reachable on four addresses, so one laptop
 * held up to four copies of the same setting and they provably diverged (the
 * barge-in flag, 2026-07-26). Captures already have something better -- a
 * DECLARED device registry in CONFIG/capture-devices.json -- so an override
 * keyed on the device id follows the device across every origin.
 *
 * WHY ANY OF THIS EXISTS. `openMic` hardcoded
 * `{ echoCancellation: true, noiseSuppression: false, autoGainControl: false }`
 * and the `capture.echoCancellation` field in voice-config was read by NOTHING
 * -- the sixth instance of the pattern the root CLAUDE.md already names, a
 * fully-built capability behind a missing control. The owner's real 84-minute
 * iPhone recording came in at 211 kbps (127 MB) and clipping at 0.0 dB, with no
 * way to change either.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  readVoiceConfig, writeVoiceConfig, CAPTURE_AUDIO_DEFAULTS, resolveCaptureAudio,
} from '../scripts/core/voice-config.js';
import {
  registerDevice, listDevices, updateDeviceSettings, CaptureError,
} from '../scripts/dashboard/server/lib/capture-store.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-audio-'));
}

// --- the shared floor -------------------------------------------------------

test('the defaults are tuned for a ROOM, not for a close-talking microphone', () => {
  // Each of these is a judgement about far-field capture and is worth stating:
  // AGC because a speaker across a table is quiet; EC OFF because it assumes a
  // reference signal it does not have here and removes wanted audio; NS OFF
  // because it is tuned for a near mic and eats far-field speech.
  assert.equal(CAPTURE_AUDIO_DEFAULTS.autoGainControl, true);
  assert.equal(CAPTURE_AUDIO_DEFAULTS.echoCancellation, false);
  assert.equal(CAPTURE_AUDIO_DEFAULTS.noiseSuppression, false);
  // 211 kbps is what the browser chose unasked, for speech. 32 kbps opus is
  // transparent for ASR and cuts a 127 MB recording to about 20 MB -- which is
  // also the phone's upload and the 40 GB disk ceiling.
  assert.equal(CAPTURE_AUDIO_DEFAULTS.bitsPerSecond, 32000);
  assert.equal(CAPTURE_AUDIO_DEFAULTS.gain, 1);
  assert.equal(CAPTURE_AUDIO_DEFAULTS.levelMeter, true);
});

test('capture.audio is part of the voice config and round-trips', () => {
  const dir = tmpConfig();
  assert.deepEqual(readVoiceConfig(dir).capture.audio, CAPTURE_AUDIO_DEFAULTS);

  writeVoiceConfig(dir, { capture: { audio: { gain: 2 } } });
  const after = readVoiceConfig(dir).capture;
  assert.equal(after.audio.gain, 2);
  assert.equal(after.audio.bitsPerSecond, 32000, 'the rest of the block survives');
  assert.equal(after.retentionDays, 7, 'and so does the rest of the section');
});

test('bad audio values are REFUSED, not clamped', () => {
  const dir = tmpConfig();
  for (const bad of [
    { gain: 0 }, { gain: 99 }, { gain: 'loud' },
    { bitsPerSecond: 100 }, { bitsPerSecond: 999999 },
    { autoGainControl: 'yes' }, { levelMeter: 1 },
  ]) {
    assert.throws(() => writeVoiceConfig(dir, { capture: { audio: bad } }),
      `${JSON.stringify(bad)} should have been refused`);
  }
  assert.deepEqual(readVoiceConfig(dir).capture.audio, CAPTURE_AUDIO_DEFAULTS,
    'and nothing was written');
});

// --- resolution -------------------------------------------------------------

test('an override wins, an absent key inherits, and FALSE is a value', () => {
  // The `??` rule, not `||`. Half this block is booleans whose whole point is
  // being turned OFF, and `||` would silently ignore every one of those -- the
  // bug useWakeTuning already had to avoid.
  const resolved = resolveCaptureAudio(CAPTURE_AUDIO_DEFAULTS, {
    autoGainControl: false,
    gain: 0.5,
  });
  assert.equal(resolved.autoGainControl, false, 'false is an override, not an absence');
  assert.equal(resolved.gain, 0.5);
  assert.equal(resolved.bitsPerSecond, 32000, 'untouched keys inherit');
  assert.equal(resolved.levelMeter, true);
});

test('resolving against nothing returns the shared floor unchanged', () => {
  assert.deepEqual(resolveCaptureAudio(CAPTURE_AUDIO_DEFAULTS, null), CAPTURE_AUDIO_DEFAULTS);
  assert.deepEqual(resolveCaptureAudio(CAPTURE_AUDIO_DEFAULTS, {}), CAPTURE_AUDIO_DEFAULTS);
});

// --- the per-device override ------------------------------------------------

test('a device stores ONLY what it overrides', () => {
  // Storing a full copy would freeze that device against every future change to
  // the shared floor -- a new default would never reach it.
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  const updated = updateDeviceSettings(dir, device.deviceId, { audio: { gain: 0.75 } });
  assert.deepEqual(updated.audio, { gain: 0.75 });

  const [stored] = listDevices(dir);
  assert.equal(stored.deviceId, device.deviceId);
  assert.deepEqual(stored.audio, { gain: 0.75 });
  assert.equal(stored.name, 'iPhone', 'and nothing else about the device moved');
});

test('two devices tune independently', () => {
  const dir = tmpConfig();
  const phone = registerDevice(dir, { name: 'iPhone' });
  const desk = registerDevice(dir, { name: 'Desk PC' });

  updateDeviceSettings(dir, phone.deviceId, { audio: { gain: 0.5, autoGainControl: false } });
  updateDeviceSettings(dir, desk.deviceId, { audio: { bitsPerSecond: 64000 } });

  const byId = Object.fromEntries(listDevices(dir).map(d => [d.deviceId, d]));
  assert.deepEqual(byId[phone.deviceId].audio, { gain: 0.5, autoGainControl: false });
  assert.deepEqual(byId[desk.deviceId].audio, { bitsPerSecond: 64000 });
});

test('a patch MERGES with what the device already overrode', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });
  updateDeviceSettings(dir, device.deviceId, { audio: { gain: 0.5 } });
  const after = updateDeviceSettings(dir, device.deviceId, { audio: { noiseSuppression: true } });
  assert.deepEqual(after.audio, { gain: 0.5, noiseSuppression: true });
});

test('null clears one override so the device inherits again', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });
  updateDeviceSettings(dir, device.deviceId, { audio: { gain: 0.5, levelMeter: false } });
  const after = updateDeviceSettings(dir, device.deviceId, { audio: { gain: null } });
  assert.deepEqual(after.audio, { levelMeter: false }, 'gain went back to inheriting');
  assert.equal(resolveCaptureAudio(CAPTURE_AUDIO_DEFAULTS, after.audio).gain, 1);
});

test('an unknown device is a 404, and an invalid value is refused', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  assert.throws(() => updateDeviceSettings(dir, 'dev-nope', { audio: { gain: 1 } }),
    (err) => err instanceof CaptureError && err.status === 404);
  assert.throws(() => updateDeviceSettings(dir, device.deviceId, { audio: { gain: 99 } }),
    (err) => err instanceof CaptureError && err.status === 400);
  assert.deepEqual(listDevices(dir)[0].audio ?? {}, {},
    'a refused patch writes nothing');
});

test('renaming a device keeps its tuning', () => {
  // The id is what everything points at, and the tuning belongs to the physical
  // machine rather than to the label on it.
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });
  updateDeviceSettings(dir, device.deviceId, { audio: { gain: 0.5 } });
  registerDevice(dir, { name: 'iPhone' });          // a second origin declaring the same name
  assert.deepEqual(listDevices(dir)[0].audio, { gain: 0.5 });
});
