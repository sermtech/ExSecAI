/**
 * TDD tests for the "hide nav pages" feature: hidden_pages in PUT/GET
 * /api/settings.
 *
 * hidden_pages is a string[] of route paths the sidebar/palette should omit.
 * It defaults (via DEFAULT_SETTINGS) to ['/analytics','/agents','/skills'] and
 * must be validated as an array on write. Tests run RED until the default is
 * added to default-settings.js and the validator entry to settings.js.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-hidden-'));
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

test('GET /api/settings returns the default pre-hidden set on a fresh config', async () => {
  const res = await fetch(base);
  assert.equal(res.status, 200);
  const cfg = await res.json();
  assert.ok(Array.isArray(cfg.hidden_pages), 'hidden_pages must be an array');
  assert.deepEqual(
    [...cfg.hidden_pages].sort(),
    ['/agents', '/analytics', '/skills'],
    'Analytics, Agents and Skills are hidden by default',
  );
});

test('PUT /api/settings with a hidden_pages array persists and reads back', async () => {
  const res = await put({ hidden_pages: ['/tasks', '/memory'] });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  const after = await (await fetch(base)).json();
  assert.deepEqual(after.hidden_pages, ['/tasks', '/memory']);
});

test('PUT /api/settings with an empty hidden_pages array is accepted (show everything)', async () => {
  const res = await put({ hidden_pages: [] });
  assert.equal(res.status, 200);
  const after = await (await fetch(base)).json();
  assert.deepEqual(after.hidden_pages, []);
});

test('PUT /api/settings with a non-array hidden_pages is rejected with 400', async () => {
  const res = await put({ hidden_pages: '/analytics' });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.ok(json.error, 'response must include an error field');
});
