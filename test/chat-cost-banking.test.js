/**
 * Phase 5 (plan 2026-09-27-project-chat-panel.md): every chat turn's spend is
 * BANKED in the shared ledger, so the daily budget gate sees it.
 *
 * Before this, `WorkspaceAgentManager` summed Claude `turn_end.cost` into a
 * per-entry total and wrote nothing, and the main chat wrote nothing at all --
 * so the two surfaces the owner uses most were invisible to
 * `MEMORY/daily_cost.json`. Parallel chats multiply that.
 *
 * Every test points the ledger at a TEMP data root; the live one is never
 * written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { createPiBackend } from '../scripts/dashboard/server/lib/backends/pi-backend.js';

const settle = () => new Promise((r) => setTimeout(r, 30));

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cost-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  return root;
}

/** The ledger rows and the daily total under `root`. */
function ledger(root) {
  const eventsPath = path.join(root, 'MEMORY', 'events.jsonl');
  const rows = fs.existsSync(eventsPath)
    ? fs.readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const dailyPath = path.join(root, 'MEMORY', 'daily_cost.json');
  const daily = fs.existsSync(dailyPath) ? JSON.parse(fs.readFileSync(dailyPath, 'utf8')) : null;
  return { stats: rows.filter((r) => r.type === 'stats'), daily };
}

test('workspace chat: a turn_end {cost: 0.0123} banks exactly one ledger row with that amount and the chat id', async () => {
  const root = tmpRoot();
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cost-ws-'));
  const mgr = new WorkspaceAgentManager({
    backendFactory: (w, chat) => makeFakeBackend({
      name: chat.backend,
      script: () => [{ type: 'turn_end', text: 'ok', cost: 0.0123 }, { type: 'agent_end' }],
    }),
    wsManager: { get(id) { return { id, directory: wsDir }; } },
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    projectRoot: root,
    readSettings: () => ({ max_parallel_chats: 4, fast_mode_enabled: false }),
  });
  const chat = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.prompt('ws1', chat.id, { text: 'go' });
  await settle();

  const { stats, daily } = ledger(root);
  assert.equal(stats.length, 1, 'exactly one row');
  assert.equal(stats[0].cost, 0.0123);
  assert.equal(stats[0].chatId, chat.id);
  assert.equal(stats[0].workspaceId, 'ws1');
  assert.equal(stats[0].harness, 'claude-code');
  assert.equal(stats[0].task, `chat:ws1/${chat.id}`);
  assert.equal(daily.total_usd, 0.0123, 'the budget gate\'s ledger saw it');
});

test('workspace chat: a turn with no cost banks nothing', async () => {
  const root = tmpRoot();
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-cost-ws-'));
  const mgr = new WorkspaceAgentManager({
    backendFactory: () => makeFakeBackend({ script: () => [{ type: 'turn_end', text: 'ok' }, { type: 'agent_end' }] }),
    wsManager: { get(id) { return { id, directory: wsDir }; } },
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    projectRoot: root,
    readSettings: () => ({ max_parallel_chats: 4, fast_mode_enabled: false }),
  });
  await mgr.prompt('ws1', null, { text: 'go' });
  await settle();
  assert.deepEqual(ledger(root), { stats: [], daily: null });
});

// --- Pi: the SDK's cost is CUMULATIVE per session, so a turn banks the delta --

function fakePiSession(costs) {
  const subs = new Set();
  let i = 0;
  let current = costs[0];
  return {
    isStreaming: false,
    subscribe(h) { subs.add(h); return () => subs.delete(h); },
    emit(ev) { for (const h of subs) h(ev); },
    async prompt() {},
    abort() {},
    /** Advance the session's cumulative cost to the next value in the sequence. */
    step() { current = costs[++i]; },
    getSessionStats() { return { cost: current }; },
  };
}

test('pi-backend: turn_end carries the per-turn DELTA of the session cost, from the attach baseline', async () => {
  // 0.50 was spent before this backend attached (a resumed session): it must
  // not be banked again.
  const session = fakePiSession([0.5, 0.51, 0.53, 0.53]);
  const backend = createPiBackend({
    chatManager: { async getOrCreateSession() { return session; }, onPiEvent: (fn) => session.subscribe(fn) },
  });
  const ends = [];
  backend.subscribe((e) => { if (e.type === 'turn_end') ends.push(e.cost); });
  await backend.getOrCreateSession();
  session.step(); session.emit({ type: 'turn_end' });
  session.step(); session.emit({ type: 'turn_end' });
  session.step(); session.emit({ type: 'turn_end' });
  assert.equal(ends.length, 3);
  assert.ok(Math.abs(ends[0] - 0.01) < 1e-12);
  assert.ok(Math.abs(ends[1] - 0.02) < 1e-12);
  assert.equal(ends[2], 0, 'a free turn is zero, not negative and not repeated');
});

// --- Main chat (General project) ------------------------------------------

function makeChat() {
  const root = tmpRoot();
  let claude = null;
  const mgr = new ChatSessionManager(root, {
    claudeFactory: () => {
      const subs = new Set();
      claude = {
        name: 'claude-code',
        subscribe(h) { subs.add(h); return () => subs.delete(h); },
        async getOrCreateSession() {}, async prompt() {}, abort() {}, async setModel() {},
        async dispose() { subs.clear(); },
        emit(ev) { for (const h of subs) h(ev); },
      };
      return claude;
    },
    writeMcpConfig: () => path.join(root, 'mcp.json'),
  });
  return { mgr, root, claude: () => claude };
}

test('main chat, Claude lane: turn_end.cost is banked once with the lane chat id', async () => {
  const { mgr, root, claude } = makeChat();
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  const chatId = mgr.getCurrentChatId();
  claude().emit({ type: 'text_delta', delta: 'x' });
  claude().emit({ type: 'turn_end', text: 'x', cost: 0.042 });
  claude().emit({ type: 'agent_end' });
  await settle();
  const { stats, daily } = ledger(root);
  assert.equal(stats.length, 1);
  assert.equal(stats[0].cost, 0.042);
  assert.equal(stats[0].chatId, chatId);
  assert.equal(stats[0].workspaceId, 'general');
  assert.equal(daily.total_usd, 0.042);
});

test('main chat, Pi lane: each turn banks the session-cost delta from when the session was attached', async () => {
  const { mgr, root } = makeChat();
  const chatId = mgr.getCurrentChatId();
  const session = fakePiSession([0.2, 0.25, 0.25, 0.3]);
  mgr._attachPiSessionForCost(session); // what getOrCreateSession does on creation
  session.step(); mgr.reportLaneEvent('pi', { type: 'turn_end' });
  mgr.reportLaneEvent('pi', { type: 'agent_end' });   // same total: nothing more
  session.step(); mgr.reportLaneEvent('pi', { type: 'turn_end' }); // free turn
  session.step(); mgr.reportLaneEvent('pi', { type: 'agent_end' });
  await settle();
  const { stats, daily } = ledger(root);
  assert.deepEqual(stats.map((s) => Math.round(s.cost * 1e6) / 1e6), [0.05, 0.05]);
  assert.ok(stats.every((s) => s.chatId === chatId && s.workspaceId === 'general' && s.harness === 'pi'));
  assert.ok(Math.abs(daily.total_usd - 0.1) < 1e-9);
});
