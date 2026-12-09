/**
 * Step 4 of docs/plans/2026-09-28-chat-capabilities.md: the agent tools are GENERATED
 * from the capability registry's modules -- one tool per capability with an `action`
 * enum -- and every call goes through POST /api/capabilities/invoke (the REST
 * registry decides risk, confirmation and cards; the tool keeps no second copy).
 *
 * They are OPT-IN: only chat surfaces (main chat and workspace chats, on both
 * harnesses) turn them on. A headless task, a council seat or any other agent never
 * gets them -- nobody is there to tap Confirm, and a council seat convening councils
 * would recurse.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createCapabilityTools } from '../scripts/dashboard/server/lib/capabilities/tools.js';
import { CAPABILITY_MODULES } from '../scripts/dashboard/server/lib/capabilities/modules.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';
import { writePiMcpConfig } from '../scripts/dashboard/server/lib/backends/pi-mcp-config.js';
import { parsePiMcpServerArgs } from '../scripts/dashboard/server/lib/backends/pi-mcp-server.js';

const fakeModule = {
  id: 'council',
  title: 'Council',
  description: 'Convene multi-agent councils.',
  actions: {
    list: { risk: 'read', summary: 'Recent councils', params: { type: 'object', properties: {}, additionalProperties: false } },
    convene: {
      risk: 'spend', summary: 'Create and start a council', describe: () => 'x',
      params: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false },
    },
  },
  job: { snapshot: async () => ({}), watch: () => [] },
};

function fakeFetch(status, body) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fn, calls };
}

test('one tool per capability, with its actions as an enum and risk spelled out', () => {
  const [tool] = createCapabilityTools({ modules: [fakeModule], dashboardFetch: async () => {}, dashboardBaseUrl: 'http://x' });
  assert.equal(tool.name, 'council');
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'convene']);
  assert.deepEqual(tool.parameters.required, ['action']);
  assert.match(tool.description, /convene \(spend/);
  assert.match(tool.description, /confirm/i, 'the model is told a spend action needs the user\'s tap');
  assert.match(tool.description, /question/, 'each action\'s params are described');
  // Measured in a browser 2026-09-28: after the user CANCELED a confirm card and asked again,
  // the agent pointed them back at the dead card instead of calling the action again.
  assert.match(tool.description, /canceled or expired card cannot be confirmed/i);
  assert.match(tool.description, /call the action again/i);
});

test('execute posts to the invoke endpoint and returns the text plus the card envelope', async () => {
  const { fn, calls } = fakeFetch(200, { text: 'Council ready to start.', card: { id: 'card-1', capability: 'council', kind: 'confirm', title: 'Council: convene' } });
  const [tool] = createCapabilityTools({ modules: [fakeModule], dashboardFetch: fn, dashboardBaseUrl: 'http://127.0.0.1:9' });
  const out = await tool.execute('call-1', { action: 'convene', params: { question: 'Move?' } });
  assert.equal(calls[0].url, 'http://127.0.0.1:9/api/capabilities/invoke');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(calls[0].init.body, { capability: 'council', action: 'convene', params: { question: 'Move?' } });
  const text = out.content[0].text;
  assert.match(text, /^Council ready to start\./);
  assert.match(text, /<exsecai-card>\{"v":1,"id":"card-1","capability":"council","kind":"confirm","title":"Council: convene"\}<\/exsecai-card>/);
});

test('a refusal says so and that nothing ran; an unreachable dashboard too', async () => {
  const { fn } = fakeFetch(400, { error: 'params.question is required' });
  const [tool] = createCapabilityTools({ modules: [fakeModule], dashboardFetch: fn, dashboardBaseUrl: 'http://x' });
  const out = await tool.execute('c', { action: 'convene', params: {} });
  assert.match(out.content[0].text, /rejected \(400\): params\.question is required/);
  assert.match(out.content[0].text, /Nothing was started/);
  const [down] = createCapabilityTools({ modules: [fakeModule], dashboardFetch: async () => { throw new Error('ECONNREFUSED'); }, dashboardBaseUrl: 'http://x' });
  assert.match((await down.execute('c', { action: 'list' })).content[0].text, /could not reach the dashboard.*ECONNREFUSED/);
});

test('a chat\'s capability tools post its chat key as the caller (General and workspace); no chat, no caller', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tools-caller-'));
  const callerOf = async (opts) => {
    const { fn, calls } = fakeFetch(200, { text: 'ok' });
    const fleetTool = createSharedAgentTools(root, { capabilityTools: true, dashboardFetch: fn, dashboardBaseUrl: 'http://x', ...opts })
      .find((t) => t.name === 'fleet');
    await fleetTool.execute('c', { action: 'overview', params: {} });
    return calls[0].init.body.caller;
  };
  assert.equal(await callerOf({ chatId: 'chat-1-abcd' }), 'general/chat-1-abcd');
  assert.equal(await callerOf({ chatId: 'ac-9', workspaceId: 'ws1' }), 'ws1/ac-9');
  assert.equal(await callerOf({}), undefined);
});

test('the shared tools include the capability tools ONLY when opted in', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tools-'));
  const names = (opts) => createSharedAgentTools(root, opts).map((t) => t.name);
  const ids = CAPABILITY_MODULES.map((m) => m.id);
  assert.ok(ids.length >= 7, 'the first-wave capabilities are registered');
  for (const id of ids) assert.ok(!names({}).includes(id), `${id} absent by default (tasks, councils, other agents)`);
  for (const id of ids) assert.ok(names({ capabilityTools: true }).includes(id), `${id} present when opted in`);
  // show_ui (docs/plans/2026-10-08-generative-ui.md 4.3) rides the same chat-surface opt-in.
  assert.ok(!names({}).includes('show_ui'), 'show_ui absent by default');
  assert.equal(names({ capabilityTools: true }).filter((n) => n === 'show_ui').length, 1, 'show_ui once when opted in');
});

test('the Claude bridge: the chat variant is a SEPARATE config file carrying the flag', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-mcp-'));
  const plain = writePiMcpConfig({ projectRoot: root });
  const chat = writePiMcpConfig({ projectRoot: root, capabilityTools: true });
  assert.notEqual(plain, chat, 'two variants never overwrite each other mid-run');
  const argsOf = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).mcpServers.pi.args;
  assert.ok(!argsOf(plain).includes('--capability-tools'));
  assert.ok(argsOf(chat).includes('--capability-tools'));
  assert.deepEqual(parsePiMcpServerArgs(['node', 'srv.js', 'E:/root', '--capability-tools']), { projectRoot: 'E:/root', capabilityTools: true, chatId: null, workspaceId: null, projectDir: null });
  assert.deepEqual(parsePiMcpServerArgs(['node', 'srv.js', 'E:/root']), { projectRoot: 'E:/root', capabilityTools: false, chatId: null, workspaceId: null, projectDir: null });
});

// --- WHO opts in -----------------------------------------------------------------
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';

function fakeClaude() {
  return {
    name: 'claude-code', capabilities: {},
    subscribe() { return () => {}; }, async getOrCreateSession() {}, async prompt() {},
    abort() {}, async setModel() {}, async dispose() {},
  };
}

test('ChatSessionManager: only a manager built with capabilityTools asks for the chat bridge', () => {
  for (const [opts, expected] of [[{ capabilityTools: true }, true], [{}, undefined]]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-csm-'));
    fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
    const calls = [];
    const mgr = new ChatSessionManager(root, {
      ...opts,
      claudeFactory: () => fakeClaude(),
      writeMcpConfig: (o) => { calls.push(o); return path.join(root, 'x.json'); },
    });
    mgr.ensureClaude();
    assert.equal(calls[0].capabilityTools, expected, JSON.stringify(opts));
  }
});

test('workspace chats (both harnesses) get the chat variant of the bridge', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-wam-'));
  const mgr = new WorkspaceAgentManager({
    wsManager: { get: () => null }, threadManager: {}, projectRoot: root,
    memorySearch: async () => [], computeChanges: () => ({ base: null, files: [] }),
  });
  const cfg = await mgr._ensurePiMcpConfig();
  assert.match(path.basename(cfg), /pi-mcp-config-chat\.json$/);
});

test('the MAIN chat manager is built opted in', async () => {
  const { MAIN_CHAT_MANAGER_OPTIONS } = await import('../scripts/dashboard/server/lib/agent-chat.js');
  assert.equal(MAIN_CHAT_MANAGER_OPTIONS.capabilityTools, true);
});

// The server builds ONE registry from CAPABILITY_MODULES at boot (index.js) and fails
// fast on a bad module; this pins that the real list registers, so a bad module is a
// red test, not a server that will not start.
test('every registered capability module passes registration', async () => {
  const { createCapabilityRegistry } = await import('../scripts/dashboard/server/lib/capabilities/index.js');
  const { createCardStore } = await import('../scripts/dashboard/server/lib/capabilities/card-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-all-'));
  const reg = createCapabilityRegistry({
    modules: CAPABILITY_MODULES, api: async () => ({}), cardStore: createCardStore({ dir: path.join(root, 'CAPABILITIES') }),
    projectRoot: root, dataRoot: root,
  });
  assert.deepEqual(reg.list().capabilities.map((c) => c.id).sort(),
    ['council', 'fleet', 'live_assist', 'prompt', 'ralph', 'recording', 'room', 'task', 'terminal', 'thread', 'workflow', 'workspace']);
});
