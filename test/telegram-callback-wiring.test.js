/**
 * channels/telegram.js -- the dashboard's Grammy bot delivers button taps
 * (`callback_query`) to the ask service, and recovers its polling after a 409.
 *
 * A real Grammy `Bot` with a fixed `botInfo` (no getMe) and an API transformer
 * that records calls instead of reaching Telegram; `bot.start` is stubbed, and
 * updates are fed through `bot.handleUpdate`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bot } from 'grammy';
import { setupTelegram } from '../scripts/dashboard/server/channels/telegram.js';

const BOT_INFO = {
  id: 1, is_bot: true, first_name: 'Test', username: 'test_bot',
  can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
  can_connect_to_business: false, has_main_web_app: false,
};

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cb-wiring-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: '123:abc', allowed_user_ids: [42] },
  }));
  return dir;
}

const fakeRouter = { registerChannel() {} };

function recordingBotFactory({ startImpl } = {}) {
  const apiCalls = [];
  let bot;
  const makeBot = (token) => {
    bot = new Bot(token, { botInfo: BOT_INFO });
    bot.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload });
      return { ok: true, result: true };
    });
    bot.start = startImpl ? startImpl : async () => {};
    return bot;
  };
  return { makeBot, apiCalls, getBot: () => bot };
}

function callbackUpdate(data, fromId = 42) {
  return {
    update_id: 1,
    callback_query: {
      id: 'cbq-1', chat_instance: 'x', data,
      from: { id: fromId, is_bot: false, first_name: 'Owner' },
    },
  };
}

test('a callback_query reaches onCallbackQuery with the query', async () => {
  const f = recordingBotFactory();
  const seen = [];
  const tg = setupTelegram(root(), fakeRouter, {
    makeBot: f.makeBot,
    onCallbackQuery: async (q) => { seen.push(q); return true; },
  });
  await f.getBot().handleUpdate(callbackUpdate('ask:ask-1-abcdef01:0'));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].data, 'ask:ask-1-abcdef01:0');
  assert.equal(seen[0].from.id, 42);
  // The service answered it, so the channel does not answer it a second time.
  assert.equal(f.apiCalls.filter((c) => c.method === 'answerCallbackQuery').length, 0);
  tg.stop();
});

test('a query the service does not handle still gets an empty answerCallbackQuery', async () => {
  const f = recordingBotFactory();
  const tg = setupTelegram(root(), fakeRouter, { makeBot: f.makeBot, onCallbackQuery: async () => false });
  await f.getBot().handleUpdate(callbackUpdate('other:1'));
  const answers = f.apiCalls.filter((c) => c.method === 'answerCallbackQuery');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].payload.callback_query_id, 'cbq-1');
  tg.stop();
});

test('with no service wired the spinner is still stopped', async () => {
  const f = recordingBotFactory();
  const tg = setupTelegram(root(), fakeRouter, { makeBot: f.makeBot });
  await f.getBot().handleUpdate(callbackUpdate('ask:ask-1-abcdef01:0'));
  assert.equal(f.apiCalls.filter((c) => c.method === 'answerCallbackQuery').length, 1);
  tg.stop();
});

test('polling is restarted after a 409, at most 3 times', async () => {
  let starts = 0;
  const conflict = Object.assign(new Error('Conflict: terminated by other getUpdates request'), { error_code: 409 });
  const f = recordingBotFactory({ startImpl: async () => { starts++; throw conflict; } });
  const tg = setupTelegram(root(), fakeRouter, { makeBot: f.makeBot, pollRetryDelayMs: 1 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(starts, 4); // the first start plus three restarts
  tg.stop();
});

test('a non-409 polling failure is not retried', async () => {
  let starts = 0;
  const unauthorized = Object.assign(new Error('Unauthorized'), { error_code: 401 });
  const f = recordingBotFactory({ startImpl: async () => { starts++; throw unauthorized; } });
  const tg = setupTelegram(root(), fakeRouter, { makeBot: f.makeBot, pollRetryDelayMs: 1 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(starts, 1);
  tg.stop();
});
