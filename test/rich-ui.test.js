/**
 * RICH UI -- the per-turn hint that makes chat agents use show_ui by default, OFF in
 * fast mode (fast stays the fastest mode) and off where the reader cannot see a block.
 * Unit rule here; each injection site is pinned below on its real path:
 *   - main chat, Pi lane: lib/channel-router.js#prompt (also Telegram / WhatsApp)
 *   - main chat, Claude lane: routes/realtime/chat.js
 *   - workspace chats: lib/workspace-agent-manager.js#prompt
 *   - Live Assist: lib/live-assist-session.js#_initAgent (fast is read at boot there)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { RICH_UI_BLOCK, richUiBlockOrEmpty } from '../scripts/core/rich-ui.js';
import { FAST_MODE_BLOCK } from '../scripts/core/fast-mode.js';
import { ChannelRouter } from '../scripts/dashboard/server/lib/channel-router.js';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { LiveAssistSession } from '../scripts/dashboard/server/lib/live-assist-session.js';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';

const RICH = RICH_UI_BLOCK.trim();
const FAST = FAST_MODE_BLOCK.trim();

/** A data root whose advanced settings say `fast_mode_enabled: fast`, factory stages off. */
function tempRoot(fast) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rich-ui-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    fast_mode_enabled: fast,
    chat_inactivity_timeout_minutes: 0,
    factory_enable_multiagent_injection: false,
    factory_enable_pre_execution_planning: false,
    factory_enable_evaluation: false,
    factory_enable_checkpoints: false,
    factory_enable_skill_extraction: false,
    factory_enable_model_per_role: false,
  }));
  return root;
}

test('richUiBlockOrEmpty: the block only when fast is off AND the reader can see it', () => {
  assert.equal(richUiBlockOrEmpty({ fast: false, canRender: true }), RICH_UI_BLOCK);
  assert.equal(richUiBlockOrEmpty({ fast: true, canRender: true }), '');
  assert.equal(richUiBlockOrEmpty({ fast: false, canRender: false }), '');
  assert.equal(richUiBlockOrEmpty({ fast: true, canRender: false }), '');
});

test('RICH_UI_BLOCK names show_ui and makes it the default for data-shaped answers', () => {
  assert.match(RICH_UI_BLOCK, /RICH UI/);
  assert.match(RICH_UI_BLOCK, /show_ui/);
  assert.match(RICH_UI_BLOCK, /by\s+default/i);
  assert.match(RICH_UI_BLOCK, /stand on its\s+own/i);
});

// --- main chat, Pi lane ---------------------------------------------------------

async function routerTurn(root, channelId, meta) {
  const texts = [];
  const session = {
    isStreaming: false,
    subscribe: () => () => {},
    async prompt(text) { texts.push(text); },
  };
  let buf = '';
  const router = new ChannelRouter(root, {
    session: { get: () => session, getOrCreate: async () => session, reset: () => {} },
    piEvents: () => () => {},
    laneActivity: () => {},
    appendHistory: () => {},
    streamText: { get: () => buf, set: (t) => { buf = t; }, clear: () => { buf = ''; } },
  });
  router.registerChannel(channelId, () => {});
  await router.prompt(channelId, 'compare my three accounts', undefined, meta);
  return texts[0];
}

test('Pi lane, web chat, fast off: the turn carries the RICH UI block', async () => {
  const sent = await routerTurn(tempRoot(false), 'websocket', { fastOverride: null });
  assert.ok(sent.includes(RICH), sent.slice(0, 200));
  assert.ok(!sent.includes(FAST));
  assert.ok(sent.endsWith('compare my three accounts'));
});

test('Pi lane, web chat, fast ON for this chat: fast block only, no RICH UI', async () => {
  const sent = await routerTurn(tempRoot(false), 'websocket', { fastOverride: true });
  assert.ok(sent.includes(FAST));
  assert.ok(!sent.includes(RICH), 'fast mode must not be slowed by UI blocks');
});

test('Pi lane, Telegram, fast off: no RICH UI -- Telegram cannot draw a block', async () => {
  const sent = await routerTurn(tempRoot(false), 'telegram', undefined);
  assert.ok(!sent.includes(RICH));
});

// --- main chat, Claude lane -------------------------------------------------------

async function claudeLaneTurn(root, message) {
  const sent = [];
  const pool = new MainChatPool(root, {
    createRouter: () => ({ registerChannel() {}, getActivitySnapshot() { return null; }, onResponseComplete() {}, async prompt() {} }),
    reflect: null,
  });
  const { wss } = setupChatWebSocket(root, pool, {});
  const handlers = {};
  const ws = { readyState: 1, sent: [], on(e, h) { handlers[e] = h; }, send(d) { this.sent.push(d); } };
  wss.emit('connection', ws);
  const chatId = ws.sent.map((s) => JSON.parse(s)).reverse().find((m) => m.type === 'chat_history')?.chatId;
  const mgr = pool.runtime(chatId).manager;
  mgr.getActiveBackendName = () => 'claude-code';
  mgr.promptClaude = async (text) => { sent.push(text); };
  handlers.message(Buffer.from(JSON.stringify({ chatId, type: 'prompt', ...message })), false);
  for (let i = 0; i < 50 && sent.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  return sent[0];
}

test('Claude lane, fast off: the turn carries the RICH UI block', async () => {
  const sent = await claudeLaneTurn(tempRoot(false), { text: 'compare my three accounts' });
  assert.ok(sent, 'the turn must reach the Claude lane');
  assert.ok(sent.includes(RICH));
  assert.ok(sent.endsWith('compare my three accounts'));
});

test('Claude lane, fast on: no RICH UI', async () => {
  const sent = await claudeLaneTurn(tempRoot(true), { text: 'compare my three accounts' });
  assert.ok(sent.includes(FAST));
  assert.ok(!sent.includes(RICH));
});

// --- workspace chats --------------------------------------------------------------

async function workspaceTurn(fast) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rich-ui-ws-'));
  const backends = [];
  const manager = new WorkspaceAgentManager({
    backendFactory: () => { const b = makeFakeBackend(); backends.push(b); return b; },
    wsManager: { get(id) { return { id, directory: dir }; } },
    threadManager: { async delegate() { return { id: 'th-fake-0001' }; } },
    memorySearch: async () => [],
    projectRoot: dir,
    readSettings: () => ({ fast_mode_enabled: fast, default_model: null }),
  });
  await manager.prompt('w1', null, { text: 'compare my three accounts' });
  return backends[0].prompts[0].text;
}

test('workspace chat, fast off: the turn carries the RICH UI block', async () => {
  const sent = await workspaceTurn(false);
  assert.ok(sent.includes(RICH));
  assert.ok(sent.endsWith('compare my three accounts'));
});

test('workspace chat, fast on: no RICH UI', async () => {
  const sent = await workspaceTurn(true);
  assert.ok(sent.includes(FAST));
  assert.ok(!sent.includes(RICH));
});

// --- Live Assist ----------------------------------------------------------------

async function liveAssistBoot(fast) {
  const root = tempRoot(fast);
  const boots = [];
  const s = new LiveAssistSession(root, { agentName: 't', sessionMode: 'full' }, null, {
    bootstrap: async (_root, opts) => {
      boots.push(opts);
      return { session: { model: { api: 'fake' }, isStreaming: false, subscribe: () => () => {}, async prompt() {} } };
    },
    disposeSession: async () => {},
  });
  s._resolveModel = () => null;
  await s.processChunk('chunk-1', 'what were the Q3 numbers?', Date.now(), () => {});
  const opts = boots[0];
  return { tools: opts.customTools.map((t) => t.name), system: opts.loaderOptions.appendSystemPromptOverride([]).join('\n') };
}

test('Live Assist, fast off: booted with show_ui and the RICH UI block in its system prompt', async () => {
  const { tools, system } = await liveAssistBoot(false);
  assert.deepEqual(tools, ['show_ui']);
  assert.ok(system.includes(RICH));
});

test('Live Assist, fast on: no show_ui tool and no RICH UI block', async () => {
  const { tools, system } = await liveAssistBoot(true);
  assert.deepEqual(tools, []);
  assert.ok(!system.includes(RICH));
});
