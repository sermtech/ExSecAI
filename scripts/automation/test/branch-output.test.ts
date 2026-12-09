/**
 * A branch body may return `{ port, output }`: the port picks the edge, `output`
 * is what the node records and what its successors read. The bare number/boolean
 * forms must behave exactly as before (the pass-through of the branch's input).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { branch, step, trigger, workflow } from '../src/graph/authoring.ts';
import { portOf } from '../src/graph/contracts.ts';
import type { TriggerEvent } from '../src/graph/contracts.ts';
import { execute, type Bodies } from '../src/run/execute.ts';

const EVENT: TriggerEvent = { id: 'e-1', at: '2026-09-28T00:00:00.000Z', payload: { p: 1 } };

const wf = () => workflow('bo', 'Branch output', [
  trigger('t'),
  step('prep', { after: ['t'] }),
  branch('pick', { after: ['prep'], outputs: ['a', 'b'] }),
  step('on-a', { after: [{ from: 'pick', port: 0 }] }),
  step('on-b', { after: [{ from: 'pick', port: 1 }] }),
]);

test('object form: the port routes and `output` is what the branch records and successors see', async () => {
  let seenInput: unknown;
  let seenUpstream: unknown;
  const bodies: Bodies = {
    prep: async () => 'PREP',
    pick: async () => ({ port: 1, output: { choice: 'b', why: 'because' } }),
    'on-b': async (ctx) => { seenInput = ctx.inputs['pick']; seenUpstream = ctx.upstream['pick']; return 'done'; },
    'on-a': async () => { throw new Error('port 0 must not fire'); },
  };
  const run = await execute(wf(), bodies, EVENT, 'r-1');
  assert.equal(run.outcomes['on-b'], 'ok');
  assert.equal(run.outcomes['on-a'], 'blocked');
  assert.deepEqual(seenInput, { choice: 'b', why: 'because' });
  assert.deepEqual(seenUpstream, { choice: 'b', why: 'because' });
});

test('object form accepts a boolean port, and an explicitly undefined output', async () => {
  let seen: unknown = 'unset';
  const bodies: Bodies = {
    prep: async () => 'PREP',
    pick: async () => ({ port: true, output: undefined }),
    'on-a': async (ctx) => { seen = ctx.upstream['pick']; return 1; },
  };
  const run = await execute(wf(), bodies, EVENT, 'r-1');
  assert.equal(run.outcomes['on-a'], 'ok');
  assert.equal(seen, undefined);
});

test('bare number and boolean forms still record the pass-through of the branch input', async () => {
  for (const result of [1, false] as const) {
    let seen: unknown;
    const bodies: Bodies = {
      prep: async () => 'PREP',
      pick: async () => result,
      'on-b': async (ctx) => { seen = ctx.upstream['pick']; return 1; },
    };
    const run = await execute(wf(), bodies, EVENT, 'r-1');
    assert.equal(run.outcomes['on-b'], 'ok');
    assert.equal(seen, 'PREP', `bare ${String(result)}`);
  }
});

test('a malformed object result is refused, never guessed', () => {
  assert.throws(() => portOf({ port: 'x' } as never), /branch returned/);
  assert.throws(() => portOf({ output: 1 } as never), /port/);
  assert.throws(() => portOf({ port: 0 } as never), /output/);
  assert.throws(() => portOf({ port: -1, output: 1 }), /non-negative/);
  assert.throws(() => portOf(null as never), /branch returned/);
  assert.throws(() => portOf({ port: 0, output: 1, extra: 2 } as never), /unexpected/);
  assert.equal(portOf({ port: false, output: 1 }), 1);
});
