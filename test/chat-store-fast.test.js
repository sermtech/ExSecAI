/**
 * Tests for the per-chat Fast-mode override (tri-state: null inherit / true / false).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createChat, loadChat, setFastOverride } from '../scripts/dashboard/server/lib/chat-store.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-store-fast-'));
}

test('new chat defaults fastOverride to null (inherit global)', () => {
  const root = tmpRoot();
  const chat = createChat(root, {});
  assert.equal(chat.fastOverride, null);
});

test('setFastOverride persists true/false/null', () => {
  const root = tmpRoot();
  const chat = createChat(root, {});

  setFastOverride(root, chat.id, true);
  assert.equal(loadChat(root, chat.id).fastOverride, true);

  setFastOverride(root, chat.id, false);
  assert.equal(loadChat(root, chat.id).fastOverride, false);

  setFastOverride(root, chat.id, null);
  assert.equal(loadChat(root, chat.id).fastOverride, null);
});

test('setFastOverride coerces non-boolean, non-null to null (inherit)', () => {
  const root = tmpRoot();
  const chat = createChat(root, {});
  setFastOverride(root, chat.id, 'yes');
  assert.equal(loadChat(root, chat.id).fastOverride, null);
});

test('old chat files without the field normalize to null', () => {
  const root = tmpRoot();
  const chat = createChat(root, {});
  const file = path.join(root, 'CHAT-SESSIONS', `${chat.id}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete raw.fastOverride;
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.equal(loadChat(root, chat.id).fastOverride, null);
});
