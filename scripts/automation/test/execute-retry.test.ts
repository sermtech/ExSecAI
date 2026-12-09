/**
 * Per-node retry (`GraphNode.retry`): the executor's attempt loop.
 *
 * Spec: docs/plans/2026-09-29-n8n-parity-nodes.md section 1. The repeat-safety
 * refusal is a HOST load check and is proved in `test/automation-retry.test.js`;
 * this file proves only what the engine does with a `retry` it is handed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { execute, type Bodies } from '../src/run/execute.ts';
import { createController, RunControlError } from '../src/run/controller.ts';
import { runRecordPath, type RunRecord } from '../src/run/run-record.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';
import type { Workflow } from '../src/graph/authoring.ts';

const EVENT: TriggerEvent = { id: 'evt-1', at: '2026-09-29T00:00:00.000Z', payload: 'P' };

const asWorkflow = (graph: Graph): Workflow => ({ id: graph.id, label: graph.label, decls: [], graph });

/** t -> a -> b, with `a` carrying whatever extra fields the test wants. */
function chain(a: Partial<GraphNode>, withErrorEdge = false): Graph {
  return {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      { id: 'a', kind: 'step', label: 'a', ...a },
      { id: 'b', kind: 'step', label: 'b' },
      ...(withErrorEdge ? [{ id: 'handler', kind: 'step' as const, label: 'handler' }] : []),
    ],
    edges: [
      { from: 't', to: 'a', kind: 'main', port: 0, inputPort: 0 },
      { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
      ...(withErrorEdge ? [{ from: 'a', to: 'handler', kind: 'error' as const, port: 1, inputPort: 0 }] : []),
    ],
  };
}

test('a step that fails twice then succeeds ends ok with 3 attempts and downstream runs', async () => {
  let calls = 0;
  const ran: string[] = [];
  const bodies: Bodies = {
    a: async () => {
      calls += 1;
      if (calls < 3) throw new Error(`flaky ${calls}`);
      return 'A';
    },
    b: async () => {
      ran.push('b');
      return 'B';
    },
  };
  const result = await execute(asWorkflow(chain({ retry: { max: 2, waitMs: 0 } })), bodies, EVENT, 'r1');
  assert.equal(result.outcomes['a'], 'ok');
  assert.equal(result.attempts['a'], 3);
  assert.equal(result.outputs['a'], 'A');
  assert.deepEqual(ran, ['b']);
});

test('a step that always fails is failed after N attempts, and the run aborts when there is no error edge', async () => {
  let calls = 0;
  const bodies: Bodies = {
    a: async () => {
      calls += 1;
      throw new Error('always');
    },
    b: async () => 'B',
  };
  await assert.rejects(
    execute(asWorkflow(chain({ retry: { max: 2, waitMs: 0 } })), bodies, EVENT, 'r1'),
    /node "a" failed: failed after 3 attempt\(s\): always/,
  );
  assert.equal(calls, 3);
});

test('canFail + error edge: the error edge routes ONCE, only after retries are spent', async () => {
  let calls = 0;
  const handled: unknown[] = [];
  const bodies: Bodies = {
    a: async () => {
      calls += 1;
      throw new Error('always');
    },
    b: async () => 'B',
    handler: async (ctx) => {
      handled.push(ctx.inputs['a']);
      return 'H';
    },
  };
  const result = await execute(
    asWorkflow(chain({ canFail: true, retry: { max: 2, waitMs: 0 } }, true)),
    bodies,
    EVENT,
    'r1',
  );
  assert.equal(calls, 3);
  assert.equal(handled.length, 1, 'the error edge fired exactly once');
  assert.equal(result.outcomes['a'], 'failed');
  assert.equal(result.outcomes['handler'], 'ok');
  assert.match(result.routedFailures['a']!, /failed after 3 attempt\(s\): always/);
  assert.equal(result.attempts['a'], 3);
});

test('without retry the body is called once and attempts is not recorded', async () => {
  let calls = 0;
  await assert.rejects(
    execute(asWorkflow(chain({})), {
      a: async () => {
        calls += 1;
        throw new Error('once');
      },
    }, EVENT, 'r1'),
    /node "a" failed: once/,
  );
  assert.equal(calls, 1);
  const ok = await execute(asWorkflow(chain({})), { a: async () => 'A', b: async () => 'B' }, EVENT, 'r2');
  assert.equal(ok.attempts['a'], undefined);
});

test('a branch with retry re-decides', async () => {
  let calls = 0;
  const graph: Graph = {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      { id: 'pick', kind: 'branch', label: 'pick', outputs: ['yes', 'no'], retry: { max: 1, waitMs: 0 } },
      { id: 'yes', kind: 'step', label: 'yes' },
      { id: 'no', kind: 'step', label: 'no' },
    ],
    edges: [
      { from: 't', to: 'pick', kind: 'main', port: 0, inputPort: 0 },
      { from: 'pick', to: 'yes', kind: 'main', port: 0, inputPort: 0 },
      { from: 'pick', to: 'no', kind: 'main', port: 1, inputPort: 0 },
    ],
  };
  const result = await execute(asWorkflow(graph), {
    pick: async () => {
      calls += 1;
      if (calls === 1) throw new Error('flaky');
      return 1;
    },
    yes: async () => 'Y',
    no: async () => 'N',
  }, EVENT, 'r1');
  assert.equal(result.attempts['pick'], 2);
  assert.equal(result.outcomes['no'], 'ok');
  assert.equal(result.outcomes['yes'], 'blocked');
});

test('the attempt count is durable on the node record while retrying and after', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-retry-'));
  try {
    let calls = 0;
    let seenMidRun: number | undefined;
    await execute(asWorkflow(chain({ retry: { max: 2, waitMs: 0 } })), {
      a: async () => {
        calls += 1;
        if (calls === 3) {
          const live = JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as RunRecord;
          seenMidRun = live.nodes['a']!.attempts;
        }
        if (calls < 3) throw new Error('flaky');
        return 'A';
      },
      b: async () => 'B',
    }, EVENT, 'run-1', { recordDir: dir });
    const record = JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as RunRecord;
    assert.equal(seenMidRun, 3, 'written before the third attempt runs');
    assert.equal(record.nodes['a']!.attempts, 3);
    assert.equal(record.nodes['a']!.status, 'ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stopping the run during the retry wait stops immediately, with no further attempt', async () => {
  const controller = createController();
  let calls = 0;
  const started = Date.now();
  const running = execute(asWorkflow(chain({ retry: { max: 3, waitMs: 60_000 } })), {
    a: async () => {
      calls += 1;
      // Stop lands while the executor sleeps between attempts.
      setTimeout(() => controller.abort('operator stopped it'), 20);
      throw new Error('flaky');
    },
    b: async () => 'B',
  }, EVENT, 'r1', { controller });
  await assert.rejects(running, (cause: unknown) => {
    assert.ok(cause instanceof RunControlError, `expected RunControlError, got ${String(cause)}`);
    assert.equal(cause.reason, 'aborted');
    return true;
  });
  assert.equal(calls, 1, 'no second attempt after the stop');
  assert.ok(Date.now() - started < 5_000, 'did not sit out the 60s wait');
});

test('a run stopped while an attempt is failing gets no further attempt, even with waitMs 0', async () => {
  const controller = createController();
  let calls = 0;
  await assert.rejects(
    execute(asWorkflow(chain({ retry: { max: 3, waitMs: 0 } })), {
      a: async () => {
        calls += 1;
        controller.abort('stop now');
        throw new Error('flaky');
      },
      b: async () => 'B',
    }, EVENT, 'r1', { controller }),
    (cause: unknown) => cause instanceof RunControlError,
  );
  assert.equal(calls, 1);
});

test('a stop during the LAST attempt is reported as a stop, not as "failed after N attempts"', async () => {
  const controller = createController();
  let calls = 0;
  await assert.rejects(
    execute(asWorkflow(chain({ retry: { max: 1, waitMs: 0 } })), {
      a: async () => {
        calls += 1;
        if (calls === 2) controller.abort('stop on the last try');
        throw new Error('flaky');
      },
      b: async () => 'B',
    }, EVENT, 'r1', { controller }),
    (cause: unknown) => cause instanceof RunControlError && cause.reason === 'aborted',
  );
  assert.equal(calls, 2);
});

test('a RunControlError thrown by the body is never retried', async () => {
  let calls = 0;
  await assert.rejects(
    execute(asWorkflow(chain({ retry: { max: 3, waitMs: 0 } })), {
      a: async () => {
        calls += 1;
        throw new RunControlError('aborted', 'stopped from inside');
      },
      b: async () => 'B',
    }, EVENT, 'r1'),
    (cause: unknown) => cause instanceof RunControlError && cause.message === 'stopped from inside',
  );
  assert.equal(calls, 1);
});

test('the retry wait really waits waitMs between attempts', async () => {
  let calls = 0;
  const stamps: number[] = [];
  await execute(asWorkflow(chain({ retry: { max: 1, waitMs: 80 } })), {
    a: async () => {
      stamps.push(Date.now());
      calls += 1;
      if (calls === 1) throw new Error('flaky');
      return 'A';
    },
    b: async () => 'B',
  }, EVENT, 'r1');
  assert.ok(stamps[1]! - stamps[0]! >= 70, `gap was ${stamps[1]! - stamps[0]!}ms`);
});

test('subgraph retry (SubgraphPolicy) is untouched by node.retry', async () => {
  let calls = 0;
  const graph: Graph = {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      {
        id: 'phase',
        kind: 'subgraph',
        label: 'phase',
        config: { retry: { max: 2 } },
        graph: {
          id: 'phase',
          label: 'phase',
          nodes: [
            { id: 'entry', kind: 'trigger', label: 'entry' },
            { id: 'y', kind: 'step', label: 'y' },
          ],
          edges: [{ from: 'entry', to: 'y', kind: 'main', port: 0, inputPort: 0 }],
        },
      },
    ],
    edges: [{ from: 't', to: 'phase', kind: 'main', port: 0, inputPort: 0 }],
  };
  const result = await execute(asWorkflow(graph), {
    y: async () => {
      calls += 1;
      if (calls < 3) throw new Error('rejected');
      return 'Y';
    },
  }, EVENT, 'r1');
  assert.equal(result.attempts['phase'], 3);
  assert.equal(result.attempts['y'], undefined, 'the nested step has no node.retry, so no attempt loop of its own');
});
