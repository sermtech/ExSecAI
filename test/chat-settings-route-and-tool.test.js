/**
 * The agnostic delivery: one HTTP endpoint, and a tool that is a thin client of it.
 *
 * `settings_set` first shipped holding the in-process ChatSessionManager, which made it
 * Pi-lane-only -- the Claude lane's tools come from the MCP server, a separate process.
 * HTTP is the layer every harness shares, so the endpoint holds the door and the tool
 * lives in `shared-agent-tools.js`, which is what BOTH the Pi sessions and the MCP
 * bridge (`pi-mcp-server.js:30-38`) hand out.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createChatRestRouter } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use('/api/chat', createChatRestRouter('E:/PROJECTS/exsecai', { mainChats: null, getChatSettingsManager: () => null }));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

const post = (base, body) => fetch(`${base}/api/chat/settings`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('the endpoint rejects the incident value with 400, naming the legal ones', async () => {
  await withServer(async (base) => {
    const res = await post(base, { key: 'chat_backend', value: 'claude' });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /claude-code/);
    assert.match(body.error, /\bpi\b/);
  });
});

test('the endpoint rejects an unknown key with 400', async () => {
  await withServer(async (base) => {
    const res = await post(base, { key: 'nope', value: 1 });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /nope/);
  });
});

test('the endpoint requires both key and value rather than defaulting them', async () => {
  await withServer(async (base) => {
    const res = await post(base, { key: 'chat_backend' });
    assert.equal(res.status, 400);
  });
});

// --- the tool, as an HTTP client -------------------------------------------------

function toolFor(fetchImpl) {
  const tools = createSharedAgentTools('E:/PROJECTS/exsecai', {
    dashboardFetch: fetchImpl,
    dashboardBaseUrl: 'http://127.0.0.1:9999',
  });
  const tool = tools.find((t) => t.name === 'settings_set');
  assert.ok(tool, `settings_set missing from shared tools: ${tools.map((t) => t.name).join(', ')}`);
  return tool;
}

test('settings_set is a SHARED tool, so the MCP bridge hands it to Claude too', () => {
  // pi-mcp-server.js builds its tool list from createSharedAgentTools, so membership
  // here is the whole agnostic claim. Being Pi-only was the defect this re-cut fixes.
  toolFor(async () => new Response('{}', { status: 200 }));
});

test('the tool POSTs to the endpoint rather than touching a manager or a file', async () => {
  const seen = [];
  const tool = toolFor(async (url, init) => {
    seen.push([url, JSON.parse(init.body)]);
    return new Response(JSON.stringify({ applied: { key: 'chat_backend', value: 'claude-code' } }), { status: 200 });
  });
  const out = JSON.stringify(await tool.execute('c1', { key: 'chat_backend', value: 'claude-code' }));
  assert.equal(seen.length, 1);
  assert.match(seen[0][0], /\/api\/chat\/settings$/);
  assert.deepEqual(seen[0][1], { key: 'chat_backend', value: 'claude-code' });
  assert.match(out, /applied/);
});

test('a 400 from the endpoint is relayed as a refusal, not as success', async () => {
  const tool = toolFor(async () => new Response(JSON.stringify({ error: 'chat_backend must be one of "pi" or "claude-code"' }), { status: 400 }));
  const out = JSON.stringify(await tool.execute('c1', { key: 'chat_backend', value: 'claude' }));
  assert.match(out, /claude-code/);
  assert.doesNotMatch(out, /\bdone\b|\bsuccess\b/i);
});

test('an unreachable dashboard fails LOUDLY and never falls back to a file write', async () => {
  // Fail-fast, per the repo rule. A silent file write here would recreate the exact
  // bug this whole line of work exists to stop: a change that looks applied and is not.
  const tool = toolFor(async () => { throw new Error('ECONNREFUSED'); });
  const out = JSON.stringify(await tool.execute('c1', { key: 'chat_backend', value: 'pi' }));
  assert.match(out, /ECONNREFUSED/);
  assert.match(out, /fail|could not reach/i);
  assert.doesNotMatch(out, /\bdone\b|\bsuccess\b|applied/i);
});

test('the shared set has no duplicate tool names', () => {
  // The first cut also registered settings_set as a chat-only customTool, and
  // bootstrapAgentSession spreads BOTH lists (agent-bootstrap.js:399) -- so leaving it
  // in place would have handed the Pi session two tools with the same name.
  const names = createSharedAgentTools('E:/PROJECTS/exsecai').map((t) => t.name);
  assert.equal(new Set(names).size, names.length, `duplicates in: ${names.join(', ')}`);
  assert.ok(names.includes('settings_set'));
});
