/**
 * telegram-ask-service.js -- sending an ask, receiving the owner's tap, expiry and
 * restart survival. A REAL NotificationService (so the tier gate and rate limit are
 * the shipped ones) over a fake Telegram adapter, with an injected clock and timers.
 *
 * Fixtures deliberately vary: default AND custom choices, asks created before AND
 * after a simulated restart, so the cases do not all share one shape.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NotificationService } from '../scripts/dashboard/server/lib/notification-service.js';
import { createAskStore } from '../scripts/dashboard/server/lib/telegram-ask-store.js';
import { createTelegramAskService, AskError } from '../scripts/dashboard/server/lib/telegram-ask-service.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

const OWNER = 6081958371;

function fakeAdapter({ sendError = null, editError = null } = {}) {
  const calls = { sends: [], edits: [], toasts: [] };
  let nextId = 100;
  return {
    calls,
    name: 'telegram',
    isEnabled: () => true,
    getDefaultChatId: () => OWNER,
    async sendMessage(chatId, text, opts) {
      if (sendError) throw sendError;
      calls.sends.push({ chatId, text, opts });
      return { message_id: nextId++ };
    },
    async sendDocument() { throw new Error('not used'); },
    async editMessage(chatId, messageId, text, opts) {
      if (editError) throw editError;
      calls.edits.push({ chatId, messageId, text, opts });
    },
    async answerCallback(id, text) { calls.toasts.push({ id, text }); },
  };
}

function fakeClock(start = 1_000_000) {
  let t = start;
  const timers = new Set();
  return {
    now: () => t,
    setTimer(fn, ms) { const h = { at: t + ms, fn }; timers.add(h); return h; },
    clearTimer(h) { timers.delete(h); },
    pending: () => timers.size,
    async advance(ms) {
      t += ms;
      for (const h of [...timers].sort((a, b) => a.at - b.at)) {
        if (h.at <= t) { timers.delete(h); await h.fn(); }
      }
    },
  };
}

function harness({ tier = 'autonomous', adapter = fakeAdapter(), enabled = true, root = null, clock = fakeClock() } = {}) {
  const dir = root || fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ask-svc-'));
  const configDir = path.join(dir, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: tier } }));
  const ns = new NotificationService(configDir);
  if (enabled) ns.registerAdapter(adapter);
  const store = createAskStore({ file: createWorkspaceContext(dir).telegramAsksPath });
  const svc = createTelegramAskService({
    store, notificationService: ns, getAdapter: () => (enabled ? adapter : null),
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, log: () => {},
  });
  return { dir, svc, store, adapter, clock };
}

const tap = (ask, i, fromId = OWNER, qid = 'cbq-1') => ({ id: qid, data: ask.choices && `ask:${ask.id}:${i}`, from: { id: fromId } });

test('default choices: Approve/Deny on one row, callback_data <= 64 bytes, record created after the send', async () => {
  const { svc, adapter } = harness();
  const { created, ask } = await svc.ask({ question: 'Deploy build 42?' });
  assert.equal(created, true);
  assert.equal(ask.status, 'pending');
  assert.equal(ask.chatId, OWNER);
  assert.equal(ask.messageId, 100);
  assert.deepEqual(ask.choices.map((c) => c.value), ['approve', 'deny']);
  const send = adapter.calls.sends[0];
  assert.equal(send.text, 'Deploy build 42?');
  const rows = send.opts.reply_markup.inline_keyboard;
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].map((b) => b.text), ['Approve', 'Deny']);
  for (const b of rows[0]) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
});

test('custom choices: more than three go one per row, in order', async () => {
  const { svc, adapter } = harness();
  const choices = [{ label: '9am', value: 'nine' }, { label: '2pm', value: 'two' }, { label: '5pm', value: 'five' }, { label: 'Skip', value: 'skip' }];
  await svc.ask({ question: 'Which slot?', choices });
  const rows = adapter.calls.sends[0].opts.reply_markup.inline_keyboard;
  assert.deepEqual(rows.map((r) => r.map((b) => b.text)), [['9am'], ['2pm'], ['5pm'], ['Skip']]);
});

test('owner tap answers, toasts, wakes a waiter and edits the message without buttons', async () => {
  const { svc, adapter, store } = harness();
  const { ask } = await svc.ask({ question: 'Which slot?', choices: [{ label: '9am', value: 'nine' }, { label: '2pm', value: 'two' }] });
  const waiting = svc.waitFor(ask.id, 60_000);
  assert.equal(await svc.handleCallback(tap(ask, 1)), true);
  const settled = await waiting;
  assert.equal(settled.status, 'answered');
  assert.equal(settled.answer.value, 'two');
  assert.deepEqual(adapter.calls.toasts, [{ id: 'cbq-1', text: 'Recorded: 2pm' }]);
  const edit = adapter.calls.edits[0];
  assert.equal(edit.messageId, ask.messageId);
  assert.match(edit.text, /^Which slot\?\n\n2pm -- \d\d:\d\d$/);
  assert.equal(edit.opts.removeKeyboard, true);
  assert.equal(store.get(ask.id, Date.now()).messageClosed, true);
});

test('double tap: the answer stays the first, the second toast says so', async () => {
  const { svc, adapter } = harness();
  const { ask } = await svc.ask({ question: 'Deploy?' });
  // Both taps start before either finishes -- the claim must happen before any await.
  await Promise.all([svc.handleCallback(tap(ask, 0, OWNER, 'q1')), svc.handleCallback(tap(ask, 1, OWNER, 'q2'))]);
  assert.equal(svc.get(ask.id).answer.value, 'approve');
  assert.deepEqual(adapter.calls.toasts.map((t) => t.text).sort(), ['Already answered: Approve', 'Recorded: Approve']);
  assert.equal(adapter.calls.edits.length, 1);
});

test('a stranger tap records nothing and is told only the owner can answer', async () => {
  const { svc, adapter } = harness();
  const { ask } = await svc.ask({ question: 'Deploy?' });
  await svc.handleCallback(tap(ask, 0, 12345));
  assert.equal(svc.get(ask.id).status, 'pending');
  assert.deepEqual(adapter.calls.toasts.map((t) => t.text), ['Only the owner can answer this']);
  assert.equal(adapter.calls.edits.length, 0);
});

test('an unknown ask id gets "no longer waiting"; a non-ask prefix is not handled', async () => {
  const { svc, adapter } = harness();
  assert.equal(await svc.handleCallback({ id: 'q', data: 'ask:ask-1-deadbeef:0', from: { id: OWNER } }), true);
  assert.deepEqual(adapter.calls.toasts.map((t) => t.text), ['This question is no longer waiting']);
  assert.equal(await svc.handleCallback({ id: 'q', data: 'other:1', from: { id: OWNER } }), false);
  assert.equal(adapter.calls.toasts.length, 1);
});

test('expiry timer: the ask expires, the message says so, a later tap records nothing', async () => {
  const { svc, adapter, clock } = harness();
  const { ask } = await svc.ask({ question: 'Deploy?', timeoutMinutes: 60 });
  const waiting = svc.waitFor(ask.id, 2 * 3600_000);
  await clock.advance(60 * 60_000);
  const settled = await waiting;
  assert.equal(settled.status, 'expired');
  assert.equal(settled.answer, null);
  assert.match(adapter.calls.edits[0].text, /Expired -- no answer$/);
  await svc.handleCallback(tap(ask, 0));
  assert.deepEqual(adapter.calls.toasts.map((t) => t.text), ['This question has expired']);
  assert.equal(svc.get(ask.id).status, 'expired');
});

test('waitFor returns the still-pending record when its budget runs out', async () => {
  const { svc, clock } = harness();
  const { ask } = await svc.ask({ question: 'Deploy?' });
  const waiting = svc.waitFor(ask.id, 240_000);
  await clock.advance(240_000);
  assert.equal((await waiting).status, 'pending');
});

test('same key: no second message, the first ask (and its answer) comes back', async () => {
  const { svc, adapter } = harness();
  const first = await svc.ask({ question: 'Deploy?', key: 'inbox-triage:msg-abc' });
  await svc.handleCallback(tap(first.ask, 1));
  const [a, b] = await Promise.all([
    svc.ask({ question: 'Deploy?', key: 'inbox-triage:msg-abc' }),
    svc.ask({ question: 'Deploy?', key: 'inbox-triage:msg-abc' }),
  ]);
  assert.equal(a.created, false);
  assert.equal(b.created, false);
  assert.equal(a.ask.id, first.ask.id);
  assert.equal(a.ask.answer.value, 'deny');
  assert.equal(adapter.calls.sends.length, 1);
});

test('two concurrent first asks with one key send ONE message', async () => {
  const { svc, adapter } = harness();
  const [a, b] = await Promise.all([svc.ask({ question: 'Q', key: 'k' }), svc.ask({ question: 'Q', key: 'k' })]);
  assert.equal(adapter.calls.sends.length, 1);
  assert.equal(a.ask.id, b.ask.id);
  assert.deepEqual([a.created, b.created].sort(), [false, true]);
});

test('three pending asks resolve independently', async () => {
  const { svc } = harness();
  const asks = [];
  for (const q of ['one', 'two', 'three']) asks.push((await svc.ask({ question: q })).ask);
  await svc.handleCallback(tap(asks[1], 0));
  assert.deepEqual(asks.map((a) => svc.get(a.id).status), ['pending', 'answered', 'pending']);
  await svc.handleCallback(tap(asks[2], 1, OWNER, 'q3'));
  assert.equal(svc.get(asks[2].id).answer.value, 'deny');
  assert.equal(svc.get(asks[0].id).status, 'pending');
});

test('telegram disabled: refused with telegram-disabled, 503, nothing sent, nothing stored', async () => {
  const { svc, adapter, store } = harness({ enabled: false });
  await assert.rejects(svc.ask({ question: 'Q' }), (e) => e instanceof AskError && e.reason === 'telegram-disabled' && e.statusCode === 503);
  assert.equal(adapter.calls.sends.length, 0);
  assert.equal(store.list(Date.now()).length, 0);
});

test('system_notification blocked: refused with blocked, 403, nothing sent', async () => {
  const { svc, adapter } = harness({ tier: 'blocked' });
  await assert.rejects(svc.ask({ question: 'Q' }), (e) => e.reason === 'blocked' && e.statusCode === 403);
  assert.equal(adapter.calls.sends.length, 0);
});

test('a send that throws is a 502 and leaves no pending record', async () => {
  const { svc, store } = harness({ adapter: fakeAdapter({ sendError: new Error('Bad Request: chat not found') }) });
  await assert.rejects(svc.ask({ question: 'Q' }), (e) => e.statusCode === 502 && /chat not found/.test(e.message));
  assert.equal(store.list(Date.now()).length, 0);
});

test('validation is a 400 before anything is sent', async () => {
  const { svc, adapter } = harness();
  const bad = [
    { question: '' },
    { question: 'x'.repeat(3501) },
    { question: 'Q', choices: [] },
    { question: 'Q', choices: Array.from({ length: 9 }, (_, i) => ({ label: `c${i}`, value: `c${i}` })) },
    { question: 'Q', choices: [{ label: 'A', value: 'Bad Value' }] },
    { question: 'Q', choices: [{ label: 'A', value: 'a' }, { label: 'B', value: 'a' }] },
    { question: 'Q', choices: [{ label: 'x'.repeat(41), value: 'a' }] },
    { question: 'Q', timeoutMinutes: 0 },
    { question: 'Q', timeoutMinutes: 1441 },
  ];
  for (const input of bad) {
    await assert.rejects(svc.ask(input), (e) => e.statusCode === 400, JSON.stringify(input).slice(0, 80));
  }
  assert.equal(adapter.calls.sends.length, 0);
});

test('pending cap: the 21st pending ask is a 429', async () => {
  const { svc, adapter } = harness();
  for (let i = 0; i < 20; i++) await svc.ask({ question: `q${i}` });
  await assert.rejects(svc.ask({ question: 'q21' }), (e) => e.statusCode === 429 && e.reason === 'too-many-pending');
  assert.equal(adapter.calls.sends.length, 20);
});

test('cancel: pending becomes cancelled and the message is edited; a second cancel is a 409', async () => {
  const { svc, adapter } = harness();
  const { ask } = await svc.ask({ question: 'Deploy?' });
  assert.equal((await svc.cancel(ask.id)).status, 'cancelled');
  assert.match(adapter.calls.edits[0].text, /Cancelled$/);
  await assert.rejects(svc.cancel(ask.id), (e) => e.statusCode === 409);
  await assert.rejects(svc.cancel('ask-nope'), (e) => e.statusCode === 404);
});

test('an edit failure is stored as editError and does not undo the answer', async () => {
  const { svc, store } = harness({ adapter: fakeAdapter({ editError: new Error('message is not modified') }) });
  const { ask } = await svc.ask({ question: 'Deploy?' });
  await svc.handleCallback(tap(ask, 0));
  const rec = store.get(ask.id, Date.now());
  assert.equal(rec.status, 'answered');
  assert.match(rec.editError, /not modified/);
});

test('boot after a restart: an overdue ask is expired and edited, a live one is re-armed', async () => {
  const clock = fakeClock();
  const first = harness({ clock });
  const overdue = (await first.svc.ask({ question: 'old', timeoutMinutes: 1 })).ask;
  const live = (await first.svc.ask({ question: 'live', timeoutMinutes: 120, choices: [{ label: 'Yes', value: 'yes' }] })).ask;
  first.svc.stop();

  // "Dashboard down" for 30 minutes, then a fresh service on the same data root.
  const clock2 = fakeClock(clock.now() + 30 * 60_000);
  const adapter2 = fakeAdapter();
  const second = harness({ clock: clock2, adapter: adapter2, root: first.dir });
  await second.svc.boot();
  assert.equal(second.svc.get(overdue.id).status, 'expired');
  assert.equal(adapter2.calls.edits.length, 1);
  assert.equal(adapter2.calls.edits[0].messageId, overdue.messageId);
  assert.equal(second.svc.get(live.id).status, 'pending');
  assert.equal(clock2.pending(), 1);

  // A tap queued at Telegram while down arrives after boot and is applied.
  await second.svc.handleCallback(tap(live, 0));
  assert.equal(second.svc.get(live.id).answer.value, 'yes');
  // An ask created AFTER the restart behaves the same as one from before it.
  const fresh = (await second.svc.ask({ question: 'after restart' })).ask;
  await second.svc.handleCallback(tap(fresh, 1, OWNER, 'q9'));
  assert.equal(second.svc.get(fresh.id).answer.value, 'deny');
});

test('isPolling reflects whether an adapter exists', () => {
  assert.equal(harness().svc.isPolling(), true);
  assert.equal(harness({ enabled: false }).svc.isPolling(), false);
});
