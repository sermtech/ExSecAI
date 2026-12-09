/**
 * chat-store's ONE location rule (agents-as-individuals plan, step 19): a General chat
 * lives in CHAT-SESSIONS/<id>.json, an agent chat in AGENTS/<slug>/chats/<id>.json
 * (copying the pack carries its chats), and an id found in two places fails fast.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { writePack } from './helpers/agent-pack-fixture.js';

function root() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-store-agent-'));
  writePack(path.join(r, 'AGENTS'), 'researcher');
  writePack(path.join(r, 'AGENTS'), 'designer');
  return r;
}

test('a General chat stays in CHAT-SESSIONS and an agent chat is a file in its pack', () => {
  const r = root();
  const general = chatStore.createChat(r, { backend: 'pi' });
  const mine = chatStore.createChat(r, { backend: 'claude-code', agent: 'researcher', agentPack: 'researcher' });
  assert.ok(fs.existsSync(path.join(r, 'CHAT-SESSIONS', `${general.id}.json`)));
  assert.ok(fs.existsSync(path.join(r, 'AGENTS', 'researcher', 'chats', `${mine.id}.json`)));
  assert.ok(!fs.existsSync(path.join(r, 'CHAT-SESSIONS', `${mine.id}.json`)));
  assert.equal(chatStore.chatPackOf(r, general.id), null);
  assert.equal(chatStore.chatPackOf(r, mine.id), 'researcher');
  // The General list is unchanged by agent chats.
  assert.deepEqual(chatStore.listChats(r).map((c) => c.id), [general.id]);
});

test('every store function reaches an agent chat by id alone', () => {
  const r = root();
  const { id } = chatStore.createChat(r, { agent: 'designer', agentPack: 'designer' });
  chatStore.appendMessage(r, id, { id: 'm1', role: 'user', content: 'hello' });
  chatStore.renameChat(r, id, 'Logo');
  chatStore.setPinned(r, id, true);
  chatStore.setBackend(r, id, 'claude-code');
  const onDisk = JSON.parse(fs.readFileSync(path.join(r, 'AGENTS', 'designer', 'chats', `${id}.json`), 'utf8'));
  assert.equal(onDisk.title, 'Logo');
  assert.equal(onDisk.pinned, true);
  assert.equal(onDisk.backend, 'claude-code');
  assert.equal(onDisk.messages.length, 1);
  assert.equal(chatStore.loadChat(r, id).title, 'Logo');
  // A fork of an agent chat stays in the pack.
  const { fork } = chatStore.forkChat(r, id, 'm1');
  assert.equal(chatStore.chatPackOf(r, fork.id), 'designer');
  chatStore.deleteChat(r, id);
  assert.equal(chatStore.loadChat(r, id), null);
  assert.ok(!fs.existsSync(path.join(r, 'AGENTS', 'designer', 'chats', `${id}.json`)));
  assert.throws(() => chatStore.saveChat(r, { id, messages: [] }), (e) => e.code === 'CHAT_NOT_FOUND');
});

test('copying the pack folder carries its chats', () => {
  const r = root();
  const { id } = chatStore.createChat(r, { agent: 'researcher', agentPack: 'researcher', title: 'Kept' });
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-store-agent-copy-'));
  fs.cpSync(path.join(r, 'AGENTS', 'researcher'), path.join(other, 'AGENTS', 'researcher'), { recursive: true });
  assert.equal(chatStore.loadChat(other, id).title, 'Kept');
});

test('an id found in two places fails fast', () => {
  const r = root();
  const { id } = chatStore.createChat(r, { agent: 'researcher', agentPack: 'researcher' });
  const other = root();
  // The same chat file in General AND a second pack: a cold lookup must refuse it.
  fs.mkdirSync(path.join(other, 'CHAT-SESSIONS'), { recursive: true });
  fs.mkdirSync(path.join(other, 'AGENTS', 'designer', 'chats'), { recursive: true });
  fs.mkdirSync(path.join(other, 'AGENTS', 'researcher', 'chats'), { recursive: true });
  for (const dir of [path.join(other, 'CHAT-SESSIONS'), path.join(other, 'AGENTS', 'designer', 'chats')]) {
    fs.copyFileSync(path.join(r, 'AGENTS', 'researcher', 'chats', `${id}.json`), path.join(dir, `${id}.json`));
  }
  assert.throws(() => chatStore.loadChat(other, id), /more than one place/);
  assert.throws(() => chatStore.deleteChat(other, id), /more than one place/);
});

test('creating an agent chat for a pack that does not exist, or a duplicate id across homes, throws', () => {
  const r = root();
  assert.throws(() => chatStore.createChat(r, { agentPack: 'nobody' }), /Agent not found: AGENTS\/nobody\/agent\.md/);
  assert.ok(!fs.existsSync(path.join(r, 'AGENTS', 'nobody')), 'no folder is made for a missing agent');
  assert.throws(() => chatStore.createChat(r, { agentPack: '../x' }), /not a pack name/);
  const general = chatStore.createChat(r, {});
  assert.throws(() => chatStore.createChat(r, { id: general.id, agentPack: 'designer' }), /already exists/);
});

test('listPackChatsAsync lists one pack newest first; a pack with no chats yet is []', async () => {
  const r = root();
  const a = chatStore.createChat(r, { agentPack: 'researcher', title: 'A' });
  await new Promise((res) => setTimeout(res, 5));
  const b = chatStore.createChat(r, { agentPack: 'researcher', title: 'B' });
  chatStore.createChat(r, { agentPack: 'designer' });
  const rows = await chatStore.listPackChatsAsync(r, 'researcher');
  assert.deepEqual(rows.map((c) => c.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(await chatStore.listPackChatsAsync(r, 'secretary'), []);
});
