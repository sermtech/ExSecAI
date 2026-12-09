/**
 * telegram_ask / telegram_ask_check -- the agent tools. HTTP clients of
 * /api/channels/telegram/asks (the supervisor process holds no bot), driven here
 * through the `dashboardFetch` seam. What is pinned is the TEXT the model reads:
 * anything short of an answer must say it is not approval.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ask-tool-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'MEMORY'), { recursive: true });
  return dir;
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const ASK = { id: 'ask-1-abcdef01', status: 'pending', answer: null, expiresAt: Date.UTC(2026, 9, 2, 12), choices: [] };

function tools(fetchImpl, extra = {}) {
  const all = createSharedAgentTools(root(), { dashboardFetch: fetchImpl, dashboardBaseUrl: 'http://dash', taskName: 'my-task', logFn: () => {}, ...extra });
  return { ask: all.find((t) => t.name === 'telegram_ask'), check: all.find((t) => t.name === 'telegram_ask_check') };
}

test('both tools are present by default, with no setting switch', () => {
  const t = tools(async () => json(200, {}));
  assert.ok(t.ask, 'telegram_ask missing');
  assert.ok(t.check, 'telegram_ask_check missing');
  assert.match(t.ask.description, /NOT approved|not approval/i);
});

test('answered: posts the question with an agent source, returns the owner choice', async () => {
  const calls = [];
  const t = tools(async (url, init) => {
    calls.push({ url, init });
    if (init?.method === 'POST') return json(201, { ask: ASK });
    return json(200, { ask: { ...ASK, status: 'answered', answer: { value: 'approve', label: 'Approve' } } });
  });
  const r = await t.ask.execute('c1', { question: 'Deploy?', wait_seconds: 30 });
  assert.equal(calls[0].url, 'http://dash/api/channels/telegram/asks');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.question, 'Deploy?');
  assert.deepEqual(body.source, { kind: 'agent', label: 'my-task' });
  assert.match(calls[1].url, /\/ask-1-abcdef01\?waitSeconds=30$/);
  assert.equal(r.content[0].text, 'Owner chose: approve (Approve).');
  assert.equal(r.details.status, 'answered');
  assert.equal(r.details.choice, 'approve');
});

test('pending after the budget: long polls in 55s chunks, then says it is NOT approval', async () => {
  const waits = [];
  const t = tools(async (url, init) => {
    if (init?.method === 'POST') return json(201, { ask: ASK });
    waits.push(Number(new URL(url).searchParams.get('waitSeconds')));
    return json(200, { ask: ASK });
  });
  const r = await t.ask.execute('c1', { question: 'Deploy?' });
  assert.deepEqual(waits, [55, 55, 55, 55, 20]); // the 240s default
  assert.match(r.content[0].text, /No answer yet after 240s/);
  assert.match(r.content[0].text, /telegram_ask_check\("ask-1-abcdef01"\)/);
  assert.match(r.content[0].text, /Do NOT treat this as approval/);
  assert.equal(r.details.status, 'pending');
});

test('wait_seconds is capped at 600', async () => {
  const waits = [];
  const t = tools(async (url, init) => {
    if (init?.method === 'POST') return json(201, { ask: ASK });
    waits.push(Number(new URL(url).searchParams.get('waitSeconds')));
    return json(200, { ask: ASK });
  });
  await t.ask.execute('c1', { question: 'Q', wait_seconds: 5000 });
  assert.equal(waits.reduce((a, b) => a + b, 0), 600);
});

test('expired: says treat as NOT approved', async () => {
  const t = tools(async (url, init) => (init?.method === 'POST'
    ? json(201, { ask: ASK })
    : json(200, { ask: { ...ASK, status: 'expired' } })));
  const r = await t.ask.execute('c1', { question: 'Q', wait_seconds: 10 });
  assert.match(r.content[0].text, /Treat as NOT approved/);
  assert.equal(r.details.choice, null);
});

test('refused: NOT ASKED with the reason and the settings file named', async () => {
  const t = tools(async () => json(503, { reason: 'telegram-disabled', error: 'off' }));
  const r = await t.ask.execute('c1', { question: 'Q' });
  assert.match(r.content[0].text, /^NOT ASKED \(telegram-disabled\)/);
  assert.match(r.content[0].text, /channels-config\.json/);
  assert.equal(r.details.status, 'refused');
});

test('unreachable dashboard: says nothing was asked', async () => {
  const t = tools(async () => { throw new Error('ECONNREFUSED'); });
  const r = await t.ask.execute('c1', { question: 'Q' });
  assert.match(r.content[0].text, /Could not reach the dashboard at http:\/\/dash.*Nothing was asked/);
});

test('connection lost while waiting: the ask is still recorded, not approval', async () => {
  let n = 0;
  const t = tools(async (url, init) => {
    if (init?.method === 'POST') return json(201, { ask: ASK });
    if (n++ === 0) throw new Error('socket hang up');
    return json(200, { ask: ASK });
  });
  const r = await t.ask.execute('c1', { question: 'Q' });
  assert.match(r.content[0].text, /dashboard connection lost; ask ask-1-abcdef01 is still recorded/);
  assert.match(r.content[0].text, /Do NOT treat this as approval/);
});

test('telegram_ask_check: default wait 0 reads once; unknown id is reported', async () => {
  const urls = [];
  const t = tools(async (url) => {
    urls.push(url);
    return url.includes('ask-nope') ? json(404, { reason: 'unknown', error: 'no ask' })
      : json(200, { ask: { ...ASK, status: 'answered', answer: { value: 'deny', label: 'Deny' } } });
  });
  const r = await t.check.execute('c1', { id: 'ask-1-abcdef01' });
  assert.match(urls[0], /waitSeconds=0$/);
  assert.equal(r.content[0].text, 'Owner chose: deny (Deny).');
  const r2 = await t.check.execute('c1', { id: 'ask-nope' });
  assert.match(r2.content[0].text, /no ask/i);
});
