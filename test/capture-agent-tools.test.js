/**
 * The organizer agent gets NO tools -- and that takes TWO flags, not one.
 *
 * A regression test for something no unit test, type check or review caught, and
 * that only appeared when the thing was run against a real model:
 * `bootstrapAgentSession({ tools: [] })` replaces the BUILT-IN (coding) set and
 * spreads the SHARED agent tools in regardless. Handed a two-line fixture
 * transcript, the captures organizer called `commitment_add` and wrote a
 * commitment into the user's ledger out of a meeting it was asked to summarize.
 *
 * THAT TOOL NO LONGER EXISTS -- the commitment ledger was removed wholesale
 * later, so the fixture below uses the writers that remain. The rule is
 * unchanged and so is the risk: memory_write and create_task are spread in by
 * exactly the same line, so the same session can still write into the user's
 * files out of something it was only asked to read.
 *
 * The stake is the feature's whole posture: promoting a note to a task or a
 * memory is a CLICK, never automatic. An organizer that can act on what it
 * reads breaks that silently, in a file the user will not think to check.
 *
 * `selectSharedTools` is the one place the rule lives, and it is pure, so this
 * needs neither a model nor a vector store.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { selectSharedTools } from '../scripts/dashboard/server/lib/agent-bootstrap.js';

const TOOLS = [
  { name: 'memory_write' },
  { name: 'create_task' },
  { name: 'memory_graph_query' },
  { name: 'insight_feedback' },
];

const ALL_GATES_OPEN = {
  includeSharedTools: true, toolsEnabledForContext: true, seToolsForContext: true,
};

test('by default every caller keeps the shared tools it had', () => {
  assert.deepEqual(
    selectSharedTools(TOOLS, ALL_GATES_OPEN).map(t => t.name),
    TOOLS.map(t => t.name));
});

test('includeSharedTools:false leaves the agent unable to ACT at all', () => {
  const got = selectSharedTools(TOOLS, { ...ALL_GATES_OPEN, includeSharedTools: false });
  assert.deepEqual(got, []);
});

test('it removes the writer that reached the ledger, not just the graph tools', () => {
  // The 2026-07-30 incident was a ledger writer specifically. The knowledge-graph
  // and self-evolution gates that already existed do not touch the plain
  // writers -- which is why "tools are gated" was never the same as "this agent
  // cannot write".
  const gatedOnly = selectSharedTools(TOOLS, {
    includeSharedTools: true, toolsEnabledForContext: false, seToolsForContext: false,
  }).map(t => t.name);
  assert.ok(gatedOnly.includes('memory_write'));

  const none = selectSharedTools(TOOLS, {
    includeSharedTools: false, toolsEnabledForContext: false, seToolsForContext: false,
  });
  assert.deepEqual(none, []);
});

test('the existing per-context gates still apply when shared tools are on', () => {
  assert.deepEqual(
    selectSharedTools(TOOLS, { ...ALL_GATES_OPEN, toolsEnabledForContext: false })
      .map(t => t.name),
    ['memory_write', 'create_task', 'insight_feedback']);
  assert.deepEqual(
    selectSharedTools(TOOLS, { ...ALL_GATES_OPEN, seToolsForContext: false })
      .map(t => t.name),
    ['memory_write', 'create_task', 'memory_graph_query']);
});
