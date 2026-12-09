/**
 * TDD tests for the server-persisted "audio feedback chime" flag:
 * chime_on_finish_enabled in GET/PUT /api/settings.
 *
 * The chime plays a short beep when a chat reply finishes streaming. The
 * setting is stored server-side (advanced-settings.json) so it is ONE value
 * for the whole server, shared across every browser/device -- not per-browser
 * localStorage. It defaults ON (via DEFAULT_SETTINGS) and must be validated as
 * a boolean on write. Runs RED until the default is added to
 * default-settings.js and the validator entry to settings.js.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-chime-'));
const { default: settingsRouter } = await import('../scripts/dashboard/server/routes/system/settings.js');

const app = express();
app.use(express.json());
app.use('/api/settings', settingsRouter(configDir));

let server;
let base;

before(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/settings`;
});

after(() => {
  server.close();
  try { fs.rmSync(configDir, { recursive: true }); } catch { /* ignore */ }
});

function put(body) {
  return fetch(base, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('GET /api/settings defaults chime_on_finish_enabled to true on a fresh config', async () => {
  const res = await fetch(base);
  assert.equal(res.status, 200);
  const cfg = await res.json();
  assert.equal(cfg.chime_on_finish_enabled, true, 'chime defaults ON');
});

test('PUT /api/settings can turn the chime off and it reads back', async () => {
  const res = await put({ chime_on_finish_enabled: false });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  const after = await (await fetch(base)).json();
  assert.equal(after.chime_on_finish_enabled, false);
});

test('PUT /api/settings can turn the chime back on', async () => {
  await put({ chime_on_finish_enabled: false });
  const res = await put({ chime_on_finish_enabled: true });
  assert.equal(res.status, 200);
  const after = await (await fetch(base)).json();
  assert.equal(after.chime_on_finish_enabled, true);
});

test('PUT /api/settings with a non-boolean chime_on_finish_enabled is rejected with 400', async () => {
  const res = await put({ chime_on_finish_enabled: 'yes' });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.ok(json.error, 'response must include an error field');
});
