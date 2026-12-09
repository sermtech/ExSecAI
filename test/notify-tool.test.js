import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendTelegramMessage } from '../scripts/dashboard/server/lib/notification-service.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

// A temp project root with CONFIG/channels-config.json + advanced-settings.json.
function tmpRoot({ telegram = true, botToken = 'tok', chatId = '123', tier = 'allowed' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-'));
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'channels-config.json'), JSON.stringify({
    telegram: { enabled: telegram, bot_token: botToken, notifications: { default_chat_id: chatId } },
  }));
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), JSON.stringify({
    action_tiers: { system_notification: tier },
  }));
  return { root, configDir };
}

// --- sendTelegramMessage (the generic push helper; sendImpl is the test seam) ---

test('sendTelegramMessage: telegram disabled -> not sent, no send attempted', async () => {
  const { configDir } = tmpRoot({ telegram: false });
  let called = 0;
  const r = await sendTelegramMessage(configDir, 'hi', { sendImpl: async () => { called++; } });
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'telegram-disabled');
  assert.equal(called, 0);
});

test('sendTelegramMessage: no chat id -> not sent', async () => {
  const { configDir } = tmpRoot({ chatId: null });
  const r = await sendTelegramMessage(configDir, 'hi', { sendImpl: async () => {} });
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'no-chat-id');
});

test('sendTelegramMessage: system_notification tier blocked -> not sent', async () => {
  const { configDir } = tmpRoot({ tier: 'blocked' });
  const r = await sendTelegramMessage(configDir, 'hi', { sendImpl: async () => {} });
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'blocked');
});

test('sendTelegramMessage: configured -> sends exactly once with (chatId, text)', async () => {
  const { configDir } = tmpRoot();
  const calls = [];
  const r = await sendTelegramMessage(configDir, 'hello', { sendImpl: async (cid, t) => calls.push([cid, t]) });
  assert.equal(r.sent, true);
  assert.deepEqual(calls, [['123', 'hello']]);
});

test('sendTelegramMessage: explicit chatId opt overrides default', async () => {
  const { configDir } = tmpRoot();
  const calls = [];
  await sendTelegramMessage(configDir, 'hey', { chatId: '999', sendImpl: async (cid, t) => calls.push([cid, t]) });
  assert.deepEqual(calls, [['999', 'hey']]);
});

// --- the notify agent tool (wires to sendTelegramMessage via projectRoot/CONFIG) ---

test('notify tool: registered and wired; disabled config -> not-sent, never throws', async () => {
  const { root } = tmpRoot({ telegram: false });
  const tools = createSharedAgentTools(root);
  const notify = tools.find((t) => t.name === 'notify');
  assert.ok(notify, 'notify tool is registered');
  const out = await notify.execute('call-1', { text: 'ping' });
  assert.match(out.content[0].text, /not sent|telegram-disabled/i);
});

// A not-sent result must be LOUD: it names the settings file it read and is logged.
// Incident 2026-10-01: a workspace chat read the wrong CONFIG, got a bare
// "telegram-disabled" described as a safe no-op, and the agent spent hours
// searching the disk for a bot token while nothing reached the server log.
test('notify tool: a not-sent result names the settings file it read, and is logged', async () => {
  const { root, configDir } = tmpRoot({ telegram: false });
  const logged = [];
  const tools = createSharedAgentTools(root, { logFn: (...a) => logged.push(a.join(' ')) });
  const notify = tools.find((t) => t.name === 'notify');
  const out = await notify.execute('call-2', { text: 'ping' });
  const file = path.join(configDir, 'channels-config.json');
  assert.ok(out.content[0].text.includes(file), `result names ${file}: ${out.content[0].text}`);
  assert.match(out.content[0].text, /telegram-disabled/);
  assert.ok(logged.some((l) => l.includes('telegram-disabled') && l.includes(file)), `logged: ${JSON.stringify(logged)}`);
});

test('notify tool: its description no longer calls a failure a safe no-op', () => {
  const { root } = tmpRoot();
  const notify = createSharedAgentTools(root).find((t) => t.name === 'notify');
  assert.doesNotMatch(notify.description, /no-op/i);
});
