/**
 * RED phase: the per-device WAKE overrides (`bargeIn`, `quickRearm`) on the
 * declared capture-device registry.
 *
 * These two trade latency against the app waking on its OWN voice, which is a
 * property of the ROOM -- speaker volume, mic distance, and how good this
 * platform's echo canceller is -- so `voice.json` holds the shared default and a
 * device may legitimately disagree with it. That much is unchanged.
 *
 * WHAT MOVED. The override used to live in the browser, in localStorage under
 * `exsecai.voice.device` (client `lib/deviceVoiceOverrides.ts`). localStorage is
 * per ORIGIN and this app answers on four of them (localhost, the LAN IP, the
 * tailnet IP, the HTTPS port), so ONE laptop held up to four copies of one
 * setting and they diverged in silence -- the file's own header admitted the
 * cost. The capture-device registry already solves exactly this problem for the
 * recorder's audio chain: identity is USER-DECLARED, so an override keyed on the
 * device id follows the physical machine across every origin and survives a
 * rename. The wake pair now rides the same registry, beside `audio`.
 *
 * `voice.json`'s `wake.bargeIn` / `wake.quickRearm` remain the SHARED DEFAULT.
 * Only the per-device override moved.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { VOICE_DEFAULTS, validateDeviceWake } from '../scripts/core/voice-config.js';
import {
  registerDevice, listDevices, updateDeviceSettings, CaptureError,
} from '../scripts/dashboard/server/lib/capture-store.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-wake-'));
}

// --- the shared default stays where it was ----------------------------------

test('voice.json still holds the SHARED default for both fields', () => {
  // The seed a device that has never chosen starts from. Moving the override
  // must not move this: a headless surface and a brand new browser both read it.
  assert.equal(VOICE_DEFAULTS.wake.bargeIn, true);
  assert.equal(VOICE_DEFAULTS.wake.quickRearm, true);
});

// --- validation --------------------------------------------------------------

test('only the two known keys are accepted, and only as booleans', () => {
  assert.doesNotThrow(() => validateDeviceWake({ bargeIn: true, quickRearm: false }));
  // `null` is how an override is CLEARED, so it has to pass the validator.
  assert.doesNotThrow(() => validateDeviceWake({ bargeIn: null }));
  assert.doesNotThrow(() => validateDeviceWake({}));

  assert.throws(() => validateDeviceWake({ listener: 'dev-1' }), /unknown/,
    'the LEASE is not a per-device override -- exactly one device may hold it');
  assert.throws(() => validateDeviceWake({ threshold: 0.5 }), /unknown/);
  assert.throws(() => validateDeviceWake({ bargeIn: 'yes' }), /bargeIn/);
  assert.throws(() => validateDeviceWake({ quickRearm: 1 }), /quickRearm/);
});

// --- the per-device override -------------------------------------------------

test('a device stores ONLY the wake keys it overrides', () => {
  // A full copy would freeze the device against the shared default, so a future
  // change to it would never reach a device that had been tuned once.
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  const updated = updateDeviceSettings(dir, device.deviceId, { wake: { bargeIn: false } });
  assert.deepEqual(updated.wake, { bargeIn: false });

  const [stored] = listDevices(dir);
  assert.deepEqual(stored.wake, { bargeIn: false });
  assert.equal(stored.name, 'iPhone', 'and nothing else about the device moved');
});

test('an override of FALSE is a VALUE, not an absence', () => {
  // The exact bug the client had to avoid with `??` instead of `||`: the shared
  // default for quick re-arm is true, so a device turning it off is precisely
  // what a truthiness check drops on the floor.
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  const updated = updateDeviceSettings(dir, device.deviceId, { wake: { quickRearm: false } });
  assert.deepEqual(updated.wake, { quickRearm: false });
  assert.equal(listDevices(dir)[0].wake.quickRearm, false);
});

test('a wake patch MERGES, and null clears one key back to the shared default', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  updateDeviceSettings(dir, device.deviceId, { wake: { bargeIn: false } });
  const both = updateDeviceSettings(dir, device.deviceId, { wake: { quickRearm: false } });
  assert.deepEqual(both.wake, { bargeIn: false, quickRearm: false });

  const cleared = updateDeviceSettings(dir, device.deviceId, { wake: { bargeIn: null } });
  assert.deepEqual(cleared.wake, { quickRearm: false }, 'bargeIn inherits again');
});

test('the audio chain and the wake pair do not disturb each other', () => {
  // They are two independent blocks on one record. Patching one must not touch
  // the other -- the same reason writeVoiceConfig merges section by section.
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  updateDeviceSettings(dir, device.deviceId, { audio: { gain: 0.5 } });
  const after = updateDeviceSettings(dir, device.deviceId, { wake: { bargeIn: false } });

  assert.deepEqual(after.audio, { gain: 0.5 });
  assert.deepEqual(after.wake, { bargeIn: false });
});

test('two devices hold different answers, which is the whole point', () => {
  const dir = tmpConfig();
  const phone = registerDevice(dir, { name: 'iPhone' });
  const desk = registerDevice(dir, { name: 'Desk PC' });

  updateDeviceSettings(dir, phone.deviceId, { wake: { bargeIn: false } });
  updateDeviceSettings(dir, desk.deviceId, { wake: { quickRearm: false } });

  const byId = Object.fromEntries(listDevices(dir).map(d => [d.deviceId, d]));
  assert.deepEqual(byId[phone.deviceId].wake, { bargeIn: false });
  assert.deepEqual(byId[desk.deviceId].wake, { quickRearm: false });
});

test('a SECOND ORIGIN on the same machine sees the same override', () => {
  // The reason this moved off localStorage. Declaring the same NAME from another
  // origin binds it to the same device id, so the tuning is already there --
  // where four browser origins used to hold four separate answers.
  const dir = tmpConfig();
  const first = registerDevice(dir, { name: 'Desk PC' });
  updateDeviceSettings(dir, first.deviceId, { wake: { quickRearm: false } });

  const second = registerDevice(dir, { name: 'desk pc' });   // the LAN origin
  assert.equal(second.deviceId, first.deviceId);
  assert.deepEqual(listDevices(dir)[0].wake, { quickRearm: false });
});

test('a bad wake value and an unknown device are refused, and write nothing', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });

  assert.throws(() => updateDeviceSettings(dir, 'dev-nope', { wake: { bargeIn: false } }),
    (err) => err instanceof CaptureError && err.status === 404);
  assert.throws(() => updateDeviceSettings(dir, device.deviceId, { wake: { bargeIn: 'yes' } }),
    (err) => err instanceof CaptureError && err.status === 400);
  assert.throws(() => updateDeviceSettings(dir, device.deviceId, { wake: 'nope' }),
    (err) => err instanceof CaptureError && err.status === 400);

  assert.deepEqual(listDevices(dir)[0].wake ?? {}, {}, 'a refused patch writes nothing');
});
