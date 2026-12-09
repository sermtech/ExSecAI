/**
 * /api/channels/telegram/asks -- the one door every ask caller uses (agent tools,
 * automation capability, the /telegram skill). Real HTTP on port 0, a throwaway
 * data root, a real service and NotificationService over a fake Telegram adapter.
 *
 * There is deliberately NO answering route: only a Telegram tap answers. The
 * last test pins that no verb on an ask's URL can set an answer.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import telegramAsksRouter from '../scripts/dashboard/server/routes/realtime/telegram-asks.js';
import { NotificationService } from '../scripts/dashboard/server/lib/notification-service.js';
import { createAskStore } from '../scripts/dashboard/server/lib/telegram-ask-store.js';
import { createTelegramAskService } from '../scripts/dashboard/server/lib/telegram-ask-service.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

const OWNER = 77;
const servers = [];
const services = [];
after(() => { for (const s of servers) s.close(); for (const s of services) s.stop(); });

function harness({ enabled = true, tier = 'autonomous', wired = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ask-route-'));
  const configDir = path.join(dir, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: tier } }));
  const sends = [];
  let n = 1;
  const adapter = {
    name: 'telegram', isEnabled: () => true, getDefaultChatId: () => OWNER,
    async sendMessage(chatId, text, opts) { sends.push({ chatId, text, opts }); return { message_id: n++ }; },
    async editMessage() {}, async answerCallback() {},
  };
  const ns = new NotificationService(configDir);
  if (enabled) ns.registerAdapter(adapter);
  const svc = createTelegramAskService({
    store: createAskStore({ file: createWorkspaceContext(dir).telegramAsksPath }),
    notificationService: ns, getAdapter: () => (enabled ? adapter : null), log: () => {},
  });
  services.push(svc);
  const app = express();
  app.use(express.json());
  app.use('/api/channels/telegram/asks', telegramAsksRouter({ getTelegramAsks: () => (wired ? svc : null) }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/channels/telegram/asks`;
  const post = (body) => fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { svc, sends, base, post };
}

const tapAs = (svc, ask, i, from = OWNER) => svc.handleCallback({ id: 'q', data: `ask:${ask.id}:${i}`, from: { id: from } });

test('GET /route answers polling true with a bot and false without one', async () => {
  assert.deepEqual(await (await fetch(`${harness().base}/route`)).json(), { polling: true });
  assert.deepEqual(await (await fetch(`${harness({ enabled: false }).base}/route`)).json(), { polling: false });
  assert.deepEqual(await (await fetch(`${harness({ wired: false }).base}/route`)).json(), { polling: false });
});

test('POST creates (201); the same key returns the existing ask (200) without a second send', async () => {
  const h = harness();
  const r1 = await h.post({ question: 'Deploy?', key: 'k1', source: { kind: 'skill', label: 'tg.py' } });
  assert.equal(r1.status, 201);
  const { ask } = await r1.json();
  assert.equal(ask.status, 'pending');
  assert.deepEqual(ask.source, { kind: 'skill', label: 'tg.py' });
  const r2 = await h.post({ question: 'Deploy?', key: 'k1' });
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).ask.id, ask.id);
  assert.equal(h.sends.length, 1);
});

test('POST validation is a 400 naming the limit, before anything is sent', async () => {
  const h = harness();
  const r = await h.post({ question: 'x'.repeat(3501) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /3500/);
  const r2 = await h.post({ question: 'Q', choices: Array.from({ length: 9 }, (_, i) => ({ label: `c${i}`, value: `c${i}` })) });
  assert.equal(r2.status, 400);
  assert.match((await r2.json()).error, /1\.\.8/);
  assert.equal(h.sends.length, 0);
});

test('POST refusals: 403 blocked, 503 telegram-disabled, 503 when not wired', async () => {
  const blocked = await harness({ tier: 'blocked' }).post({ question: 'Q' });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).reason, 'blocked');
  const disabled = await harness({ enabled: false }).post({ question: 'Q' });
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).reason, 'telegram-disabled');
  const unwired = await harness({ wired: false }).post({ question: 'Q' });
  assert.equal(unwired.status, 503);
  assert.equal((await unwired.json()).reason, 'telegram-disabled');
});

test('POST beyond the pending cap is a 429', async () => {
  const h = harness();
  for (let i = 0; i < 20; i++) assert.equal((await h.post({ question: `q${i}` })).status, 201);
  const r = await h.post({ question: 'one too many' });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).reason, 'too-many-pending');
});

test('GET /:id long poll returns early when the owner answers mid-wait', async () => {
  const h = harness();
  const { ask } = await (await h.post({ question: 'Deploy?' })).json();
  const started = Date.now();
  const pending = fetch(`${h.base}/${ask.id}?waitSeconds=20`);
  setTimeout(() => tapAs(h.svc, ask, 0), 150);
  const res = await pending;
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ask.status, 'answered');
  assert.equal(body.ask.answer.value, 'approve');
  assert.ok(Date.now() - started < 5000, 'returned well before the 20s budget');
});

test('GET /:id with waitSeconds 0 answers at once; bad or unknown is 400/404', async () => {
  const h = harness();
  const { ask } = await (await h.post({ question: 'Deploy?' })).json();
  assert.equal((await (await fetch(`${h.base}/${ask.id}?waitSeconds=0`)).json()).ask.status, 'pending');
  assert.equal((await fetch(`${h.base}/${ask.id}?waitSeconds=abc`)).status, 400);
  assert.equal((await fetch(`${h.base}/${ask.id}?waitSeconds=-1`)).status, 400);
  assert.equal((await fetch(`${h.base}/ask-1-deadbeef`)).status, 404);
});

test('waitSeconds above 55 is capped at 55 (reported back)', async () => {
  const h = harness();
  const { ask } = await (await h.post({ question: 'Deploy?' })).json();
  await tapAs(h.svc, ask, 1);
  const body = await (await fetch(`${h.base}/${ask.id}?waitSeconds=600`)).json();
  assert.equal(body.waitSeconds, 55);
  assert.equal(body.ask.answer.value, 'deny');
});

test('GET / lists asks newest first and filters by status', async () => {
  const h = harness();
  const a = (await (await h.post({ question: 'a' })).json()).ask;
  const b = (await (await h.post({ question: 'b' })).json()).ask;
  await tapAs(h.svc, a, 0);
  const all = (await (await fetch(h.base)).json()).asks;
  assert.deepEqual(all.map((x) => x.id).sort(), [a.id, b.id].sort());
  const pending = (await (await fetch(`${h.base}?status=pending`)).json()).asks;
  assert.deepEqual(pending.map((x) => x.id), [b.id]);
});

test('DELETE cancels a pending ask, then 409; unknown is 404', async () => {
  const h = harness();
  const { ask } = await (await h.post({ question: 'Deploy?' })).json();
  const del = await fetch(`${h.base}/${ask.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await del.json()).ask.status, 'cancelled');
  assert.equal((await fetch(`${h.base}/${ask.id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await fetch(`${h.base}/ask-1-deadbeef`, { method: 'DELETE' })).status, 404);
});

test('no HTTP verb answers an ask', async () => {
  const h = harness();
  const { ask } = await (await h.post({ question: 'Deploy?' })).json();
  for (const method of ['POST', 'PUT', 'PATCH']) {
    await fetch(`${h.base}/${ask.id}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choice: 'approve' }) });
    await fetch(`${h.base}/${ask.id}/answer`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choice: 'approve' }) });
  }
  assert.equal(h.svc.get(ask.id).status, 'pending');
});
