/**
 * Temporal KG Phase 1, Increment 9: memory_graph_query tool forwards `as_of`.
 *
 * Fast unit test with a stub memoryIndex (no embed worker): asserts the tool
 * threads params.as_of into graphSearch as `asOf`, and that omitting it forwards
 * asOf: undefined (byte-identical to the pre-temporal behavior).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import os from 'os';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

test('memory_graph_query forwards as_of as asOf (undefined when omitted)', async () => {
  const calls = [];
  const stubIdx = {
    graphSearch: async (query, opts) => {
      calls.push({ query, opts });
      return { entities: [], relationships: [] };
    },
  };
  const tools = createSharedAgentTools(os.tmpdir(), { memoryIndex: stubIdx });
  const tool = tools.find((t) => t.name === 'memory_graph_query');
  assert.ok(tool, 'memory_graph_query tool exists');

  await tool.execute('call-1', { query: 'who is X', as_of: '2020-06-01T00:00:00.000Z' });
  assert.equal(calls[0].opts.asOf, '2020-06-01T00:00:00.000Z', 'as_of forwarded as asOf');

  await tool.execute('call-2', { query: 'who is X' });
  assert.equal(calls[1].opts.asOf, undefined, 'omitted as_of => asOf undefined (byte-identical)');
});
