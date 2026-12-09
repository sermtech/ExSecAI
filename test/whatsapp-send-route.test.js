/**
 * POST /api/channels/whatsapp/send -- the only door to the WhatsApp socket.
 *
 * It exists because the agent tool factory runs in TWO processes (the
 * supervisor and the dashboard) and only the dashboard holds the Baileys
 * connection. A tool that called `sock.sendMessage` directly would work in
 * chat and fail in every scheduled task, which is the worst of both: it looks
 * built, and it is unreachable exactly where nobody is watching.
 *
 * What is pinned here is that the ROUTE enforces the guards. Putting them in
 * the tool would leave them absent for the next caller.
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

/**
 * @param {object} [opts]
 * @param {boolean} [opts.sendEnabled]
 * @param {boolean} [opts.wired] - false simulates a server started before this existed
 * @param {Error} [opts.sendError]
 * @param {number} [opts.maxUploadBytes] - test seam for the 100 MB multipart cap
 */
function harness(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-send-route-'));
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
  const wa = opts.wired === false ? null : {
    store,
    sock: {
      user: { id: '15550000000:1@s.whatsapp.net' },
      sendMessage: async (jid, content) => {
        if (opts.sendError) throw opts.sendError;
        sends.push({ jid, content });
        return { key: { id: 'SENT1' } };
      },
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/channels', channelsRouter(dir, path.join(dir, 'CONFIG'), {
    getWhatsApp: () => wa,
    ...(opts.maxUploadBytes ? { maxUploadBytes: opts.maxUploadBytes } : {}),
  }));
  const server = app.listen(0);
  servers.push(server);

  const base = `http://127.0.0.1:${server.address().port}/api/channels`;
  const send = (body) => fetch(`${base}/whatsapp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  /** Multipart send: one file plus string fields, through the same door. */
  const sendFile = ({ name, bytes, mime = 'application/octet-stream', ...fields }) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
    form.append('files', new Blob([bytes], { type: mime }), name);
    return fetch(`${base}/whatsapp/send`, { method: 'POST', body: form });
  };
  const audit = () => (fs.existsSync(ctx.whatsappAuditPath)
    ? fs.readFileSync(ctx.whatsappAuditPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : []);
  return { dir, base, send, sendFile, sends, audit, store };
}

test('a confirmed message to a known contact is delivered to the socket', async () => {
  const h = harness();
  const res = await h.send({ recipient: 'Alice', text: 'on my way', confirm: true });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].jid, ALICE);
  assert.equal(h.sends[0].content.text, 'on my way');
});

test('the send response carries the sent message id, so it can be acted on later', async () => {
  const h = harness();
  const res = await h.send({ recipient: 'Alice', text: 'on my way', confirm: true });
  assert.equal((await res.json()).id, 'SENT1');
});

test('the first message to a recipient is HELD for confirmation, and nothing is sent', async () => {
  const h = harness();
  const res = await h.send({ recipient: 'Alice', text: 'on my way' });
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.reason, 'confirmation_required');
  // The owner has to be able to see who it meant.
  assert.equal(body.name, 'Alice Alvarez');
  assert.equal(h.sends.length, 0, 'a held message must not reach the socket');
});

test('an unknown recipient is refused and never reaches the socket', async () => {
  const h = harness();
  const res = await h.send({ recipient: '+15550009999', text: 'hello stranger', confirm: true });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, 'unknown_recipient');
  assert.equal(h.sends.length, 0);
});

test('the kill switch stops sending without a restart', async () => {
  const h = harness({ sendEnabled: false });
  const res = await h.send({ recipient: 'Alice', text: 'nope', confirm: true });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, 'send_disabled');
  assert.equal(h.sends.length, 0);
});

test('text is required -- an empty send is a bug, not a blank message', async () => {
  const h = harness();
  const res = await h.send({ recipient: 'Alice', confirm: true });
  assert.equal(res.status, 400);
  assert.equal(h.sends.length, 0);
});

test('A FAILED SOCKET SEND REPORTS FAILURE AND IS AUDITED AS ONE', async () => {
  const h = harness({ sendError: new Error('socket closed') });
  const res = await h.send({ recipient: 'Alice', text: 'will not arrive', confirm: true });
  const body = await res.json();
  // Reporting success on a throw is how "I sent it" becomes false.
  assert.equal(res.status, 502);
  assert.equal(body.ok, false);
  const line = h.audit().at(-1);
  assert.equal(line.ok, false);
  assert.match(line.error, /socket closed/);
});

test('a send is audited without the message body', async () => {
  const h = harness();
  await h.send({ recipient: 'Alice', text: 'a private thing', confirm: true });
  const line = h.audit().at(-1);
  assert.equal(line.ok, true);
  assert.equal(line.jid, ALICE);
  assert.equal(line.textLength, 15);
  assert.equal(line.text, undefined);
});

test('an unwired server says so rather than looking like a refusal', async () => {
  const h = harness({ wired: false });
  const res = await h.send({ recipient: 'Alice', text: 'hi', confirm: true });
  assert.equal(res.status, 503);
});

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
const PDF = Buffer.from('%PDF-1.4 fake body for the test');

test('a multipart jpg to a confirmed contact goes out as an inline image', async () => {
  const h = harness();
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, mime: 'image/jpeg', recipient: 'Alice', caption: 'look', confirm: 'true' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].jid, ALICE);
  const c = h.sends[0].content;
  assert.ok(Buffer.isBuffer(c.image));
  assert.ok(c.image.equals(JPG));
  assert.equal(c.mimetype, 'image/jpeg');
  assert.equal(c.caption, 'look');
});

test('a multipart pdf goes out as a document', async () => {
  const h = harness();
  const res = await h.sendFile({ name: 'report.pdf', bytes: PDF, recipient: 'Alice', confirm: 'true' });
  assert.equal(res.status, 200);
  const c = h.sends[0].content;
  assert.ok(c.document.equals(PDF));
  assert.equal(c.mimetype, 'application/pdf');
  assert.equal(c.fileName, 'report.pdf');
});

test('A FILE TO AN UNCONFIRMED CONTACT IS HELD, and nothing is sent', async () => {
  const h = harness();
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: 'Alice' });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, 'confirmation_required');
  assert.equal(h.sends.length, 0);
});

test('a file to an unknown recipient is refused', async () => {
  const h = harness();
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: '+15550009999', confirm: 'true' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, 'unknown_recipient');
  assert.equal(h.sends.length, 0);
});

test('the kill switch stops files too', async () => {
  const h = harness({ sendEnabled: false });
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: 'Alice', confirm: 'true' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, 'send_disabled');
  assert.equal(h.sends.length, 0);
});

test('confirm must be the string "true" -- any other value is not a confirmation', async () => {
  const h = harness();
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: 'Alice', confirm: 'yes' });
  assert.equal(res.status, 409);
  assert.equal(h.sends.length, 0);
});

test('a file over the upload cap is refused with 413 and never sent', async () => {
  const h = harness({ maxUploadBytes: 8 });
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: 'Alice', confirm: 'true' });
  assert.equal(res.status, 413);
  assert.equal(h.sends.length, 0);
});

test('a file needs no text', async () => {
  const h = harness();
  const res = await h.sendFile({ name: 'report.pdf', bytes: PDF, recipient: 'Alice', confirm: 'true' });
  assert.equal(res.status, 200);
  assert.equal(h.sends[0].content.caption, undefined);
});

test('a multipart request with no file still needs text', async () => {
  const h = harness();
  const form = new FormData();
  form.append('recipient', 'Alice');
  form.append('confirm', 'true');
  const res = await fetch(h.base + '/whatsapp/send', { method: 'POST', body: form });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /text is required/);
  assert.equal(h.sends.length, 0);
});

test('A FILE SEND IS AUDITED BY KIND, NAME AND SIZE -- never its bytes', async () => {
  const h = harness();
  await h.sendFile({ name: 'photo.jpg', bytes: JPG, mime: 'image/jpeg', recipient: 'Alice', text: 'hi', confirm: 'true' });
  const line = h.audit().at(-1);
  assert.equal(line.ok, true);
  assert.equal(line.kind, 'image');
  assert.equal(line.fileName, 'photo.jpg');
  assert.equal(line.bytes, JPG.length);
  assert.equal(line.textLength, 2);
  const raw = fs.readFileSync(createWorkspaceContext(h.dir).whatsappAuditPath, 'utf8');
  assert.ok(!raw.includes(JPG.toString('base64')), 'the audit must not carry the file');
});

test('a failed socket send of a file reports 502 and is audited as a failure', async () => {
  const h = harness({ sendError: new Error('socket closed') });
  const res = await h.sendFile({ name: 'report.pdf', bytes: PDF, recipient: 'Alice', confirm: 'true' });
  assert.equal(res.status, 502);
  const line = h.audit().at(-1);
  assert.equal(line.ok, false);
  assert.equal(line.reason, 'send_failed');
  assert.equal(line.kind, 'document');
  assert.match(line.error, /socket closed/);
});

test("the linked account's own chat needs no confirmation through the route", async () => {
  const h = harness();
  // The harness socket user is 15550000000:1@s.whatsapp.net; the device suffix
  // must be stripped for the match to hold.
  const res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: '15550000000@s.whatsapp.net' });
  assert.equal(res.status, 200);
  assert.equal(h.sends[0].jid, '15550000000@s.whatsapp.net');
});

test('allow_unknown lets a stranger through the route only with confirm, and never by default', async () => {
  const h = harness();
  let res = await h.send({ recipient: '+15550009999', text: 'hello', confirm: true });
  assert.equal((await res.json()).reason, 'unknown_recipient');
  // Only the boolean true opts in on JSON.
  res = await h.send({ recipient: '+15550009999', text: 'hello', confirm: true, allow_unknown: 'true' });
  assert.equal((await res.json()).reason, 'unknown_recipient');
  res = await h.send({ recipient: '+15550009999', text: 'hello', allow_unknown: true });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, 'confirmation_required');
  assert.equal(h.sends.length, 0);

  res = await h.send({ recipient: '+15550009999', text: 'hello', confirm: true, allow_unknown: true });
  assert.equal(res.status, 200);
  assert.deepEqual(h.sends.map((s) => s.jid), ['15550009999@s.whatsapp.net']);
  assert.equal(h.audit().at(-1).allowUnknown, true);
});

test('allow_unknown on a multipart file must be the string "true"', async () => {
  const h = harness();
  let res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: '+15550009999', confirm: 'true', allow_unknown: 'yes' });
  assert.equal((await res.json()).reason, 'unknown_recipient');
  res = await h.sendFile({ name: 'photo.jpg', bytes: JPG, recipient: '+15550009999', confirm: 'true', allow_unknown: 'true' });
  assert.equal(res.status, 200);
  assert.equal(h.sends.length, 1);
});
