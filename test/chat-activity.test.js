/**
 * The `chat-activity` stream topic (plan 2026-09-27-project-chat-panel.md,
 * Task 1.3): which agent chats are running, queued, errored or unread, across
 * every workspace AND the General project's two main-chat lanes.
 *
 * Three layers, tested separately:
 *  - `lib/chat-activity.js` -- the pure row reducer and snapshot builder;
 *  - `WorkspaceAgentManager` -- holds a row per chat and drives it from turn
 *    events, the cap queue and markRead;
 *  - `ChatSessionManager` (agent-chat.js) -- the General lanes, fed from the
 *    Claude bridge and the Pi channel-router broadcast.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  idleRow, reduceActivity, computeChatActivity, describeToolAction, ERROR_TEXT_MAX,
} from '../scripts/dashboard/server/lib/chat-activity.js';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';

const base = () => idleRow({ workspaceId: 'w1', chatId: 'ac-1', harness: 'pi', title: 'T' });

// --- pure ---------------------------------------------------------------------

test('a quiet system yields { chats: {} }', () => {
  assert.deepEqual(computeChatActivity([]), { chats: {} });
  assert.deepEqual(computeChatActivity([[base()]]), { chats: {} }, 'idle rows are OMITTED');
});

test('the snapshot keys non-idle rows by workspaceId/chatId across sources', () => {
  const running = reduceActivity(base(), { type: 'start' }, { now: 1000 });
  const general = reduceActivity(
    idleRow({ workspaceId: 'general', chatId: 'c-9', harness: 'claude-code', title: 'Main' }),
    { type: 'error', error: 'boom' }, { now: 5 },
  );
  const snap = computeChatActivity([[running], [general, base()]]);
  assert.deepEqual(Object.keys(snap.chats).sort(), ['general/c-9', 'w1/ac-1']);
  assert.equal(snap.chats['w1/ac-1'].state, 'running');
  assert.equal(snap.chats['w1/ac-1'].startedAt, 1000);
});

test('a turn end is unread unless the chat is being viewed', () => {
  const running = reduceActivity(base(), { type: 'start' }, { now: 1 });
  assert.equal(reduceActivity(running, { type: 'end' }, { viewed: false }).state, 'unread');
  assert.equal(reduceActivity(running, { type: 'end' }, { viewed: true }).state, 'idle');
});

test('an error row carries errorText, truncated, and a later end does not hide it', () => {
  const long = 'x'.repeat(500);
  const err = reduceActivity(reduceActivity(base(), { type: 'start' }, { now: 1 }), { type: 'error', error: long }, {});
  assert.equal(err.state, 'error');
  assert.equal(err.errorText.length, ERROR_TEXT_MAX);
  assert.equal(reduceActivity(err, { type: 'end' }, { viewed: false }).state, 'error');
  assert.equal(reduceActivity(err, { type: 'read' }, {}).state, 'idle', 'reading clears it');
});

test('lastAction is the tool name plus a short arg only when one exists', () => {
  assert.equal(describeToolAction('bash', null), 'bash');
  assert.equal(describeToolAction('bash', { command: 'npx tsx --test x' }), 'bash npx tsx --test x');
  assert.equal(describeToolAction('read', { path: 'a/b.js' }), 'read a/b.js');
  assert.equal(describeToolAction('weird', { n: 3 }), 'weird', 'no invented arg');
  const running = reduceActivity(base(), { type: 'start' }, { now: 1 });
  assert.equal(reduceActivity(running, { type: 'tool', tool: 'bash' }, {}).lastAction, 'bash');
});

test('read leaves a running or queued row alone', () => {
  const running = reduceActivity(base(), { type: 'start' }, { now: 1 });
  assert.equal(reduceActivity(running, { type: 'read' }, {}), running);
  const queued = reduceActivity(base(), { type: 'queued' }, {});
  assert.equal(reduceActivity(queued, { type: 'read' }, {}), queued);
});

// --- WorkspaceAgentManager ------------------------------------------------------

function makeMgr(settings = { max_parallel_chats: 4 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-act-'));
  const built = new Map();
  const backendFactory = (ws, chat) => {
    const b = makeFakeBackend({ script: () => [] });
    const subs = new Set();
    const orig = b.subscribe.bind(b);
    b.subscribe = (h) => { subs.add(h); const off = orig(h); return () => { subs.delete(h); off(); }; };
    b.emit = (ev) => { for (const h of subs) h(ev); };
    built.set(chat.id, b);
    return b;
  };
  const mgr = new WorkspaceAgentManager({
    backendFactory,
    wsManager: { get(id) { return { id, directory: dir }; } },
    projectRoot: dir,
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    readSettings: () => settings,
  });
  return { mgr, built };
}

test('manager: running on prompt, lastAction from tool_start, unread on turn_end with no viewer', async () => {
  const { mgr, built } = makeMgr();
  const changes = [];
  mgr.events.on('change', (c) => changes.push(c));
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  mgr.subscribe('ws1', '*', () => {}); // a '*' subscriber is NOT a viewer

  await mgr.prompt('ws1', chat.id, { text: 'go' });
  const running = mgr.getActivity('ws1', chat.id);
  assert.equal(running.state, 'running');
  assert.equal(running.harness, 'pi');
  assert.equal(running.title, 'Agent chat');
  assert.ok(typeof running.startedAt === 'number');

  built.get(chat.id).emit({ type: 'tool_start', stepId: 's', tool: 'bash' });
  assert.equal(mgr.getActivity('ws1', chat.id).lastAction, 'bash');

  built.get(chat.id).emit({ type: 'turn_end', text: 'done' });
  built.get(chat.id).emit({ type: 'agent_end' });
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'unread');
  assert.ok(changes.length >= 3, 'every transition emits change');

  mgr.markRead('ws1', chat.id);
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'idle');
  assert.deepEqual(computeChatActivity([mgr.activityRows()]), { chats: {} });
});

test('manager: a subscriber is not a watcher; only a held watch makes the end idle', async () => {
  const { mgr, built } = makeMgr();
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  mgr.subscribe('ws1', chat.id, () => {});
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  built.get(chat.id).emit({ type: 'turn_end', text: 'done' });
  built.get(chat.id).emit({ type: 'agent_end' });
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'unread', 'subscribed, nobody watching');

  const unwatch = mgr.watch('ws1', chat.id);
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'idle', 'the first watch reads it');
  await mgr.prompt('ws1', chat.id, { text: 'again' });
  built.get(chat.id).emit({ type: 'turn_end', text: 'done' });
  built.get(chat.id).emit({ type: 'agent_end' });
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'idle');
  unwatch();
  unwatch(); // idempotent: a second release must not cancel another socket's watch
  await mgr.prompt('ws1', chat.id, { text: 'third' });
  built.get(chat.id).emit({ type: 'turn_end', text: 'done' });
  built.get(chat.id).emit({ type: 'agent_end' });
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'unread');
});

test('manager: a terminal error becomes an error row with errorText', async () => {
  const { mgr, built } = makeMgr();
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  built.get(chat.id).emit({ type: 'error', error: 'provider said 503' });
  const row = mgr.getActivity('ws1', chat.id);
  assert.equal(row.state, 'error');
  assert.equal(row.errorText, 'provider said 503');
  assert.equal(mgr.isTurnActive('ws1', chat.id), false);
});

test('manager: a prompt over the cap shows as a queued row in the snapshot', async () => {
  const { mgr } = makeMgr({ max_parallel_chats: 1 });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.prompt('ws1', a.id, { text: 'a' });
  await mgr.prompt('ws1', b.id, { text: 'b' });
  const snap = computeChatActivity([mgr.activityRows()]);
  assert.equal(snap.chats[`ws1/${a.id}`].state, 'running');
  assert.equal(snap.chats[`ws1/${b.id}`].state, 'queued');
  assert.equal(snap.chats[`ws1/${b.id}`].harness, 'claude-code');
});

test('manager: abort returns a running row to idle', async () => {
  const { mgr } = makeMgr();
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  mgr.abort('ws1', chat.id);
  assert.equal(mgr.getActivity('ws1', chat.id).state, 'idle');
});

test('manager: deleting a chat drops its row', async () => {
  const { mgr, built } = makeMgr();
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  built.get(chat.id).emit({ type: 'turn_end', text: 'x' });
  built.get(chat.id).emit({ type: 'agent_end' });
  await mgr.deleteChat('ws1', chat.id);
  assert.deepEqual(computeChatActivity([mgr.activityRows()]), { chats: {} });
});

// --- General lanes (agent-chat.js) --------------------------------------------

function makeFakeClaude() {
  const subs = new Set();
  return {
    name: 'claude-code',
    subscribe(h) { subs.add(h); return () => subs.delete(h); },
    async getOrCreateSession() {},
    async prompt() {},
    abort() {},
    async setModel() {},
    async dispose() { subs.clear(); },
    emit(ev) { for (const h of subs) h(ev); },
  };
}

function makeChatManager() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lane-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  let claude = null;
  const mgr = new ChatSessionManager(root, {
    claudeFactory: () => (claude = makeFakeClaude()),
    writeMcpConfig: () => path.join(root, 'mcp.json'),
  });
  return { mgr, claude: () => claude };
}

test('General lane: a fake claude turn reports running then unread, keyed general/<chatId>', async () => {
  const { mgr, claude } = makeChatManager();
  const seen = [];
  mgr.onLaneActivity((row) => seen.push(row.state));
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  const chatId = mgr.getCurrentChatId();

  claude().emit({ type: 'text_delta', delta: 'hi' });
  claude().emit({ type: 'tool_start', stepId: 's', tool: 'Read' });
  let rows = computeChatActivity([mgr.getLaneActivityRows()]).chats;
  assert.equal(rows[`general/${chatId}`].state, 'running');
  assert.equal(rows[`general/${chatId}`].harness, 'claude-code');
  assert.equal(rows[`general/${chatId}`].lastAction, 'Read');

  claude().emit({ type: 'turn_end', text: 'hi' });
  claude().emit({ type: 'agent_end' });
  rows = computeChatActivity([mgr.getLaneActivityRows()]).chats;
  assert.equal(rows[`general/${chatId}`].state, 'unread', 'nobody is connected to the main chat');
  assert.deepEqual(seen.filter((s, i) => s !== seen[i - 1]), ['running', 'unread']);
});

test('General lane: with a main-chat client viewing that lane, the end is idle', async () => {
  const { mgr, claude } = makeChatManager();
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  mgr.setMainChatViewers(1);
  claude().emit({ type: 'text_delta', delta: 'hi' });
  claude().emit({ type: 'agent_end' });
  assert.deepEqual(computeChatActivity([mgr.getLaneActivityRows()]), { chats: {} });
});

test('General lane: the Pi lane reports through reportLaneEvent (channel-router shape)', () => {
  const { mgr } = makeChatManager();
  const chatId = mgr.getCurrentChatId();
  mgr.reportLaneEvent('pi', { type: 'tool_start', toolName: 'bash', toolInput: { command: 'ls' } });
  let row = computeChatActivity([mgr.getLaneActivityRows()]).chats[`general/${chatId}`];
  assert.equal(row.state, 'running');
  assert.equal(row.lastAction, 'bash ls');
  mgr.reportLaneEvent('pi', { type: 'api_error', stopReason: 'error', error: 'rate limited' });
  row = computeChatActivity([mgr.getLaneActivityRows()]).chats[`general/${chatId}`];
  assert.equal(row.state, 'error');
  assert.equal(row.errorText, 'rate limited');
});

test('ask: a message landing with no turn marks an idle chat unread unless it is viewed; running, queued and error rows are left alone', () => {
  const idle = base();
  assert.equal(reduceActivity(idle, { type: 'ask' }, { viewed: false }).state, 'unread');
  assert.equal(reduceActivity(idle, { type: 'ask' }, { viewed: true }), idle, 'a viewed chat needs no mark');
  const running = reduceActivity(idle, { type: 'start' }, { now: 1 });
  assert.equal(reduceActivity(running, { type: 'ask' }, { viewed: false }), running);
  const queued = reduceActivity(idle, { type: 'queued' });
  assert.equal(reduceActivity(queued, { type: 'ask' }, { viewed: false }), queued);
  const errored = reduceActivity(idle, { type: 'error', error: 'boom' });
  assert.equal(reduceActivity(errored, { type: 'ask' }, { viewed: false }), errored);
  const unread = reduceActivity(idle, { type: 'ask' }, { viewed: false });
  assert.equal(reduceActivity(unread, { type: 'ask' }, { viewed: false }), unread);
  assert.equal(reduceActivity(unread, { type: 'read' }).state, 'idle', 'reading clears it the ordinary way');
});
