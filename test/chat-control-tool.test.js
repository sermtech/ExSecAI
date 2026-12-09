/**
 * chat_control: the General chat's "new chat / rewind / fork" tool. A thin HTTP client of
 * POST /api/chat/control, present only when the caller passes options.chatId.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';
import { AGENT_HARNESSES } from '../scripts/core/agent-harness.js';
import { writePiMcpConfig } from '../scripts/dashboard/server/lib/backends/pi-mcp-config.js';
import { buildPiMcpServer, parsePiMcpServerArgs } from '../scripts/dashboard/server/lib/backends/pi-mcp-server.js';

const ROOT = 'E:/PROJECTS/exsecai';
const CHAT = 'chat-1700000000000-abc123';

function tools(extra = {}) {
  return createSharedAgentTools(ROOT, { dashboardBaseUrl: 'http://127.0.0.1:9999', ...extra });
}
function control(fetchImpl) {
  const t = tools({ chatId: CHAT, dashboardFetch: fetchImpl }).find((x) => x.name === 'chat_control');
  assert.ok(t, 'chat_control missing');
  return t;
}
const text = (r) => r.content[0].text;

test('chat_control is absent without chatId and for an empty chatId', () => {
  assert.equal(tools().find((t) => t.name === 'chat_control'), undefined);
  assert.equal(tools({ chatId: '' }).find((t) => t.name === 'chat_control'), undefined);
  assert.equal(tools({ chatId: null }).find((t) => t.name === 'chat_control'), undefined);
});

test('chat_control is present with a chatId and declares the action enum', () => {
  const t = control(async () => new Response('{}'));
  assert.deepEqual(t.parameters.properties.action.enum, ['new_chat', 'rewind', 'fork', 'set_model']);
  // The harness enum IS the one list (core/agent-harness.js), so a new harness needs no edit here.
  assert.deepEqual(t.parameters.properties.harness.enum, AGENT_HARNESSES);
  assert.equal(t.parameters.properties.model.type, 'string');
  assert.deepEqual(t.parameters.required, ['action']);
  assert.equal(t.parameters.properties.count.type, 'integer');
  assert.equal(t.parameters.properties.count.minimum, 1);
  assert.equal(t.parameters.properties.carry_summary.type, 'string');
});

test('POSTs url and body exactly, carrySummary camelCase, undefined omitted', async () => {
  const seen = [];
  const t = control(async (url, init) => { seen.push({ url, init }); return new Response('{}', { status: 200 }); });
  await t.execute('id', { action: 'new_chat', carry_summary: 'the gist' });
  await t.execute('id', { action: 'rewind', count: 2 });
  await t.execute('id', { action: 'fork' });
  assert.equal(seen[0].url, 'http://127.0.0.1:9999/api/chat/control');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0].init.body), { chatId: CHAT, action: 'new_chat', carrySummary: 'the gist' });
  assert.deepEqual(JSON.parse(seen[1].init.body), { chatId: CHAT, action: 'rewind', count: 2 });
  assert.deepEqual(JSON.parse(seen[2].init.body), { chatId: CHAT, action: 'fork' });
});

test('harness and model are posted when given and omitted when not; set_model posts its model', async () => {
  const seen = [];
  const t = control(async (_url, init) => { seen.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); });
  await t.execute('id', { action: 'new_chat', harness: 'claude-code', model: 'opus' });
  await t.execute('id', { action: 'fork', harness: 'pi', carry_summary: 'gist' });
  await t.execute('id', { action: 'set_model', model: 'zen/big-pickle' });
  await t.execute('id', { action: 'new_chat' });
  assert.deepEqual(seen, [
    { chatId: CHAT, action: 'new_chat', harness: 'claude-code', model: 'opus' },
    { chatId: CHAT, action: 'fork', harness: 'pi', carrySummary: 'gist' },
    { chatId: CHAT, action: 'set_model', model: 'zen/big-pickle' },
    { chatId: CHAT, action: 'new_chat' },
  ]);
});

test('the description says to stay on this chat\'s harness and model unless the user names one', () => {
  const d = control(async () => new Response('{}')).description;
  assert.match(d, /omit both to stay on this chat's harness and model; set them only when the user names one/);
  assert.match(d, /set_model/);
});

test('a missing action is still posted (the server answers 400)', async () => {
  let posted = 0;
  const t = control(async () => { posted++; return new Response('{"error":"bad action"}', { status: 400 }); });
  const r = await t.execute('id', {});
  assert.equal(posted, 1);
  assert.equal(text(r), 'rejected (400): bad action. Nothing will happen.');
});

test('result texts: unreachable, rejected, queued', async () => {
  const down = control(async () => { throw new Error('ECONNREFUSED'); });
  assert.equal(text(await down.execute('id', { action: 'fork' })),
    'failed: could not reach the dashboard at http://127.0.0.1:9999/api/chat/control -- ECONNREFUSED. Nothing will happen.');

  const rej = control(async () => new Response('not json', { status: 500 }));
  assert.equal(text(await rej.execute('id', { action: 'fork' })), 'rejected (500): unknown error. Nothing will happen.');

  const ok = control(async () => new Response('{"description":"rewind 1 message"}', { status: 200 }));
  assert.equal(text(await ok.execute('id', { action: 'rewind' })),
    'queued: rewind 1 message. It happens when this reply ends -- tell the user in one short line.');

  const ok2 = control(async () => new Response('{}', { status: 200 }));
  assert.match(text(await ok2.execute('id', { action: 'fork' })), /^queued: fork\. It happens/);
});

// --- Claude lane: MCP config + server ---------------------------------------------

test('writePiMcpConfig with chatId names a per-chat file and carries --chat-id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-chat-'));
  const p = writePiMcpConfig({ projectRoot: dir, chatId: CHAT });
  assert.equal(path.basename(p), `pi-mcp-config-chat-${CHAT}.json`);
  const args = JSON.parse(fs.readFileSync(p, 'utf8')).mcpServers.pi.args;
  assert.deepEqual(args.slice(-2), ['--chat-id', CHAT]);
});

test('writePiMcpConfig with chatId and capabilityTools keeps both flags', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-chat-'));
  const args = JSON.parse(fs.readFileSync(writePiMcpConfig({ projectRoot: dir, chatId: CHAT, capabilityTools: true }), 'utf8')).mcpServers.pi.args;
  assert.ok(args.includes('--capability-tools'));
  assert.deepEqual(args.slice(-2), ['--chat-id', CHAT]);
});

test('writePiMcpConfig without chatId is unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-chat-'));
  const p = writePiMcpConfig({ projectRoot: dir });
  assert.equal(path.basename(p), 'pi-mcp-config.json');
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).mcpServers.pi.args.length, 2);
  const p2 = writePiMcpConfig({ projectRoot: dir, capabilityTools: true });
  assert.equal(path.basename(p2), 'pi-mcp-config-chat.json');
  assert.equal(JSON.parse(fs.readFileSync(p2, 'utf8')).mcpServers.pi.args.length, 3);
});

test('writePiMcpConfig rejects a chatId that is not a chat id (it becomes a filename)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-chat-'));
  for (const bad of ['../evil', 'chat-1-ABC', 'chat-x-1', 'a/b', '']) {
    assert.throws(() => writePiMcpConfig({ projectRoot: dir, chatId: bad }), /chatId/, bad);
  }
});

test('parsePiMcpServerArgs reads --chat-id and never mistakes its value for the root', () => {
  const a = parsePiMcpServerArgs(['node', 'srv', 'C:/root', '--capability-tools', '--chat-id', CHAT]);
  assert.equal(a.projectRoot, 'C:/root');
  assert.equal(a.chatId, CHAT);
  assert.equal(parsePiMcpServerArgs(['node', 'srv', 'C:/root']).chatId, null);
});

test('buildPiMcpServer passes chatId to the tools factory', async () => {
  let got;
  await buildPiMcpServer('C:/x', { chatId: CHAT, toolsFactory: (_r, o) => { got = o; return []; } });
  assert.equal(got.chatId, CHAT);
  await buildPiMcpServer('C:/x', { toolsFactory: (_r, o) => { got = o; return []; } });
  assert.equal(got.chatId, null);
});

// --- Workspace (project) chats, 2026-10-20 ---------------------------------------------

const WS = 'fw-3g701ugu';
const WSCHAT = 'ac-mvgp51py-nmdt3x';

test('a workspace chat\'s chat_control posts its workspaceId with the chat id', async () => {
  const seen = [];
  const t = tools({ chatId: WSCHAT, workspaceId: WS, dashboardFetch: async (url, init) => { seen.push(JSON.parse(init.body)); return new Response('{}'); } })
    .find((x) => x.name === 'chat_control');
  assert.ok(t, 'chat_control missing for a workspace chat');
  await t.execute('id', { action: 'rewind' });
  assert.deepEqual(seen[0], { chatId: WSCHAT, workspaceId: WS, action: 'rewind' });
});

test('writePiMcpConfig for a workspace chat names its own file and carries both ids', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-wschat-'));
  const p = writePiMcpConfig({ projectRoot: dir, capabilityTools: true, workspaceId: WS, chatId: WSCHAT });
  assert.equal(path.basename(p), `pi-mcp-config-ws-${WS}-${WSCHAT}.json`);
  const args = JSON.parse(fs.readFileSync(p, 'utf8')).mcpServers.pi.args;
  assert.ok(args.includes('--capability-tools'));
  assert.deepEqual(args.slice(-4), ['--chat-id', WSCHAT, '--workspace-id', WS]);
});

test('writePiMcpConfig refuses a workspace chat id or workspace id that is not one (they become a filename)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pimcp-wschat-'));
  for (const bad of ['../evil', CHAT, 'ac-A', '']) {
    assert.throws(() => writePiMcpConfig({ projectRoot: dir, workspaceId: WS, chatId: bad }), /chatId/, bad);
  }
  for (const bad of ['../evil', 'a/b', 'FW-X', '']) {
    assert.throws(() => writePiMcpConfig({ projectRoot: dir, workspaceId: bad, chatId: WSCHAT }), /workspaceId/, bad);
  }
});

test('parsePiMcpServerArgs reads --workspace-id and never mistakes its value for the root', () => {
  const a = parsePiMcpServerArgs(['node', 'srv', '--chat-id', WSCHAT, '--workspace-id', WS, 'C:/root']);
  assert.equal(a.projectRoot, 'C:/root');
  assert.equal(a.chatId, WSCHAT);
  assert.equal(a.workspaceId, WS);
  assert.equal(parsePiMcpServerArgs(['node', 'srv', 'C:/root']).workspaceId, null);
});

test('buildPiMcpServer passes workspaceId to the tools factory', async () => {
  let got;
  await buildPiMcpServer('C:/x', { chatId: WSCHAT, workspaceId: WS, toolsFactory: (_r, o) => { got = o; return []; } });
  assert.equal(got.workspaceId, WS);
});
