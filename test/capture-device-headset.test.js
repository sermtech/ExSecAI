/**
 * The per-device HEADSET block on the declared capture-device registry
 * (docs/plans/2026-10-21-headset-button.md): whether this browser treats the
 * headset's play/pause as the composer mic, and where the transcript goes.
 * Per device for the same reason as the wake pair: the phone and the desk PC
 * want different answers, and localStorage is per origin.
 *
 * Same merge rules as the `wake` block (an absent key is untouched, a key set
 * to null is removed), plus `headset: null` drops the whole block.
 * Temp config dirs only.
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

const tmpConfig = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cap-headset-'));

test('a device stores its headset block beside wake, and a patch merges', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });
  updateDeviceSettings(dir, device.deviceId, { wake: { bargeIn: false } });
  updateDeviceSettings(dir, device.deviceId, { headset: { enabled: true } });
  const both = updateDeviceSettings(dir, device.deviceId, { headset: { output: 'composer_send' } });
  assert.deepEqual(both.headset, { enabled: true, output: 'composer_send' });
  assert.deepEqual(both.wake, { bargeIn: false }, 'the wake block is untouched');
  assert.deepEqual(listDevices(dir)[0].headset, { enabled: true, output: 'composer_send' });
});

test('null on a key removes it; null for the block removes the block', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });
  updateDeviceSettings(dir, device.deviceId, { headset: { enabled: true, output: 'composer' } });
  assert.deepEqual(updateDeviceSettings(dir, device.deviceId, { headset: { output: null } }).headset, { enabled: true });
  const cleared = updateDeviceSettings(dir, device.deviceId, { headset: null });
  assert.equal(cleared.headset, undefined);
  assert.equal(listDevices(dir)[0].headset, undefined);
});

test('a bad output or an unknown key is refused as a 400 and writes nothing', () => {
  const dir = tmpConfig();
  const device = registerDevice(dir, { name: 'iPhone' });
  for (const bad of [{ output: 'paste' }, { enabled: 'yes' }, { volume: 3 }, 'on']) {
    assert.throws(() => updateDeviceSettings(dir, device.deviceId, { headset: bad }),
      (err) => err instanceof CaptureError && err.status === 400, JSON.stringify(bad));
  }
  assert.equal(listDevices(dir)[0].headset, undefined);
});

// -- the PATCH route ----------------------------------------------------------

const servers = [];
after(() => { for (const s of servers) s.close(); });

function routeHarness() {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-headset-caps-'));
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

test('PATCH /devices/:id/settings stores, clears and refuses a headset block', async () => {
  const req = routeHarness();
  const phone = await (await req('POST', '/api/captures/devices', { name: 'iPhone' })).json();
  const url = `/api/captures/devices/${phone.deviceId}/settings`;

  const stored = await req('PATCH', url, { headset: { enabled: true, output: 'composer' } });
  assert.equal(stored.status, 200);
  assert.deepEqual((await stored.json()).headset, { enabled: true, output: 'composer' });

  const listed = (await (await req('GET', '/api/captures/devices')).json())[0];
  assert.deepEqual(listed.headset, { enabled: true, output: 'composer' });

  const bad = await req('PATCH', url, { headset: { output: 'paste_enter' } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_request');

  const cleared = await req('PATCH', url, { headset: null });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).headset, undefined);
});
