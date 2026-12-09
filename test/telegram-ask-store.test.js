/**
 * telegram-ask-store.js -- the persisted record of every Telegram "ask".
 *
 * The rule that matters most here is CLAIM FIRST: `claimAnswer` is synchronous
 * and persists before it returns, so two taps in flight record one answer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAskStore } from '../scripts/dashboard/server/lib/telegram-ask-store.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

function tmpFile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ask-store-'));
  return createWorkspaceContext(root).telegramAsksPath;
}

function record(over = {}) {
  return {
    id: 'ask-1000-aaaaaaaa',
    key: null,
    source: { kind: 'http', label: 'test' },
    chatId: 42,
    messageId: 7,
    question: 'Deploy?',
    choices: [{ label: 'Approve', value: 'approve' }, { label: 'Deny', value: 'deny' }],
    expiresAt: 5000,
    ...over,
  };
}

test('the path lives under CAPABILITIES in the DataContext', () => {
  const ctx = createWorkspaceContext(path.join(os.tmpdir(), 'x'));
  assert.equal(ctx.telegramAsksPath, path.join(ctx.capabilitiesDir, 'telegram-asks.json'));
});

test('create then get round-trips, pending, with timestamps from the caller', () => {
  const store = createAskStore({ file: tmpFile() });
  const created = store.create(record(), 1000);
  assert.equal(created.status, 'pending');
  assert.equal(created.answer, null);
  assert.equal(created.createdAt, 1000);
  assert.deepEqual(store.get('ask-1000-aaaaaaaa', 1001), created);
});

test('get of an unknown id is null', () => {
  const store = createAskStore({ file: tmpFile() });
  assert.equal(store.get('ask-nope', 1), null);
});

test('findByKey finds the record created with that key, and only it', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record({ id: 'ask-1-a', key: 'k1' }), 1);
  store.create(record({ id: 'ask-2-b', key: 'k2' }), 2);
  assert.equal(store.findByKey('k2', 3).id, 'ask-2-b');
  assert.equal(store.findByKey('k3', 3), null);
});

test('claimAnswer: the first claim wins, the second sees the first answer', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record(), 1000);
  const first = store.claimAnswer('ask-1000-aaaaaaaa', 0, 42, 2000);
  assert.equal(first.ok, true);
  assert.equal(first.record.status, 'answered');
  assert.deepEqual(first.record.answer, { value: 'approve', label: 'Approve', byUserId: 42, at: 2000 });

  const second = store.claimAnswer('ask-1000-aaaaaaaa', 1, 42, 2001);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'answered');
  assert.equal(second.record.answer.value, 'approve');
});

test('claimAnswer persists before returning: a fresh store on the same file sees it', () => {
  const file = tmpFile();
  createAskStore({ file }).create(record(), 1000);
  createAskStore({ file }).claimAnswer('ask-1000-aaaaaaaa', 1, 42, 2000);
  assert.equal(createAskStore({ file }).get('ask-1000-aaaaaaaa', 2001).answer.value, 'deny');
});

test('claimAnswer on an unknown id or a bad choice index records nothing', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record(), 1000);
  assert.equal(store.claimAnswer('ask-other', 0, 42, 2000).reason, 'unknown');
  assert.equal(store.claimAnswer('ask-1000-aaaaaaaa', 9, 42, 2000).reason, 'unknown-choice');
  assert.equal(store.get('ask-1000-aaaaaaaa', 2000).status, 'pending');
});

test('lazy expiry: past expiresAt a pending ask reads as expired and cannot be claimed', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record({ expiresAt: 5000 }), 1000);
  assert.equal(store.get('ask-1000-aaaaaaaa', 4999).status, 'pending');
  assert.equal(store.get('ask-1000-aaaaaaaa', 5000).status, 'expired');
  const claim = store.claimAnswer('ask-1000-aaaaaaaa', 0, 42, 5001);
  assert.equal(claim.ok, false);
  assert.equal(claim.reason, 'expired');
});

test('listPending applies expiry and lists newest first', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record({ id: 'ask-1-a', expiresAt: 100 }), 1);
  store.create(record({ id: 'ask-2-b', expiresAt: 900 }), 2);
  store.create(record({ id: 'ask-3-c', expiresAt: 900 }), 3);
  assert.deepEqual(store.listPending(500).map((r) => r.id), ['ask-3-c', 'ask-2-b']);
});

test('setStatus moves a pending ask to a terminal status and refuses a non-pending one', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record(), 1000);
  assert.equal(store.setStatus('ask-1000-aaaaaaaa', 'cancelled', 1500).ok, true);
  const again = store.setStatus('ask-1000-aaaaaaaa', 'expired', 1600);
  assert.equal(again.ok, false);
  assert.equal(again.record.status, 'cancelled');
});

test('update merges a patch (e.g. messageClosed) and throws on an unknown id', () => {
  const store = createAskStore({ file: tmpFile() });
  store.create(record(), 1000);
  assert.equal(store.update('ask-1000-aaaaaaaa', { messageClosed: true }, 1100).messageClosed, true);
  assert.throws(() => store.update('ask-x', {}, 1), /does not exist/);
});

test('a corrupt file THROWS rather than starting empty', () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{not json');
  assert.throws(() => createAskStore({ file }).get('x', 1));
  fs.writeFileSync(file, JSON.stringify({ v: 2, asks: {} }));
  assert.throws(() => createAskStore({ file }).get('x', 1), /not a v1/);
});

test('create prunes terminal records older than 30 days, never pending ones', () => {
  const store = createAskStore({ file: tmpFile() });
  const day = 24 * 3600 * 1000;
  store.create(record({ id: 'ask-old-done', expiresAt: 10 * day }), 0);
  store.setStatus('ask-old-done', 'cancelled', 1);
  store.create(record({ id: 'ask-old-pending', expiresAt: 100 * day }), 0);
  store.create(record({ id: 'ask-new' , expiresAt: 100 * day }), 31 * day);
  assert.equal(store.get('ask-old-done', 31 * day), null);
  assert.equal(store.get('ask-old-pending', 31 * day).status, 'pending');
});

test('requires an absolute file path', () => {
  assert.throws(() => createAskStore({ file: 'rel.json' }), /absolute/);
});
