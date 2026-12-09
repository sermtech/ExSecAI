/**
 * `Ctx.upstream` and `Ctx.loop`: what a node can see beyond its direct parents.
 *
 * `inputs` stays direct-parents-only (the executor's readiness and merge rules
 * hang off it); `upstream` is every completed ANCESTOR in the same scope, so a
 * step three nodes down can read the first node's result. The loop tests are the
 * ones with teeth: a stale value from a previous iteration is exactly the leak
 * `upstream` would otherwise introduce.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { branch, loop, step, trigger, workflow } from '../src/graph/authoring.ts';
import type { Ctx, TriggerEvent } from '../src/graph/contracts.ts';
import type { Graph } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';

const EVENT: TriggerEvent = { id: 'e-1', at: '2026-09-28T00:00:00.000Z', payload: {} };

/** Records the Ctx each body saw, per call, and returns `value` (default: the id upper-cased). */
function recorder() {
  const seen: Record<string, Ctx[]> = {};
  const body = (id: string, value: unknown = id.toUpperCase()) => async (ctx: Ctx) => {
    (seen[id] ??= []).push(ctx);
    return value;
  };
  return { seen, body };
}

test('a step three nodes down sees the first node result, and inputs stays direct parents only', async () => {
  const { seen, body } = recorder();
  const wf = workflow('chain', 'chain', [
    trigger('t'),
    step('a', { after: ['t'] }),
    step('b', { after: ['a'] }),
    step('c', { after: ['b'] }),
  ]);
  await execute(wf, { a: body('a'), b: body('b'), c: body('c') }, EVENT, 'r-chain');

  const c = seen['c']![0]!;
  assert.equal(c.upstream['a'], 'A');
  assert.equal(c.upstream['b'], 'B');
  assert.equal('c' in c.upstream, false, 'a node is not its own ancestor');
  assert.deepEqual(Object.keys(c.inputs), ['b']);
  assert.equal(c.loop, null);
});

test('a diamond join sees the fork and both arms', async () => {
  const { seen, body } = recorder();
  const wf = workflow('diamond', 'diamond', [
    trigger('t'),
    step('a', { after: ['t'] }),
    step('b', { after: ['a'] }),
    step('c', { after: ['a'] }),
    step('d', { after: ['b', 'c'] }),
  ]);
  await execute(wf, { a: body('a'), b: body('b'), c: body('c'), d: body('d') }, EVENT, 'r-diamond');

  const d = seen['d']![0]!;
  assert.equal(d.upstream['a'], 'A');
  assert.equal(d.upstream['b'], 'B');
  assert.equal(d.upstream['c'], 'C');
  assert.deepEqual(Object.keys(d.inputs).sort(), ['b', 'c']);
  // b does not see its sibling: c is not an ancestor of b.
  assert.equal('c' in seen['b']![0]!.upstream, false);
});

test('a node on the untaken branch port is absent from upstream', async () => {
  const { seen, body } = recorder();
  const wf = workflow('untaken', 'untaken', [
    trigger('t'),
    branch('br', { after: ['t'], outputs: ['yes', 'no'] }),
    step('x', { after: [{ from: 'br', port: 0 }] }),
    step('y', { after: [{ from: 'br', port: 1 }] }),
    step('z', { after: ['x', 'y'] }),
  ]);
  await execute(
    wf,
    { br: async () => true, x: body('x'), y: body('y'), z: body('z') },
    EVENT,
    'r-untaken',
  );

  assert.equal(seen['y'], undefined, 'the untaken port must not run y');
  const z = seen['z']![0]!;
  assert.equal(z.upstream['x'], 'X');
  assert.equal('y' in z.upstream, false);
});

test('an error handler sees the failed node error in upstream', async () => {
  const { seen, body } = recorder();
  const wf = workflow('errors', 'errors', [
    trigger('t'),
    step('a', { after: ['t'], onError: 'h' }),
    step('h'),
    step('after', { after: ['h'] }),
  ]);
  await execute(
    wf,
    {
      a: async () => {
        throw new Error('boom');
      },
      h: body('h'),
      after: body('after'),
    },
    EVENT,
    'r-error',
  );

  assert.ok(seen['h']![0]!.upstream['a'] instanceof Error);
  assert.ok(seen['after']![0]!.upstream['a'] instanceof Error, 'the failure is an ancestor two hops down as well');
});

/**
 * each -> fetch -> check(port 0 -> extra); probe after [fetch, extra] -> each.
 * Item 1 takes port 0 and runs `extra`; item 2 takes port 1, so `extra` is dead
 * and `probe` still runs. A stale `extra` value would show in probe.upstream.
 */
function loopGraph() {
  return workflow('scoped loop', 'scoped loop', [
    trigger('t'),
    step('before', { after: ['t'] }),
    loop('each', { after: ['before', 'probe'], outputs: ['done', 'item'] }),
    step('fetch', { after: [{ from: 'each', port: 1 }] }),
    branch('check', { after: ['fetch'], outputs: ['long', 'short'] }),
    step('extra', { after: [{ from: 'check', port: 0 }] }),
    step('probe', { after: ['fetch', 'extra'] }),
    step('after', { after: [{ from: 'each', port: 0 }] }),
  ]);
}

function loopBodies(body: ReturnType<typeof recorder>['body']): Bodies {
  return {
    before: body('before'),
    each: async function* () {
      yield 1;
      yield 2;
    },
    fetch: async (ctx: Ctx) => {
      await body('fetch')(ctx);
      return `fetched ${String(ctx.upstream['each'])}`;
    },
    check: async (ctx: Ctx) => ctx.upstream['each'] === 1,
    extra: body('extra', 'EXTRA-from-item-1'),
    probe: body('probe'),
    after: body('after'),
  };
}

test('loop-body nodes get the loop id and current item; other nodes get null', async () => {
  const { seen, body } = recorder();
  await execute(loopGraph(), loopBodies(body), EVENT, 'r-loop-item');

  assert.deepEqual(seen['probe']!.map((c) => c.loop), [
    { id: 'each', item: 1 },
    { id: 'each', item: 2 },
  ]);
  assert.equal(seen['before']![0]!.loop, null);
  assert.equal(seen['after']![0]!.loop, null);
  // The loop node's entry in upstream is the current item while the body runs.
  assert.equal(seen['probe']![1]!.upstream['each'], 2);
  // Outside-the-loop ancestors stay visible from inside the body.
  assert.equal(seen['probe']![1]!.upstream['before'], 'BEFORE');
});

test('an iteration that skips a node does not leak the previous iteration output', async () => {
  const { seen, body } = recorder();
  const run = await execute(loopGraph(), loopBodies(body), EVENT, 'r-loop-stale');

  const [first, second] = seen['probe']!;
  assert.equal(first!.upstream['extra'], 'EXTRA-from-item-1');
  assert.equal('extra' in second!.upstream, false, 'extra did not run on iteration 2');
  assert.equal(second!.upstream['fetch'], 'fetched 2', 'fetch is this iteration, not the last');
  assert.equal('extra' in run.outputs, false, 'the final run outputs hold no stale body value either');
  // The node after the loop sees the loop's accumulation, not a body node.
  const after = seen['after']![0]!;
  assert.equal('fetch' in after.upstream, false);
  assert.ok(Array.isArray(after.upstream['each']));
});

test('a subgraph scope sees only its own nodes, and the outer scope sees the subgraph node', async () => {
  const { seen, body } = recorder();
  const g: Graph = {
    id: 'w',
    label: 'w',
    nodes: [
      { id: 't', kind: 'trigger', label: 't' },
      { id: 'pre', kind: 'step', label: 'pre' },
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
            { id: 'y', kind: 'step', label: 'y' },
          ],
          edges: [
            { from: 'entry', to: 'x', kind: 'main', port: 0, inputPort: 0 },
            { from: 'x', to: 'y', kind: 'main', port: 0, inputPort: 0 },
          ],
        },
      },
      { id: 'post', kind: 'step', label: 'post' },
    ],
    edges: [
      { from: 't', to: 'pre', kind: 'main', port: 0, inputPort: 0 },
      { from: 'pre', to: 'phase', kind: 'main', port: 0, inputPort: 0 },
      { from: 'phase', to: 'post', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  await execute({ id: g.id, label: g.label, decls: [], graph: g }, { pre: body('pre'), x: body('x'), y: body('y'), post: body('post') }, EVENT, 'r-sub');

  const y = seen['y']![0]!;
  assert.equal(y.upstream['x'], 'X');
  assert.equal('pre' in y.upstream, false, 'the outer scope is not visible inside a subgraph');
  const post = seen['post']![0]!;
  assert.equal(post.upstream['pre'], 'PRE');
  assert.equal('phase' in post.upstream, true);
  assert.equal('x' in post.upstream, false, 'nested nodes belong to the subgraph scope');
});
