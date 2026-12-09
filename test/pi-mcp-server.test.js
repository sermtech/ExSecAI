/**
 * Tests for pi-mcp-server (the stdio MCP server bridging Pi tools to Claude).
 * Hermetic: a fake toolsFactory is injected (no LanceDB, no real Pi tools), and
 * the server is driven through the MCP SDK's in-memory transport + a real Client.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { buildPiMcpServer } from '../scripts/dashboard/server/lib/backends/pi-mcp-server.js';

function fakeTools() {
  return [
    {
      name: 'echo',
      description: 'echo the args',
      parameters: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] },
      execute: async (_id, params) => ({ content: [{ type: 'text', text: 'ok:' + JSON.stringify(params) }] }),
    },
    {
      name: 'boom',
      description: 'always throws',
      parameters: { type: 'object', properties: {} },
      execute: async () => { throw new Error('kaboom'); },
    },
  ];
}

async function connect() {
  const server = await buildPiMcpServer('C:/x', { toolsFactory: () => fakeTools() });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return { client };
}

test('tools/list returns tool names + inputSchema from the Pi tool parameters', async () => {
  const { client } = await connect();
  const res = await client.listTools();
  assert.deepEqual(res.tools.map((t) => t.name).sort(), ['boom', 'echo']);
  const echo = res.tools.find((t) => t.name === 'echo');
  assert.equal(echo.inputSchema.type, 'object');
  assert.ok(echo.inputSchema.properties.msg, 'inputSchema mirrors tool.parameters');
});

test('tools/call invokes execute and returns its content', async () => {
  const { client } = await connect();
  const res = await client.callTool({ name: 'echo', arguments: { msg: 'hi' } });
  assert.equal(res.content[0].text, 'ok:{"msg":"hi"}');
  assert.ok(!res.isError);
});

test('a throwing tool yields isError with the message', async () => {
  const { client } = await connect();
  const res = await client.callTool({ name: 'boom', arguments: {} });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /kaboom/);
});

test('an unknown tool name rejects (MethodNotFound)', async () => {
  const { client } = await connect();
  await assert.rejects(() => client.callTool({ name: 'nope', arguments: {} }));
});
