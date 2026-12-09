/**
 * `notify` -- the first capability that reaches OUTSIDE this machine.
 *
 * The load-bearing test in this file is "a run that could not send leaves the key
 * free". Everything else here is plumbing; that one is the difference between an
 * at-most-once guarantee and a permanently silenced notification. It is mutation
 * proved: making the claim unconditional (never releasing it) makes that test,
 * and only that test, fail.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createNotify } from '../scripts/supervisor/automation-notify.js';
import { NOTIFIES_DIR } from '../scripts/supervisor/automation-capabilities.js';

const KEY = 'credential-canary|schedule:canary@2026-09-10T06:00:00.000Z|alert';

/**
 * A throwaway CONFIG dir. `telegram: false` omits `channels-config.json`
 * entirely, which is the state of a fresh data root and the state a live smoke
 * run finds -- so it is the case worth testing, not an invented one.
 */
function seed(t, { telegram = true, tier = 'approval_required' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-notify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  if (telegram) {
    fs.writeFileSync(path.join(configDir, 'channels-config.json'), JSON.stringify({
      telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
    }));
  }
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), JSON.stringify({
    action_tiers: { system_notification: tier },
  }));
  return { configDir, notifiesDir: path.join(root, NOTIFIES_DIR) };
}

function notifier(dirs, sent) {
  return createNotify({
    ...dirs,
    sendImpl: async (chatId, text) => { sent.push({ chatId, text }); },
  });
}

test('a key is spent by a SEND, so the same key never sends twice', async (t) => {
  const dirs = seed(t);
  const sent = [];
  const notify = notifier(dirs, sent);

  assert.deepEqual(await notify(KEY, 'the canary is dead'), { sent: true });
  assert.deepEqual(await notify(KEY, 'the canary is dead'), { sent: false, reason: 'already-notified' });

  assert.equal(sent.length, 1, 'the owner got exactly one message');
  assert.deepEqual(sent[0], { chatId: '4242', text: 'the canary is dead' });
});

test('a run that could NOT send leaves the key free for a later one', async (t) => {
  // THE GUARD. `sendTelegramMessage` returns { sent:false } without throwing when
  // the channel is off, and recording the key there would suppress the real
  // notification forever -- silently, and indistinguishably from having sent it.
  const off = seed(t, { telegram: false });
  const sent = [];
  assert.deepEqual(
    await notifier(off, sent)(KEY, 'the canary is dead'),
    { sent: false, reason: 'telegram-disabled' },
  );
  assert.deepEqual(sent, []);
  assert.equal(fs.existsSync(off.notifiesDir) && fs.readdirSync(off.notifiesDir).length > 0, false,
    'nothing was recorded, so nothing was spent');

  // The same key, once the channel is on: the message the owner was owed arrives.
  const on = seed(t);
  fs.mkdirSync(on.notifiesDir, { recursive: true });
  assert.deepEqual(await notifier(on, sent)(KEY, 'the canary is dead'), { sent: true });
  assert.equal(sent.length, 1);
});

test('a BLOCKED action tier is a non-send, not a claim', async (t) => {
  const dirs = seed(t, { tier: 'blocked' });
  const sent = [];
  assert.deepEqual(await notifier(dirs, sent)(KEY, 'x'), { sent: false, reason: 'blocked' });
  assert.deepEqual(sent, []);
  assert.equal(fs.existsSync(dirs.notifiesDir) && fs.readdirSync(dirs.notifiesDir).length > 0, false);
});

test('a send that THROWS inside the channel also leaves the key free', async (t) => {
  // `sendTelegramMessage` converts a throw into { sent:false, reason: message }.
  // A network blip must not cost the owner the notification permanently.
  const dirs = seed(t);
  const notify = createNotify({ ...dirs, sendImpl: async () => { throw new Error('ETIMEDOUT'); } });
  assert.deepEqual(await notify(KEY, 'x'), { sent: false, reason: 'ETIMEDOUT' });

  const sent = [];
  assert.deepEqual(await notifier(dirs, sent)(KEY, 'x'), { sent: true }, 'the retry got through');
});

test('two different keys both send', async (t) => {
  const dirs = seed(t);
  const sent = [];
  const notify = notifier(dirs, sent);
  await notify(`${KEY}:a`, 'one');
  await notify(`${KEY}:b`, 'two');
  assert.deepEqual(sent.map((s) => s.text), ['one', 'two']);
});

test('the record on disk names the key and the text a human would look for', async (t) => {
  const dirs = seed(t);
  await notifier(dirs, [])(KEY, 'the canary is dead');
  const files = fs.readdirSync(dirs.notifiesDir);
  assert.equal(files.length, 1);
  const record = JSON.parse(fs.readFileSync(path.join(dirs.notifiesDir, files[0]), 'utf8'));
  assert.equal(record.key, KEY);
  assert.equal(record.kind, 'notify');
  assert.equal(record.text, 'the canary is dead');
  assert.match(record.at, /^\d{4}-\d{2}-\d{2}T/);
});

test('notify refuses a call with no key, and one with no text', async (t) => {
  const dirs = seed(t);
  const notify = notifier(dirs, []);
  await assert.rejects(() => notify('', 'x'), /needs an idempotency key/);
  await assert.rejects(() => notify(KEY, ''), /needs a non-empty message/);
});
