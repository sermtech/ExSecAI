/**
 * WhatsAppAdapter. The socket connects ASYNCHRONOUSLY after boot, so the adapter
 * must read it live: capturing it at construction left the adapter unregistered
 * and then permanently socketless.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { WhatsAppAdapter } from '../scripts/dashboard/server/lib/channel-adapters/whatsapp.js';

const OWNER = '15551230000@s.whatsapp.net';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-adapter-'));
  fs.writeFileSync(path.join(dir, 'channels-config.json'),
    JSON.stringify({ whatsapp: { notifications: { default_chat_id: '+15551230000' } } }));
  const sent = [];
  const sock = { user: { id: OWNER }, sendMessage: async (jid, content) => { sent.push({ jid, content }); } };
  let current = null;
  const adapter = new WhatsAppAdapter(() => current, dir);
  return { dir, sent, sock, adapter, link: () => { current = sock; } };
}

test('isEnabled is false while getSock returns null and true once a socket with .user arrives', () => {
  const s = setup();
  assert.equal(s.adapter.isEnabled(), false);
  s.link();
  assert.equal(s.adapter.isEnabled(), true, 'a LATE socket must be seen');
});

test('a socket without .user (not linked yet) is not enabled', () => {
  const adapter = new WhatsAppAdapter(() => ({ sendMessage: async () => {} }), os.tmpdir());
  assert.equal(adapter.isEnabled(), false);
});

test('sendDocument sends an inline image for a jpg to the default chat', async () => {
  const s = setup();
  s.link();
  const file = path.join(s.dir, 'pic.jpg');
  fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  await s.adapter.sendDocument(null, file, 'hi');
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].jid, OWNER);
  assert.ok(Buffer.isBuffer(s.sent[0].content.image), 'jpg must go as an inline image');
  assert.equal(s.sent[0].content.mimetype, 'image/jpeg');
  assert.equal(s.sent[0].content.caption, 'hi');
});

test('sendDocument sends a pdf as a document with its file name', async () => {
  const s = setup();
  s.link();
  const file = path.join(s.dir, 'report.pdf');
  fs.writeFileSync(file, Buffer.from('%PDF-1'));
  await s.adapter.sendDocument('15559876543', file);
  assert.equal(s.sent[0].jid, '15559876543@s.whatsapp.net');
  assert.equal(s.sent[0].content.fileName, 'report.pdf');
  assert.equal(s.sent[0].content.mimetype, 'application/pdf');
  assert.ok(Buffer.isBuffer(s.sent[0].content.document));
});

test('a docx gets the docx MIME (no private eight-entry map)', async () => {
  const s = setup();
  s.link();
  const file = path.join(s.dir, 'a.docx');
  fs.writeFileSync(file, Buffer.from('PK'));
  await s.adapter.sendDocument(null, file);
  assert.equal(s.sent[0].content.mimetype, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
});

test('sendMessage and sendDocument with no socket throw a clear error', async () => {
  const s = setup();
  await assert.rejects(() => s.adapter.sendMessage(null, 'x'), /not connected|no .*socket/i);
  const file = path.join(s.dir, 'a.txt');
  fs.writeFileSync(file, 'x');
  await assert.rejects(() => s.adapter.sendDocument(null, file), /not connected|no .*socket/i);
});

test('sendMessage uses the live socket', async () => {
  const s = setup();
  s.link();
  await s.adapter.sendMessage(null, 'hello');
  assert.deepEqual(s.sent[0], { jid: OWNER, content: { text: 'hello' } });
});
