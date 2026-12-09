/**
 * chat-store `homeOf` lookup: the cache's behaviour when the world changes after it is
 * filled, per the rule in chat-store.js's header (a duplicate id throws on a cold lookup;
 * a cached hit whose file exists is trusted). Measured once on 2026-11-18, 15 packs x 200
 * chats: cold hit about 0.3-0.9 ms, miss about 0.3 ms (no chats dir is listed, only stats).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const base = os.tmpdir();

function mkRoot(packs) {
  const r = fs.mkdtempSync(path.join(base, 'chat-scan-'));
  for (const p of packs) writePack(path.join(r, 'AGENTS'), p);
  return r;
}

test('a chat created AFTER a miss was looked up is found (misses are not cached)', () => {
  const r = mkRoot(['a', 'b']);
  const id = 'chat-1700000000001-late01';
  assert.equal(chatStore.loadChat(r, id), null);
  const dir = path.join(r, 'AGENTS', 'b', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, messages: [] }));
  assert.equal(chatStore.chatPackOf(r, id), 'b');
});

test('a deleted pack\'s chat is not returned (cache re-checks the file)', () => {
  const r = mkRoot(['a', 'b']);
  const { id } = chatStore.createChat(r, { agent: 'a', agentPack: 'a' });
  assert.equal(chatStore.chatPackOf(r, id), 'a'); // cache filled
  fs.rmSync(path.join(r, 'AGENTS', 'a'), { recursive: true });
  assert.equal(chatStore.loadChat(r, id), null);
  assert.throws(() => chatStore.chatPackOf(r, id), /Chat not found/);
});

test('same id in two packs, cold cache: throws naming both files', () => {
  const r = mkRoot(['a', 'b']);
  const id = 'chat-1700000000002-dup001';
  for (const s of ['a', 'b']) {
    const dir = path.join(r, 'AGENTS', s, 'chats');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, messages: [] }));
  }
  assert.throws(() => chatStore.loadChat(r, id), (e) => /more than one place/.test(e.message) && e.message.includes(path.join('a', 'chats')) && e.message.includes(path.join('b', 'chats')));
});

test('same id copied into a second pack AFTER the cache is filled: trusted while cached, thrown on the next cold lookup', () => {
  const r = mkRoot(['a', 'b']);
  const { id } = chatStore.createChat(r, { agent: 'a', agentPack: 'a' });
  assert.equal(chatStore.chatPackOf(r, id), 'a'); // cache now holds 'a'
  const dir = path.join(r, 'AGENTS', 'b', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(r, 'AGENTS', 'a', 'chats', `${id}.json`), path.join(dir, `${id}.json`)); // e.g. a pack folder copied in
  assert.equal(chatStore.chatPackOf(r, id), 'a'); // the cached hit is trusted; a cold lookup throws (test above)
});
