/**
 * POST /api/channels/whatsapp/{delete,edit,react,delete-for-me} -- act on a
 * message WE already sent.
 *
 * These touch other people's chats from the owner's real number, so they sit
 * behind the SAME guard as /send (kill switch, known contact, rate limit,
 * first-contact confirmation, audit). What is pinned here: each route puts the
 * exact payload on the socket, a held request never reaches it, a missing id
 * is a 400, and a socket throw is a 502 audited as a failure.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import channelsRouter from '../scripts/dashboard/server/routes/realtime/channels.js';
import { openWhatsAppStore } from '../scripts/dashboard/server/lib/whatsapp-store.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

const ALICE = '15551230000@s.whatsapp.net';
const KEY = { remoteJid: ALICE, fromMe: true, id: 'MSG1' };

/**
 * @param {object} [opts]
 * @param {boolean} [opts.sendEnabled]
 * @param {Error} [opts.sockError] - thrown by sendMessage and chatModify
 */
function harness(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-actions-route-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONFIG', 'channels-config.json'), JSON.stringify({ whatsapp: { enabled: true } }));
  fs.writeFileSync(
    path.join(dir, 'CONFIG', 'advanced-settings.json'),
    JSON.stringify({ whatsapp_tools: { send_enabled: opts.sendEnabled !== false, send_rate_per_minute: 5 } })
  );

  const ctx = createWorkspaceContext(dir);
  const store = openWhatsAppStore(ctx.whatsappStorePath);
  store.ingestHistory({ contacts: [{ id: ALICE, name: 'Alice Alvarez' }] });

  const sends = [];
  const modifies = [];
  const wa = {
    store,
    sock: {
      user: { id: '15550000000:1@s.whatsapp.net' },
      sendMessage: async (jid, content) => {
        if (opts.sockError) throw opts.sockError;
        sends.push({ jid, content });
        return { key: { id: 'SENT1' } };
      },
      chatModify: async (mod, jid) => {
        if (opts.sockError) throw opts.sockError;
        modifies.push({ mod, jid });
      },
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/channels', channelsRouter(dir, path.join(dir, 'CONFIG'), { getWhatsApp: () => wa }));
  const server = app.listen(0);
  servers.push(server);

  const base = `http://127.0.0.1:${server.address().port}/api/channels`;
  const post = (verb, body) => fetch(`${base}/whatsapp/${verb}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const audit = () => (fs.existsSync(ctx.whatsappAuditPath)
    ? fs.readFileSync(ctx.whatsappAuditPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : []);
  return { post, sends, modifies, audit };
}

/** verb, extra body fields, and where the socket call lands. */
const CASES = [
  { verb: 'delete', extra: {}, payload: { delete: KEY }, via: 'sends' },
  { verb: 'edit', extra: { text: 'fixed text' }, payload: { text: 'fixed text', edit: KEY }, via: 'sends' },
  { verb: 'react', extra: { emoji: '\u{1F44D}' }, payload: { react: { text: '\u{1F44D}', key: KEY } }, via: 'sends' },
  {
    verb: 'delete-for-me',
    extra: { timestamp: 1700000000 },
    payload: { deleteForMe: { deleteMedia: false, key: KEY, timestamp: 1700000000 } },
    via: 'modifies',
  },
];

for (const c of CASES) {
  const body = { recipient: 'Alice', id: 'MSG1', confirm: true, ...c.extra };

  test(`${c.verb}: a confirmed request puts the exact payload on the socket and audits the action`, async () => {
    const h = harness();
    const res = await h.post(c.verb, body);
    const json = await res.json();
    assert.equal(res.status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.jid, ALICE);
    assert.equal(json.id, 'MSG1');
    const call = h[c.via][0];
    assert.equal(call.jid, ALICE);
    assert.deepEqual(c.via === 'sends' ? call.content : call.mod, c.payload);
    assert.equal(h[c.via].length, 1);
    const line = h.audit().at(-1);
    assert.equal(line.ok, true);
    assert.equal(line.action, c.verb);
    assert.equal(line.messageId, 'MSG1');
  });

  test(`${c.verb}: the first use on a recipient is HELD (409) and nothing reaches the socket`, async () => {
    const h = harness();
    const res = await h.post(c.verb, { ...body, confirm: false });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).reason, 'confirmation_required');
    assert.equal(h.sends.length + h.modifies.length, 0);
    assert.equal(h.audit().at(-1).ok, false);
  });

  test(`${c.verb}: a missing id is a 400 and nothing reaches the socket`, async () => {
    const h = harness();
    const { id, ...noId } = body;
    const res = await h.post(c.verb, noId);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /id is required/);
    assert.equal(h.sends.length + h.modifies.length, 0);
  });

  test(`${c.verb}: a socket throw answers 502 and is audited as a failure`, async () => {
    const h = harness({ sockError: new Error('socket closed') });
    const res = await h.post(c.verb, body);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).ok, false);
    const line = h.audit().at(-1);
    assert.equal(line.ok, false);
    assert.equal(line.action, c.verb);
    assert.match(line.error, /socket closed/);
  });

  test(`${c.verb}: the kill switch stops it too`, async () => {
    const h = harness({ sendEnabled: false });
    const res = await h.post(c.verb, body);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).reason, 'send_disabled');
    assert.equal(h.sends.length + h.modifies.length, 0);
  });
}

test('an unknown recipient is refused for an action, like a send', async () => {
  const h = harness();
  const res = await h.post('delete', { recipient: '+15550009999', id: 'MSG1', confirm: true });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, 'unknown_recipient');
  assert.equal(h.sends.length, 0);
});

test('edit needs non-empty text', async () => {
  const h = harness();
  const res = await h.post('edit', { recipient: 'Alice', id: 'MSG1', confirm: true, text: '  ' });
  assert.equal(res.status, 400);
  assert.equal(h.sends.length, 0);
});

test('react with an empty emoji removes the reaction', async () => {
  const h = harness();
  const res = await h.post('react', { recipient: 'Alice', id: 'MSG1', confirm: true, emoji: '' });
  assert.equal(res.status, 200);
  assert.deepEqual(h.sends[0].content, { react: { text: '', key: KEY } });
});

test('react without an emoji field is a 400 (an empty string is the only way to remove)', async () => {
  const h = harness();
  const res = await h.post('react', { recipient: 'Alice', id: 'MSG1', confirm: true });
  assert.equal(res.status, 400);
  assert.equal(h.sends.length, 0);
});

test('delete-for-me needs a timestamp', async () => {
  const h = harness();
  const res = await h.post('delete-for-me', { recipient: 'Alice', id: 'MSG1', confirm: true });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /timestamp is required/);
  assert.equal(h.modifies.length, 0);
});

test('an action audit line never carries the edited text, only its length', async () => {
  const h = harness();
  await h.post('edit', { recipient: 'Alice', id: 'MSG1', confirm: true, text: 'private fix' });
  const line = h.audit().at(-1);
  assert.equal(line.textLength, 11);
  assert.equal(line.text, undefined);
});

