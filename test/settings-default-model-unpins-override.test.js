/**
 * Regression test: changing the global "Default LLM Model" in Settings must
 * un-pin any stale chat_model_override, so the Pi chat backend actually adopts
 * the model the user just chose.
 *
 * Root cause (diagnosed 2026-07-18): the Pi chat session resolves its model at
 * creation with chat_model_override (Tier-1) beating default_model (Tier-2)
 * (agent-bootstrap.js resolveDefaultModel). A chat_model_override pinned once
 * via the chat-header picker therefore permanently shadows the Settings default
 * -- "the default model on Pi doesn't take on the model defined in settings".
 * Fix: when a PUT changes default_model, clear chat_model_override (the user
 * setting the global default is an explicit intent to un-pin). Non-destructive:
 * saving the SAME default_model, or any other field, leaves the override alone.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-defmodel-'));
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

const get = async () => (await fetch(base)).json();

test('changing default_model clears a pinned chat_model_override', async () => {
  // Pin an override and set a starting default (as the chat picker + settings would).
  await put({ default_model: 'zen_bridge/big-pickle', chat_model_override: 'llama-swap/ornith-9b' });
  let cfg = await get();
  assert.equal(cfg.chat_model_override, 'llama-swap/ornith-9b', 'precondition: override is pinned');

  // User picks a NEW default model in Settings.
  const res = await put({ default_model: 'anthropic/claude-sonnet-5' });
  assert.equal(res.status, 200);
  cfg = await get();
  assert.equal(cfg.default_model, 'anthropic/claude-sonnet-5');
  assert.equal(cfg.chat_model_override, null, 'override is un-pinned so the new default wins');
});

test('saving the SAME default_model does NOT clear the override', async () => {
  await put({ default_model: 'zen_bridge/big-pickle', chat_model_override: 'llama-swap/ornith-9b' });
  const res = await put({ default_model: 'zen_bridge/big-pickle', max_concurrent_tasks: 2 });
  assert.equal(res.status, 200);
  const cfg = await get();
  assert.equal(cfg.chat_model_override, 'llama-swap/ornith-9b', 'unchanged default must not disturb the override');
});

test('a PUT that omits default_model does NOT clear the override', async () => {
  await put({ default_model: 'zen_bridge/big-pickle', chat_model_override: 'llama-swap/ornith-9b' });
  const res = await put({ max_concurrent_tasks: 3 });
  assert.equal(res.status, 200);
  const cfg = await get();
  assert.equal(cfg.chat_model_override, 'llama-swap/ornith-9b', 'a save that never touches default_model leaves the pin');
});

test('setting default_model when no override is pinned is a harmless no-op on the override', async () => {
  await put({ default_model: 'zen_bridge/big-pickle', chat_model_override: null });
  const res = await put({ default_model: 'anthropic/claude-sonnet-5' });
  assert.equal(res.status, 200);
  const cfg = await get();
  assert.equal(cfg.chat_model_override, null);
});
