/**
 * General's chat sidebar rows (GET /api/chat-projects) used chat-store's sync
 * listChats on the main thread. listChatsAsync must return the identical list,
 * and the route must answer with the sync fs calls under the data root throwing.
 */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import chatProjectsRouter from '../scripts/dashboard/server/routes/workspace/chat-projects.js';
import { createGeneralChatKind, createWorkspaceChatKind, createAgentChatKind } from '../scripts/dashboard/server/lib/chat-kinds.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { ledgerPath } from '../scripts/core/cost-tracking.js';
import { createLedgerProjection } from '../scripts/core/ledger-projection.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-store-async-'));
let server;
let base;

before(() => {
  const a = chatStore.createChat(root, { title: 'A', messages: [{ id: 'm1', role: 'user', content: 'hello   world' }] });
  const b = chatStore.createChat(root, { backend: 'claude-code', pinned: true });
  chatStore.saveChat(root, { ...b, title: 'B' });
  const dir = path.join(root, 'CHAT-SESSIONS');
  fs.writeFileSync(path.join(dir, 'chat-1-zzzz.json'), '{ not json');
  fs.writeFileSync(path.join(dir, 'chat-notvalid.json'), '{}');
  fs.writeFileSync(path.join(dir, '.hidden.json'), '{}');
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'x');
  assert.ok(a.id);
  const ledger = createLedgerProjection(ledgerPath(path.join(root, 'MEMORY')));
  const app = express();
  const mainChats = new MainChatPool(root, { reflect: null });
  const kinds = {
    general: createGeneralChatKind({ dataRoot: root, mainChats }),
    agent: createAgentChatKind({ dataRoot: root, mainChats }),
    workspace: createWorkspaceChatKind({ wsManager: { list: () => [], get: () => null }, agents: {} }),
  };
  app.use('/api/chat-projects', chatProjectsRouter({ kinds, terminals: { list: () => [] }, agents: {}, ledger }));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/chat-projects`;
});
after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('listChatsAsync deep-equals listChats', async () => {
  const sync = chatStore.listChats(root);
  assert.equal(sync.length, 2);
  assert.deepEqual(await chatStore.listChatsAsync(root), sync);
});

test('listChatsAsync on a root with no CHAT-SESSIONS is [] (and creates it, like listChats)', async () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-store-bare-'));
  try {
    assert.deepEqual(await chatStore.listChatsAsync(bare), []);
    assert.ok(fs.existsSync(path.join(bare, 'CHAT-SESSIONS')));
  } finally { fs.rmSync(bare, { recursive: true, force: true }); }
});

test('GET /api/chat-projects answers with sync fs calls under the data root throwing', async () => {
  const stubs = ['readdirSync', 'readFileSync', 'statSync', 'existsSync', 'mkdirSync'].map((name) => {
    const real = fs[name];
    return mock.method(fs, name, function (p, ...rest) {
      if (String(p).startsWith(root) && String(p).includes('CHAT-SESSIONS')) throw new Error(`sync ${name} on request path: ${p}`);
      return real.call(this, p, ...rest);
    });
  });
  try {
    const res = await fetch(base);
    assert.equal(res.status, 200);
    const { projects } = await res.json();
    assert.equal(projects[0].chats.length, 2);
  } finally {
    for (const s of stubs) s.mock.restore();
  }
});
