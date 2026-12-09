/**
 * `subgraph` execution: nesting, scoped concurrency, and the retry budget.
 *
 * The last test is the one that matters -- it takes a REAL compiled
 * `workflow.json` from `.references/workflows-export/` and runs it end to end
 * against fake bodies, so the claim "a phase is a subgraph" is executed rather
 * than asserted.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { execute, subgraphPolicy, type Bodies, type RunResult } from '../src/run/execute.ts';
import { createController, RunControlError } from '../src/run/controller.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';
import type { Workflow } from '../src/graph/authoring.ts';
import { compileWorkflow, type HostWorkflow } from '../src/host/compile-workflow.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-08T00:00:00.000Z', payload: 'PAYLOAD' };

/** A graph is enough to run; `decls` only carries hand-authored bodies. */
function asWorkflow(graph: Graph): Workflow {
  return { id: graph.id, label: graph.label, decls: [], graph };
}

function run(graph: Graph, bodies: Bodies, concurrency?: number): Promise<RunResult> {
  return execute(
    asWorkflow(graph),
    bodies,
    EVENT,
    'run-1',
    concurrency === undefined ? {} : { concurrency },
  );
}

/** trigger -> sub(nested) -> tail */
function nesting(nested: Graph, config?: Record<string, unknown>): Graph {
  const sub: GraphNode = { id: 'sub', kind: 'subgraph', label: 'sub', graph: nested };
  return {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      config ? { ...sub, config } : sub,
      { id: 'tail', kind: 'step', label: 'tail' },
    ],
    edges: [
      { from: 't', to: 'sub', kind: 'main', port: 0, inputPort: 0 },
      { from: 'sub', to: 'tail', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
}

/** entry -> a, entry -> b, (a,b) -> end */
function fanOutNested(withEnd = true): Graph {
  const nodes: GraphNode[] = [
    { id: 'entry', kind: 'trigger', label: 'entry' },
    { id: 'a', kind: 'step', label: 'a' },
    { id: 'b', kind: 'step', label: 'b' },
  ];
  const edges = [
    { from: 'entry', to: 'a', kind: 'main' as const, port: 0, inputPort: 0 },
    { from: 'entry', to: 'b', kind: 'main' as const, port: 0, inputPort: 0 },
  ];
  if (withEnd) {
    nodes.push({ id: 'end', kind: 'step', label: 'end' });
    edges.push(
      { from: 'a', to: 'end', kind: 'main' as const, port: 0, inputPort: 0 },
      { from: 'b', to: 'end', kind: 'main' as const, port: 0, inputPort: 1 },
    );
  }
  return { id: 'nested', label: 'nested', nodes, edges };
}

test('a subgraph runs its nested graph in its own scope', async () => {
  const result = await run(nesting(fanOutNested()), {
    a: async () => 'A',
    b: async () => 'B',
    end: async (ctx) => `end(${JSON.stringify(ctx.inputs)})`,
    tail: async (ctx) => ctx.inputs['sub'],
  });

  assert.equal(result.outcomes['sub'], 'ok');
  // Nested nodes stay inside the subrun; they never leak into the outer scope.
  assert.equal(result.outcomes['a'], undefined);
  assert.deepEqual(Object.keys(result.subruns), ['sub']);

  const inner = result.subruns['sub']!;
  assert.deepEqual(inner.executed, ['entry', 'a', 'b', 'end']);
  assert.equal(inner.outputs['a'], 'A');
  assert.equal(result.attempts['sub'], 1);
});

test("the nested entry trigger emits what reached the subgraph, not the run's event", async () => {
  const graph = nesting(fanOutNested(false));
  const result = await run(graph, {
    t: async () => 'FROM-UPSTREAM',
    a: async (ctx) => ctx.inputs['entry'],
    b: async (ctx) => ctx.inputs['entry'],
  });

  const inner = result.subruns['sub']!;
  assert.equal(inner.outputs['entry'], 'FROM-UPSTREAM');
  assert.equal(inner.outputs['a'], 'FROM-UPSTREAM');
  assert.notEqual(inner.outputs['entry'], EVENT.payload);
});

test('a subgraph emits its terminal outputs: one value, or an array of them', async () => {
  const one = await run(nesting(fanOutNested(true)), {
    a: async () => 'A',
    b: async () => 'B',
    end: async () => 'THE-END',
  });
  assert.equal(one.outputs['sub'], 'THE-END');

  const many = await run(nesting(fanOutNested(false)), {
    a: async () => 'A',
    b: async () => 'B',
  });
  assert.deepEqual(many.outputs['sub'], ['A', 'B']);
});

test('concurrency is scoped to the subgraph that declares it', async () => {
  const order: string[] = [];
  const slow = (id: string) => async () => {
    order.push(`${id}:start`);
    await new Promise((r) => setImmediate(r));
    order.push(`${id}:end`);
    return id;
  };

  // Cap of 1 inside the subgraph: a and b must not overlap.
  const capped = await run(nesting(fanOutNested(false), { concurrency: 1 }), {
    a: slow('a'),
    b: slow('b'),
  });
  assert.equal(capped.outcomes['sub'], 'ok');
  assert.deepEqual(order, ['a:start', 'a:end', 'b:start', 'b:end']);

  // Uncapped: both start before either finishes.
  order.length = 0;
  await run(nesting(fanOutNested(false)), { a: slow('a'), b: slow('b') });
  assert.deepEqual(order, ['a:start', 'b:start', 'a:end', 'b:end']);
});

test('a failing subgraph is retried up to its budget, then succeeds', async () => {
  let calls = 0;
  const result = await run(nesting(fanOutNested(false), { retry: { max: 2 } }), {
    a: async () => {
      calls += 1;
      if (calls < 3) throw new Error(`attempt ${calls} fails`);
      return 'A';
    },
    b: async () => 'B',
  });

  assert.equal(result.attempts['sub'], 3, 'first attempt plus two retries');
  assert.equal(calls, 3);
  assert.equal(result.outcomes['sub'], 'ok');
});

test('a subgraph that exhausts its budget fails, naming the attempt count', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      run(nesting(fanOutNested(false), { retry: { max: 1 } }), {
        a: async () => {
          calls += 1;
          throw new Error('always fails');
        },
        b: async () => 'B',
      }),
    /subgraph "sub" failed after 2 attempt\(s\).*always fails/s,
  );
  assert.equal(calls, 2, 'first attempt plus one retry, and no more');
});

test('with no retry budget a subgraph runs exactly once', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      run(nesting(fanOutNested(false)), {
        a: async () => {
          calls += 1;
          throw new Error('boom');
        },
        b: async () => 'B',
      }),
    /failed after 1 attempt/,
  );
  assert.equal(calls, 1);
});

/** entry -> branch -> gate. The gate ends the subgraph; the branch does not. */
function gatedNested(): Graph {
  return {
    id: 'nested',
    label: 'nested',
    nodes: [
      { id: 'entry', kind: 'trigger', label: 'entry' },
      { id: 'branch', kind: 'step', label: 'branch' },
      { id: 'gate', kind: 'step', label: 'gate' },
    ],
    edges: [
      { from: 'entry', to: 'branch', kind: 'main', port: 0, inputPort: 0 },
      { from: 'branch', to: 'gate', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
}

test('a rejection by the gate spends a retry; a failure of the work does not', async () => {
  // The host's own split, at `workflow-orchestrator.js#executePhase:394-401`: a permanently
  // failed branch breaks the phase with `stoppedBy = 'branch_failed'` BEFORE the
  // gate runs, so broken work never spends a gate retry. Re-running the work
  // because the work failed would loop on the same fault.

  // The GATE rejects: the budget is spent, and the work is redone each time.
  let gateCalls = 0;
  let branchCalls = 0;
  const rejected = await run(nesting(gatedNested(), { retry: { max: 2 } }), {
    branch: async () => {
      branchCalls += 1;
      return 'work';
    },
    gate: async () => {
      gateCalls += 1;
      if (gateCalls < 3) throw new Error('not good enough');
      return 'pass';
    },
  });
  assert.equal(rejected.attempts['sub'], 3);
  assert.equal(gateCalls, 3);
  assert.equal(branchCalls, 3, 'the work is redone on every attempt, as the host does');

  // The BRANCH fails: one attempt only, and the message says why.
  let calls = 0;
  await assert.rejects(
    () =>
      run(nesting(gatedNested(), { retry: { max: 2 } }), {
        branch: async () => {
          calls += 1;
          throw new Error('the work broke');
        },
        gate: async () => 'pass',
      }),
    /does not end the subgraph.*no retry is spent/s,
  );
  assert.equal(calls, 1, 'the retry budget was NOT spent on broken work');
});

test('stopping the run does not spend the retry budget', async () => {
  const controller = createController();
  let calls = 0;

  await assert.rejects(
    () =>
      execute(
        asWorkflow(nesting(fanOutNested(false), { retry: { max: 3 } })),
        {
          a: async () => {
            calls += 1;
            controller.abort('operator stopped it');
            throw new Error('should not matter');
          },
          b: async () => 'B',
        },
        EVENT,
        'run-1',
        { controller },
      ),
    (cause: unknown) => {
      assert.ok(cause instanceof RunControlError, `expected RunControlError, got ${String(cause)}`);
      assert.match(cause.message, /operator stopped it/);
      return true;
    },
  );
  assert.equal(calls, 1, 'an abort is not a reason to try again');
});

test('a malformed policy is refused rather than defaulted past', () => {
  // The host's scar: `max_parallel_threads` persisted unchecked, and because the
  // cap is compared with `<`, a non-number queued every thread forever.
  const node = (config: Record<string, unknown>): GraphNode => ({
    id: 'p',
    kind: 'subgraph',
    label: 'p',
    graph: { id: 'p', label: 'p', nodes: [], edges: [] },
    config,
  });

  assert.throws(() => subgraphPolicy(node({ concurrency: 0 })), /expected a positive integer/);
  assert.throws(() => subgraphPolicy(node({ concurrency: '3' })), /expected a positive integer/);
  assert.throws(() => subgraphPolicy(node({ concurrency: 1.5 })), /expected a positive integer/);
  assert.throws(() => subgraphPolicy(node({ retry: { max: -1 } })), /non-negative integer/);
  assert.throws(() => subgraphPolicy(node({ retry: { max: '2' } })), /non-negative integer/);
  assert.throws(() => subgraphPolicy(node({ retry: {} })), /non-negative integer/);

  assert.deepEqual(subgraphPolicy(node({})), {});
  assert.deepEqual(subgraphPolicy(node({ retry: { max: 0 }, concurrency: 2 })), {
    retry: { max: 0 },
    concurrency: 2,
  });
});

test('a subgraph carrying BOTH a nested graph and a body is refused', async () => {
  await assert.rejects(
    () => run(nesting(fanOutNested(false)), { sub: async () => 'ambiguous', a: async () => 'A', b: async () => 'B' }),
    /both a nested graph and a body/,
  );
});

test("the lecture workflow RUNS: 12 branches, 4 gates, in dependency order", async () => {
  const source = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', '.references', 'workflows-export', 'lecture.json'), 'utf8'),
  ) as HostWorkflow;
  const graph = compileWorkflow(source);

  const started: string[] = [];
  const bodies: Bodies = {};
  for (const phase of source.phases) {
    for (const branch of phase.branches) {
      bodies[branch.id] = async () => {
        started.push(branch.id);
        return `${branch.id}-output`;
      };
    }
    if (phase.gate) {
      const gateId = phase.gate.id;
      bodies[gateId] = async (ctx) => {
        started.push(gateId);
        return { verdict: 'pass', saw: Object.keys(ctx.inputs).length };
      };
    }
  }

  const result = await execute(asWorkflow(graph), bodies, EVENT, 'run-lecture', {});

  // Every phase ran, and each contributed one subrun.
  assert.deepEqual(
    Object.keys(result.subruns).sort(),
    source.phases.map((p) => p.id).sort(),
  );
  for (const phase of source.phases) {
    assert.equal(result.outcomes[phase.id], 'ok', `${phase.id} ok`);
    assert.equal(result.attempts[phase.id], 1, `${phase.id} ran once`);
  }

  // Every branch and gate executed exactly once.
  const branches = source.phases.flatMap((p) => p.branches.map((b) => b.id));
  const gates = source.phases.flatMap((p) => (p.gate ? [p.gate.id] : []));
  assert.equal(branches.length, 12);
  assert.equal(gates.length, 4);
  assert.deepEqual(started.slice().sort(), [...branches, ...gates].sort());

  // A gate sees every branch of its own phase, and only those.
  for (const phase of source.phases) {
    if (!phase.gate) continue;
    const inner = result.subruns[phase.id]!;
    const verdict = inner.outputs[phase.gate.id] as { saw: number };
    assert.equal(verdict.saw, phase.branches.length, `${phase.gate.id} input count`);
  }

  // Phase order respects dependsOn: a phase's gate runs before any branch of a
  // phase that depends on it.
  for (const phase of source.phases) {
    for (const dep of phase.dependsOn ?? []) {
      const upstream = source.phases.find((p) => p.id === dep)!;
      const upstreamLast = Math.max(
        ...upstream.branches.map((b) => started.indexOf(b.id)),
        upstream.gate ? started.indexOf(upstream.gate.id) : -1,
      );
      const downstreamFirst = Math.min(...phase.branches.map((b) => started.indexOf(b.id)));
      assert.ok(
        upstreamLast < downstreamFirst,
        `${dep} must finish before ${phase.id} starts (${upstreamLast} < ${downstreamFirst})`,
      );
    }
  }
});
