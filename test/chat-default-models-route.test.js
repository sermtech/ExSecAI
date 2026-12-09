/**
 * GET /api/chat/default-models (chat UX plan F, 2026-10-29): what a Pi chat with NO
 * model of its own runs on, so the composer can say "Default (<model>)" instead of
 * "Default model". The pi fallback lives in ~/.pi/agent/settings.json, which only the
 * server can read; the rule is core/model-catalog.js#selectModelTier, the same tiers
 * resolveConfiguredModel resolves a session with.
 *
 * `chat_model_override` is deliberately NOT a tier here: the main chat already
 * reports it as the chat's model (`chat_history.chatModel`), and a workspace chat
 * never reads it, so a chat whose model is null runs on default_model, then pi's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { createChatRestRouter } from '../scripts/dashboard/server/routes/realtime/chat.js';

function rootWith(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-defaults-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONFIG', 'advanced-settings.json'), JSON.stringify(settings));
  return dir;
}

const piSettings = (provider, model) => () => ({ getDefaultProvider: () => provider, getDefaultModel: () => model });

async function getDefaults(root, piSettingsFor) {
  const app = express();
  app.use('/api/chat', createChatRestRouter(root, { mainChats: null, getChatSettingsManager: () => null, piSettingsFor }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/chat/default-models`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

test('names the Settings default_model, not the main chat override', async () => {
  const root = rootWith({ default_model: 'pool/deepseek-flash', chat_model_override: 'pool/glm-flash' });
  const { status, body } = await getDefaults(root, piSettings('hub', 'other'));
  assert.equal(status, 200);
  assert.deepEqual(body, { pi: 'pool/deepseek-flash' });
});

test('falls to pi\'s own settings.json default when Settings names none', async () => {
  const { body } = await getDefaults(rootWith({}), piSettings('hub', 'qwen-local'));
  assert.deepEqual(body, { pi: 'hub/qwen-local' });
});

test('null when nothing is configured anywhere (a pi chat would refuse to start)', async () => {
  const { body } = await getDefaults(rootWith({}), piSettings(undefined, undefined));
  assert.deepEqual(body, { pi: null });
});

test('the pi settings are read for THIS router\'s root', async () => {
  const root = rootWith({});
  const seen = [];
  await getDefaults(root, (r) => { seen.push(r); return { getDefaultProvider: () => null, getDefaultModel: () => null }; });
  assert.deepEqual(seen, [root]);
});
