/**
 * The per-device SPEECH block on the declared capture-device registry
 * (docs/plans/2026-10-27-tts-per-device-spec.md D2): `speech.autoplay`, whether
 * this browser reads replies aloud for turns it started. Absent = off.
 * Same merge rules as `headset`: an absent key is untouched, null removes a key,
 * `speech: null` drops the block. Temp config dirs only.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import {
  registerDevice, listDevices, updateDeviceSettings, CaptureError,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { validateDeviceSpeech } from '../scripts/core/voice-config.js';

const tmpConfig = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cap-speech-'));

test('validateDeviceSpeech: autoplay boolean only, null/undefined skipped', () => {
  validateDeviceSpeech({ autoplay: true });
  validateDeviceSpeech({ autoplay: false });
  validateDeviceSpeech({ autoplay: null });
  validateDeviceSpeech({ autoplay: undefined });
  validateDeviceSpeech({});
  assert.throws(() => validateDeviceSpeech({ autoplay: 'yes' }), /speech.autoplay must be true or false/);
  assert.throws(() => validateDeviceSpeech({ autoplay: 1 }), /speech.autoplay must be true or false/);
  assert.throws(() => validateDeviceSpeech({ volume: 3 }), /unknown device speech setting: volume/);
});

test('a device stores its speech block beside the others, and a patch merges', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'Laptop' });
  assert.equal(listDevices(dir)[0].speech, undefined, 'absent until set');
  updateDeviceSettings(dir, device.deviceId, { headset: { enabled: true } });
  const on = updateDeviceSettings(dir, device.deviceId, { speech: { autoplay: true } });
  assert.deepEqual(on.speech, { autoplay: true });
  assert.deepEqual(on.headset, { enabled: true }, 'the headset block is untouched');
  assert.deepEqual(listDevices(dir)[0].speech, { autoplay: true });
  const off = updateDeviceSettings(dir, device.deviceId, { speech: { autoplay: false } });
  assert.deepEqual(off.speech, { autoplay: false });
});

test('null on a key removes it; null for the block removes the block', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'Laptop' });
  updateDeviceSettings(dir, device.deviceId, { speech: { autoplay: true } });
  assert.deepEqual(updateDeviceSettings(dir, device.deviceId, { speech: { autoplay: null } }).speech, {});
  updateDeviceSettings(dir, device.deviceId, { speech: { autoplay: true } });
  const cleared = updateDeviceSettings(dir, device.deviceId, { speech: null });
  assert.equal(cleared.speech, undefined);
  assert.equal(listDevices(dir)[0].speech, undefined);
});

test('a non-boolean autoplay or an unknown key is a 400 naming the value and writes nothing', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'Laptop' });
  for (const bad of [{ autoplay: 'yes' }, { volume: 3 }, 'on']) {
    assert.throws(() => updateDeviceSettings(dir, device.deviceId, { speech: bad }),
      (err) => err instanceof CaptureError && err.status === 400, JSON.stringify(bad));
  }
  assert.equal(listDevices(dir)[0].speech, undefined);
});

// -- the PATCH route ----------------------------------------------------------

const servers = [];
after(() => { for (const s of servers) s.close(); });

function routeHarness() {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-speech-caps-'));
  const configDir = tmpConfig();
  const organizerAgent = { run: async () => { throw new Error('not expected here'); } };
  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({ capturesDir, configDir, organizerAgent }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  return (method, urlPath, body) => fetch(`${base}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('PATCH /devices/:id/settings stores, round-trips, refuses and clears a speech block', async () => {
  const req = routeHarness();
  const laptop = await (await req('POST', '/api/captures/devices', { name: 'Laptop' })).json();
  const url = `/api/captures/devices/${laptop.deviceId}/settings`;

  const stored = await req('PATCH', url, { speech: { autoplay: true } });
  assert.equal(stored.status, 200);
  assert.deepEqual((await stored.json()).speech, { autoplay: true });

  const listed = (await (await req('GET', '/api/captures/devices')).json())[0];
  assert.deepEqual(listed.speech, { autoplay: true });

  const bad = await req('PATCH', url, { speech: { autoplay: 'yes' } });
  assert.equal(bad.status, 400);
  const body = await bad.json();
  assert.equal(body.code, 'bad_request');
  assert.match(JSON.stringify(body), /autoplay/);
  const still = (await (await req('GET', '/api/captures/devices')).json())[0];
  assert.deepEqual(still.speech, { autoplay: true }, 'a refused patch stores nothing');

  const cleared = await req('PATCH', url, { speech: null });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).speech, undefined);
});
