/**
 * A deleted chat stays deleted: `saveChat` refuses a chat whose file is gone
 * instead of writing it back (docs/plans/2026-10-01-main-chat-parallel-and-delete.md).
 * Before this, a reply that finished after a delete re-created the file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';

function root() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-deleted-'));
}

test('saveChat refuses a deleted chat and does not re-create its file', () => {
  const r = root();
  const chat = chatStore.createChat(r, {});
  chatStore.deleteChat(r, chat.id);
  assert.throws(
    () => chatStore.saveChat(r, { ...chat, messages: [{ role: 'assistant', content: 'late' }] }),
    (err) => err.code === 'CHAT_NOT_FOUND' && err.message.includes(chat.id),
  );
  assert.equal(chatStore.loadChat(r, chat.id), null, 'the deleted chat must not come back');
});

test('saveChat still writes an existing chat', () => {
  const r = root();
  const chat = chatStore.createChat(r, {});
  const saved = chatStore.saveChat(r, { ...chat, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(saved.messages.length, 1);
  assert.equal(chatStore.loadChat(r, chat.id).messages.length, 1);
});
