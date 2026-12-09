/**
 * Tests for chat-store rewind (in place, with undo), fork, and Claude-session handling.
 *
 * The rewind bug: rewindChat nulled piSdkSessionId but NOT claudeSessionId, so
 * after a Claude rewind the next turn respawned with --resume <old-session> and
 * still remembered the dropped tail. Native --resume is all-or-nothing, so the
 * rewound chat MUST forget its native session id and re-seed a fresh one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createChat, loadChat, listChats, appendMessage, rewindChat, undoRewind, forkChat } from '../scripts/dashboard/server/lib/chat-store.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-store-'));
}

const msg = (id, role, content) => ({ id, role, content });

test('rewindChat nulls claudeSessionId on the truncated current chat', () => {
  const root = tmpRoot();
  const chat = createChat(root, {
    backend: 'claude-code',
    claudeSessionId: 'native-sess-abc',
    messages: [msg('m1', 'user', 'first'), msg('m2', 'assistant', 'reply'), msg('m3', 'user', 'second')],
  });
  const { current } = rewindChat(root, chat.id, 'm3');
  assert.equal(current.claudeSessionId, null, 'native session id cleared so the next turn re-seeds fresh');
  // And it stays cleared on disk.
  assert.equal(loadChat(root, chat.id).claudeSessionId, null);
  // Existing behavior preserved: pi session id also cleared, tail truncated.
  assert.equal(current.piSdkSessionId, null);
  assert.deepEqual(current.messages.map(m => m.id), ['m1', 'm2']);
});

const ids = (chat) => chat.messages.map(m => m.id);
const fourTurns = () => [
  msg('m1', 'user', 'a'), msg('m2', 'assistant', 'b'), msg('m3', 'user', 'c'), msg('m4', 'assistant', 'd'),
];

test('rewindChat makes NO other chat: the removed tail is kept on the chat itself', () => {
  const root = tmpRoot();
  const chat = createChat(root, { messages: fourTurns() });
  const result = rewindChat(root, chat.id, 'm3');
  assert.equal('snapshot' in result, false);
  assert.deepEqual(listChats(root).map(c => c.id), [chat.id], 'still exactly one chat');
  assert.deepEqual(loadChat(root, chat.id).rewindUndo, { keptCount: 2, messages: fourTurns().slice(2) });
});

test('undoRewind restores the removed messages in the same chat, once', () => {
  const root = tmpRoot();
  const chat = createChat(root, { backend: 'claude-code', messages: fourTurns() });
  rewindChat(root, chat.id, 'm3');
  const restored = undoRewind(root, chat.id);
  assert.deepEqual(ids(restored), ['m1', 'm2', 'm3', 'm4']);
  assert.equal(restored.rewindUndo, null);
  assert.equal(restored.claudeSessionId, null, 're-seeds from the restored transcript');
  assert.deepEqual(ids(loadChat(root, chat.id)), ['m1', 'm2', 'm3', 'm4']);
  assert.throws(() => undoRewind(root, chat.id), /nothing to undo/i);
});

test('two rewinds in a row are undone together by one undo', () => {
  const root = tmpRoot();
  const chat = createChat(root, { messages: fourTurns() });
  rewindChat(root, chat.id, 'm3');
  rewindChat(root, chat.id, 'm1');
  assert.deepEqual(ids(loadChat(root, chat.id)), []);
  assert.deepEqual(ids(undoRewind(root, chat.id)), ['m1', 'm2', 'm3', 'm4']);
});

test('undoRewind is refused once a message was added after the rewind', () => {
  const root = tmpRoot();
  const chat = createChat(root, { messages: fourTurns() });
  rewindChat(root, chat.id, 'm3');
  appendMessage(root, chat.id, msg('m5', 'user', 'edited c'));
  assert.throws(() => undoRewind(root, chat.id), /added to the chat since/);
  assert.deepEqual(ids(loadChat(root, chat.id)), ['m1', 'm2', 'm5'], 'nothing changed');
});

test('a rewind after new messages drops the stale undo instead of folding it in', () => {
  const root = tmpRoot();
  const chat = createChat(root, { messages: fourTurns() });
  rewindChat(root, chat.id, 'm3');
  appendMessage(root, chat.id, msg('m5', 'user', 'edited c'));
  rewindChat(root, chat.id, 'm5');
  assert.deepEqual(ids(undoRewind(root, chat.id)), ['m1', 'm2', 'm5']);
});

test('forkChat at a user message copies that exchange (its reply too) and everything before it', () => {
  const root = tmpRoot();
  const chat = createChat(root, { messages: fourTurns() });
  assert.deepEqual(ids(forkChat(root, chat.id, 'm1').fork), ['m1', 'm2']);
  assert.deepEqual(ids(forkChat(root, chat.id, 'm3').fork), ['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual(ids(loadChat(root, chat.id)), ['m1', 'm2', 'm3', 'm4'], 'the original is untouched');
});

test('a fork of an untitled chat is named after the ONE empty-chat name, "New chat" (chat UX F)', () => {
  const root = tmpRoot();
  const chat = createChat(root, { messages: fourTurns() });
  assert.equal(forkChat(root, chat.id, 'm1').fork.title, 'Fork of New chat');
});

test('forkChat creates a chat with no inherited claudeSessionId (fresh native session)', () => {
  const root = tmpRoot();
  const chat = createChat(root, {
    backend: 'claude-code',
    claudeSessionId: 'native-sess-xyz',
    messages: [msg('m1', 'user', 'a'), msg('m2', 'assistant', 'b')],
  });
  const { fork } = forkChat(root, chat.id, 'm2');
  assert.equal(fork.claudeSessionId, null, 'a fork starts a fresh native session');
  assert.deepEqual(fork.messages.map(m => m.id), ['m1', 'm2']);
});
