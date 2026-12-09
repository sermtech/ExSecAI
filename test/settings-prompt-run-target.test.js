/**
 * prompt_run_target in GET/PUT /api/settings: where a saved prompt's Run button
 * sends it when clicked plainly -- the chat on screen ('current'), the General
 * main chat ('general'), or a new chat in the current project ('new'). The
 * Prompts page's split button remembers the last pick here, server-side, so
 * every address the dashboard answers on (localhost, LAN, Tailscale, HTTPS)
 * agrees; localStorage is per origin and would not.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-prompt-target-'));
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
  fs.rmSync(configDir, { recursive: true });
});

function put(body) {
  return fetch(base, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('defaults to the chat on screen on a fresh config', async () => {
  const cfg = await (await fetch(base)).json();
  assert.equal(cfg.prompt_run_target, 'current');
});

for (const target of ['general', 'new', 'current']) {
  test(`stores and reads back '${target}'`, async () => {
    const res = await put({ prompt_run_target: target });
    assert.equal(res.status, 200);
    const cfg = await (await fetch(base)).json();
    assert.equal(cfg.prompt_run_target, target);
  });
}

test('refuses a target that is not one of the three', async () => {
  const res = await put({ prompt_run_target: 'elsewhere' });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.match(json.error, /prompt_run_target/);
});
