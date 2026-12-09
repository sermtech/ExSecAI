/**
 * The control plane reaching the executor: skip, pause/resume, stop.
 *
 * `controller.test.ts` proves the controller in isolation. This proves the
 * executor HONOURS it -- including inside a subgraph, which is where the host's
 * per-branch pause and skip actually live.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { execute, type Bodies } from '../src/run/execute.ts';
import { createController, RunControlError } from '../src/run/controller.ts';
import type { Graph } from '../src/graph/schema.ts';
import type { Ctx, TriggerEvent } from '../src/graph/contracts.ts';
import type { Workflow } from '../src/graph/authoring.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-08T00:00:00.000Z', payload: 'P' };

function asWorkflow(graph: Graph): Workflow {
  return { id: graph.id, label: graph.label, decls: [], graph };
}

/** t -> a -> b */
const CHAIN: Graph = {
  id: 'w',
  label: 'w',
  nodes: [
    { id: 't', kind: 'trigger', label: 't' },
    { id: 'a', kind: 'step', label: 'a' },
    { id: 'b', kind: 'step', label: 'b' },
  ],
  edges: [
    { from: 't', to: 'a', kind: 'main', port: 0, inputPort: 0 },
    { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
  ],
};

/** t -> phase(entry -> x) -> tail */
const NESTED: Graph = {
  id: 'w',
  label: 'w',
  nodes: [
    { id: 't', kind: 'trigger', label: 't' },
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
        edges: [{ from: 'entry', to: 'x', kind: 'main', port: 0, inputPort: 0 }],
      },
    },
  ],
  edges: [{ from: 't', to: 'phase', kind: 'main', port: 0, inputPort: 0 }],
};

test('a skipped node does not run, and its downstream does not either', async () => {
  const ran: string[] = [];
  const controller = createController();
  controller.skip('a');

  const bodies: Bodies = {
    a: async () => {
      ran.push('a');
      return 'A';
    },
    b: async () => {
      ran.push('b');
      return 'B';
    },
  };

  const result = await execute(asWorkflow(CHAIN), bodies, EVENT, 'r1', { controller });

  assert.deepEqual(ran, [], 'neither body ran');
  // 'a' was a DECISION; 'b' merely never got a turn. Different words, because
  // a retry may give 'b' one and must never quietly undo the decision on 'a'.
  assert.equal(result.outcomes['a'], 'skipped');
  assert.equal(result.outcomes['b'], 'blocked', 'b was never reached, not skipped by anyone');
  // A skip is an operator decision, not a fault: it must not be reported as one.
  assert.deepEqual(result.routedFailures, {});
});

test('a paused node holds the run until it is resumed', async () => {
  const ran: string[] = [];
  const controller = createController();
  controller.pause('a');

  const running = execute(
    asWorkflow(CHAIN),
    {
      a: async () => {
        ran.push('a');
        return 'A';
      },
      b: async () => {
        ran.push('b');
        return 'B';
      },
    },
    EVENT,
    'r1',
    { controller },
  );

  // Give the scheduler every chance to run 'a' while it is paused.
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, [], 'the paused node has not run');

  controller.resume('a');
  const result = await running;
  assert.deepEqual(ran, ['a', 'b']);
  assert.equal(result.outcomes['b'], 'ok');
});

test('stopping the run rejects it, and the reason survives', async () => {
  const controller = createController();

  const running = execute(
    asWorkflow(CHAIN),
    {
      a: async () => {
        controller.abort('operator stopped it');
        // A body that ignores the signal still gets stopped at the next node.
        return 'A';
      },
      b: async () => 'B',
    },
    EVENT,
    'r1',
    { controller },
  );

  await assert.rejects(running, (cause: unknown) => {
    assert.ok(cause instanceof RunControlError, `expected RunControlError, got ${String(cause)}`);
    assert.equal(cause.reason, 'aborted');
    assert.match(cause.message, /operator stopped it/);
    return true;
  });
});

test('the control plane reaches inside a subgraph, by PATH not by bare id', async () => {
  const ran: string[] = [];
  const controller = createController();
  // `phase/x`, not `x`. The key format is `run-record.ts#nodeKey`, shared with
  // the durable record so the two cannot address different nodes.
  controller.skip('phase/x');

  const result = await execute(
    asWorkflow(NESTED),
    {
      x: async () => {
        ran.push('x');
        return 'X';
      },
    },
    EVENT,
    'r1',
    { controller },
  );

  assert.deepEqual(ran, [], 'the nested body did not run');
  assert.equal(result.subruns['phase']!.outcomes['x'], 'skipped');
});

test('two nodes sharing an id in different scopes are addressed independently', async () => {
  // The real corpus cannot show this: zero duplicate ids across all 449 nodes of
  // the 24 graphs here. It is still the bug a bare-id control plane would have --
  // `controller.skip('gate-1')` would have skipped a node of that id in EVERY
  // phase at once, and nothing in the corpus would ever have said so.
  const twins: Graph = {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      ...(['p1', 'p2'] as const).map((p) => ({
        id: p,
        kind: 'subgraph' as const,
        label: p,
        graph: {
          id: p,
          label: p,
          nodes: [
            { id: 'entry', kind: 'trigger' as const, label: 'entry' },
            { id: 'work', kind: 'step' as const, label: 'work' },
          ],
          edges: [{ from: 'entry', to: 'work', kind: 'main' as const, port: 0, inputPort: 0 }],
        },
      })),
    ],
    edges: [
      { from: 't', to: 'p1', kind: 'main', port: 0, inputPort: 0 },
      { from: 't', to: 'p2', kind: 'main', port: 0, inputPort: 0 },
    ],
  };

  const ran: string[] = [];
  const controller = createController();
  controller.skip('p1/work');

  const result = await execute(
    asWorkflow(twins),
    { work: async () => (ran.push('work'), 'W') },
    EVENT,
    'r1',
    { controller },
  );

  assert.equal(result.subruns['p1']!.outcomes['work'], 'skipped');
  assert.equal(result.subruns['p2']!.outcomes['work'], 'ok', 'the twin in p2 is untouched');
  assert.deepEqual(ran, ['work'], 'the body ran once, for p2 only');
});

test('ctx.signal is always a real AbortSignal, and aborts with the run', async () => {
  // Without a controller it exists and never fires, so no body needs a
  // presence check.
  let seen: AbortSignal | undefined;
  await execute(
    asWorkflow(CHAIN),
    {
      a: async (ctx) => {
        seen = (ctx as unknown as Ctx).signal;
        return 'A';
      },
      b: async () => 'B',
    },
    EVENT,
    'r1',
  );
  assert.ok(seen instanceof AbortSignal);
  assert.equal(seen.aborted, false);

  // With one, a body watching the signal observes the stop.
  const controller = createController();
  let observed = false;
  const running = execute(
    asWorkflow(CHAIN),
    {
      a: async (ctx) => {
        const signal = (ctx as unknown as Ctx).signal;
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            observed = true;
            resolve();
          });
          controller.abort('stop');
        });
        return 'A';
      },
      b: async () => 'B',
    },
    EVENT,
    'r1',
    { controller },
  );

  await assert.rejects(running, /stop/);
  assert.equal(observed, true, 'the body saw the abort through ctx.signal');
});
