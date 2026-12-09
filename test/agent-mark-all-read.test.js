/**
 * "Mark all read" for an agent: every unread or error mark of that agent's chats clears, through
 * the same `read` transition opening a chat uses (lib/chat-activity.js). Real pool and stores on
 * a temp root (test/fixtures/chat-kinds-env.js); a chat whose runtime is live and one whose
 * runtime was released (the mark is then held by the pool alone) both clear.
 *   MainChatPool#markRead(chatId), agent kind `markAllRead(slug)`, POST /api/chat-projects/:id/read
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import express from 'express';
import { createAgentChatKind } from '../scripts/dashboard/server/lib/chat-kinds.js';
import chatProjectsRouter from '../scripts/dashboard/server/routes/workspace/chat-projects.js';
import { general } from './fixtures/chat-kinds-env.js';
import { writePack } from './helpers/agent-pack-fixture.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

async function env() {
  const g = general();
  const agentsDir = path.join(g.root, 'AGENTS');
  writePack(agentsDir, 'researcher');
  writePack(agentsDir, 'designer');
  const agentKind = createAgentChatKind({ dataRoot: g.root, mainChats: g.mainChats });
  const mk = async (slug) => (await agentKind.newChat({ projectId: slug }, { harness: 'pi' })).chatId;
  const live = await mk('researcher');
  const released = await mk('researcher');
  const other = await mk('designer');
  for (const id of [live, released, other]) g.mainChats.markUnread(id);
  await g.mainChats.release(released);
  const unread = () => [...g.mainChats.getLaneActivityRows()].filter((r) => r.state === 'unread').map((r) => r.chatId).sort();
  return { ...g, agentKind, live, released, other, unread };
}

test('the setup: three unread chats, one of them with no live runtime', async () => {
  const e = await env();
  assert.deepEqual(e.unread(), [e.live, e.released, e.other].sort());
  assert.equal(e.mainChats.peek(e.released), null);
  assert.ok(e.mainChats.peek(e.live));
});

test('MainChatPool#markRead clears one chat mark and reports it; a chat with no mark is a no-op', async () => {
  const e = await env();
  const seen = [];
  e.mainChats.onLaneActivity((row) => seen.push([row.chatId, row.state]));
  assert.equal(e.mainChats.markRead(e.released), true);
  assert.equal(e.mainChats.markRead(e.live), true);
  assert.deepEqual(e.unread(), [e.other]);
  // Each clear was announced (the chat-activity topic and the saved marks follow lane activity).
  assert.deepEqual(seen.sort(), [[e.live, 'idle'], [e.released, 'idle']].sort());
  assert.equal(e.mainChats.markRead(e.live), false);
  assert.equal(e.mainChats.peek(e.released), null, 'marking read builds no runtime');
});

test('agent kind markAllRead clears that agent only and counts what it cleared', async () => {
  const e = await env();
  assert.deepEqual(await e.agentKind.markAllRead('researcher'), { cleared: 2 });
  assert.deepEqual(e.unread(), [e.other]);
  assert.deepEqual(await e.agentKind.markAllRead('researcher'), { cleared: 0 });
  await assert.rejects(e.agentKind.markAllRead('nobody'), (err) => err.status === 404);
});

test('POST /api/chat-projects/:projectId/read: an agent 200, General and a workspace 400, unknown 404', async () => {
  const e = await env();
  const app = express();
  app.use(express.json());
  app.use('/api/chat-projects', chatProjectsRouter({
    kinds: { general: e.kind, workspace: { kind: 'workspace', list: async () => [], has: () => false }, agent: e.agentKind },
    terminals: { list: () => [] }, agents: { has: (id) => id === 'fw-known' }, ledger: { chatCostTotals: async () => new Map() },
  }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const post = async (id) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/chat-projects/${id}/read`, { method: 'POST' });
    return { status: r.status, body: await r.json() };
  };
  assert.deepEqual(await post('researcher'), { status: 200, body: { ok: true, cleared: 2 } });
  assert.deepEqual(e.unread(), [e.other]);
  assert.equal((await post('general')).status, 400);
  assert.equal((await post('nobody')).status, 404);
});
