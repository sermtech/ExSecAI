/**
 * Anything a body calls can ask WHICH NODE is running, without a signature change.
 *
 * The preview journal needs this: a capability call (model, agent) does not know
 * its node, and the node view must show each node the prompt IT would send.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { execute } from '../src/run/execute.ts';
import { currentNodeKey } from '../src/run/node-context.ts';
import type { Graph } from '../src/graph/schema.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';
import type { Workflow } from '../src/graph/authoring.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-09T00:00:00.000Z', payload: null };
const asWorkflow = (graph: Graph): Workflow => ({ id: graph.id, label: graph.label, decls: [], graph });
const edge = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });

const GRAPH: Graph = {
  id: 'w',
  label: 'w',
  nodes: [
    { id: 't', kind: 'trigger', label: 't' },
    { id: 'a', kind: 'step', label: 'a' },
    { id: 'b', kind: 'step', label: 'b' },
    {
      id: 'phase',
      kind: 'subgraph',
      label: 'phase',
      graph: {
        id: 'phase',
        label: 'phase',
        nodes: [
          { id: 'entry', kind: 'trigger', label: 'entry' },
          { id: 'x', kind: 'step', label: 'x' },
        ],
        edges: [edge('entry', 'x')],
      },
    },
  ],
  edges: [edge('t', 'a'), edge('t', 'b'), edge('t', 'phase')],
};

test('a body sees its own node key, nested nodes see the path, and parallel siblings do not cross', async () => {
  const seen: Record<string, (string | null)[]> = {};
  const probe = (id: string) => async () => {
    const before = currentNodeKey();
    await new Promise((r) => setTimeout(r, 5));
    (seen[id] ??= []).push(before, currentNodeKey());
    return id;
  };
  await execute(asWorkflow(GRAPH), { a: probe('a'), b: probe('b'), x: probe('x') }, EVENT, 'run-1');

  assert.deepEqual(seen['a'], ['a', 'a']);
  assert.deepEqual(seen['b'], ['b', 'b']);
  assert.deepEqual(seen['x'], ['phase/x', 'phase/x'], 'the key is the one the run record uses');
});

test('outside a running body there is no current node', async () => {
  assert.equal(currentNodeKey(), null);
  await execute(asWorkflow(GRAPH), { a: async () => 1, b: async () => 2, x: async () => 3 }, EVENT, 'run-1');
  assert.equal(currentNodeKey(), null, 'nothing leaks out of the run');
});
