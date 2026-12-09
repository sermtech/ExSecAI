/**
 * GET /api/chat-search (plan 2026-10-29-chat-ux-improvements.md, item K): full-text
 * search over General chats (CHAT-SESSIONS) and every workspace's agent chats.
 *
 * Everything runs against a TEMP data root and temp workspace dirs, passed explicitly.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import chatSearchRouter from '../scripts/dashboard/server/routes/workspace/chat-search.js';
import { searchChats, parseQuery, ChatSearchQueryError } from '../scripts/dashboard/server/lib/chat-search.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { createAgentChat, updateAgentChat, appendAgentEvent } from '../scripts/dashboard/server/lib/agent-store.js';

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-search-root-'));
const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-search-ws-'));
const wsGone = path.join(os.tmpdir(), 'chat-search-missing-' + Date.now());
const wsManager = {
  list: () => [
    { id: 'ws-a', name: 'Alpha', directory: wsDir },
    { id: 'ws-gone', name: 'Gone', directory: wsGone },
  ],
};

const msg = (role, content, timestamp) => ({ id: `m-${Math.random().toString(36).slice(2, 8)}`, role, content, timestamp });
const T1 = Date.parse('2026-10-01T10:00:00Z');
const T2 = Date.parse('2026-10-02T10:00:00Z');
const T3 = Date.parse('2026-10-03T10:00:00Z');

const genOld = chatStore.createChat(dataRoot, {
  title: 'Invoices', messages: [msg('user', 'Please reconcile the Quarterly Invoice batch', T1), msg('assistant', 'Done with reconcile.', T1 + 1)],
});
const genNew = chatStore.createChat(dataRoot, {
  backend: 'claude-code', messages: [msg('user', 'quarterly planning for the invoice team', T3)],
});
const genArchived = chatStore.createChat(dataRoot, { title: 'Old', messages: [msg('assistant', 'the quarterly invoice is archived', T2)] });
chatStore.setArchived(dataRoot, genArchived.id, true);
const genTitleOnly = chatStore.createChat(dataRoot, { title: 'Zebra migration plan', messages: [msg('user', 'hello', T1)] });
// Files that must be ignored: a tmp leftover and a non-chat json.
fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', genOld.id + '.json.tmp.123'), '{not json');
fs.writeFileSync(path.join(dataRoot, 'CHAT-SESSIONS', 'notes.json'), '{not json');
fs.mkdirSync(path.join(dataRoot, 'CHAT-SESSIONS', 'subagent-output'), { recursive: true });

const wsChat = createAgentChat(wsDir, { backend: 'pi', title: 'Deploy notes' });
appendAgentEvent(wsDir, wsChat.id, { type: 'user_message', text: 'How do I deploy the Quarterly Invoice service?' });
appendAgentEvent(wsDir, wsChat.id, { type: 'tool_call', text: 'quarterly invoice tool noise' });
appendAgentEvent(wsDir, wsChat.id, { type: 'assistant_message', text: 'Run the deploy script.' });
const wsUntitled = createAgentChat(wsDir, { backend: 'claude-code' });
appendAgentEvent(wsDir, wsUntitled.id, { type: 'user_message', text: 'unrelated' });

const search = (q, extra = {}) => searchChats({ dataRoot, workspaces: wsManager.list(), q, ...extra });

after(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(wsDir, { recursive: true, force: true });
});

test('parseQuery lowercases, splits on whitespace, and refuses fewer than 2 characters', () => {
  assert.deepEqual(parseQuery('  Quarterly   INVOICE '), ['quarterly', 'invoice']);
  assert.throws(() => parseQuery('a'), ChatSearchQueryError);
  assert.throws(() => parseQuery('   '), ChatSearchQueryError);
  assert.throws(() => parseQuery(undefined), ChatSearchQueryError);
  assert.deepEqual(parseQuery('ab'), ['ab']);
});

test('AND of words, case-insensitive, across both stores, newest match first', async () => {
  const rows = await search('QUARTERLY invoice');
  const keys = rows.map((r) => r.chatKey);
  // The workspace chat's events are stamped "now" by appendAgentEvent, so it is newest.
  assert.deepEqual(keys, [
    `ws-a/${wsChat.id}`, `general/${genNew.id}`, `general/${genArchived.id}`, `general/${genOld.id}`,
  ]);
});

test('row shape: project, harness, title, snippet around the first hit, archived flag', async () => {
  const rows = await search('reconcile');
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.chatKey, `general/${genOld.id}`);
  assert.equal(r.projectId, 'general');
  assert.equal(r.projectName, 'General');
  assert.equal(r.chatId, genOld.id);
  assert.equal(r.title, 'Invoices');
  assert.equal(r.harness, 'pi');
  assert.match(r.snippet, /reconcile/i);
  assert.equal(r.matchedAt, new Date(T1 + 1).toISOString());
  assert.ok(!r.archived);
  const [a] = await search('archived');
  assert.equal(a.archived, true);
  const [w] = await search('deploy script');
  assert.equal(w.projectId, 'ws-a');
  assert.equal(w.projectName, 'Alpha');
  assert.equal(w.harness, 'pi');
  assert.equal(w.title, 'Deploy notes');
  const [u] = await search('unrelated');
  assert.equal(u.title, null, 'the default agent title reads as untitled');
  assert.equal(u.harness, 'claude-code');
});

test('workspace tool events are not searched; words must co-occur in one message', async () => {
  assert.deepEqual(await search('tool noise'), []);
  // "deploy" is in the user message, "script" only in the assistant one.
  assert.deepEqual(await search('how script'), []);
});

test('titles match, with the title as the snippet', async () => {
  const rows = await search('zebra');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chatId, genTitleOnly.id);
  assert.equal(rows[0].snippet, 'Zebra migration plan');
});

test('the snippet is about 140 characters and carries the hit', async () => {
  const long = 'x '.repeat(200) + 'needleword ' + 'y '.repeat(200);
  const c = chatStore.createChat(dataRoot, { messages: [msg('user', long, T1)] });
  const [r] = await search('needleword');
  assert.equal(r.chatId, c.id);
  assert.ok(r.snippet.includes('needleword'));
  assert.ok(r.snippet.length <= 150, `snippet is ${r.snippet.length} chars`);
});

test('limit caps the results (default 30, explicit honoured)', async () => {
  assert.equal((await search('quarterly', { limit: 2 })).length, 2);
  for (let i = 0; i < 35; i++) chatStore.createChat(dataRoot, { messages: [msg('user', 'bulkterm ' + i, T1 + i)] });
  assert.equal((await search('bulkterm')).length, 30);
  assert.equal((await search('bulkterm', { limit: 5 })).length, 5);
  await assert.rejects(() => search('bulkterm', { limit: 0 }), RangeError);
});

test('an unreadable chat file is an error, not an empty result', async () => {
  const bad = chatStore.createChat(dataRoot, {});
  const file = path.join(dataRoot, 'CHAT-SESSIONS', bad.id + '.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{truncated');
  try {
    await assert.rejects(() => search('quarterly'), (err) => err.message.includes(bad.id));
  } finally {
    fs.writeFileSync(file, good);
  }
});

test('an unreadable workspace chat record is an error too', async () => {
  const file = path.join(wsDir, '.exsecai', 'agent', wsUntitled.id, 'chat.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{truncated');
  try {
    await assert.rejects(() => search('quarterly'), (err) => err.message.includes(wsUntitled.id));
  } finally {
    fs.writeFileSync(file, good);
  }
});

test('a workspace whose directory is gone contributes nothing and does not fail', async () => {
  assert.ok((await search('quarterly')).length > 0);
});

test('a workspace chat archived via updateAgentChat is flagged', async () => {
  updateAgentChat(wsDir, wsUntitled.id, { archived: true });
  const [r] = await search('unrelated');
  assert.equal(r.archived, true);
});

// ---------------------------------------------------------------- route
let server;
let base;
before(() => {
  const app = express();
  app.use('/api/chat-search', chatSearchRouter({ dataRoot, wsManager }));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/chat-search`;
});
after(() => server.close());

test('GET /api/chat-search returns { results } and honours limit', async () => {
  const res = await fetch(`${base}?q=quarterly&limit=1`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.results.length, 1);
  assert.equal(body.results[0].chatKey.includes('/'), true);
});

test('GET /api/chat-search answers 400 for a short or missing query and a bad limit', async () => {
  for (const qs of ['', '?q=a', '?q=%20%20', '?q=quarterly&limit=0', '?q=quarterly&limit=abc']) {
    const res = await fetch(base + qs);
    assert.equal(res.status, 400, qs);
    assert.ok((await res.json()).error);
  }
});

test('GET /api/chat-search answers 500 (not an empty list) when the store is unreadable', async () => {
  const bad = chatStore.createChat(dataRoot, {});
  const file = path.join(dataRoot, 'CHAT-SESSIONS', bad.id + '.json');
  fs.writeFileSync(file, '{truncated');
  try {
    const res = await fetch(`${base}?q=quarterly`);
    assert.equal(res.status, 500);
  } finally {
    fs.rmSync(file);
  }
});
