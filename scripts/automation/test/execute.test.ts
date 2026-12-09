/**
 * The executor, tested against the one claim that matters: a DECLARED graph must
 * drive the same work, in the same order, as the hand-written function that
 * replicated the same n8n workflow.
 *
 * Before this file, `chain-thinker.declared.ts` was a picture with dead closures --
 * `test/roundtrip.test.ts` proved its wiring matched the real export, and nothing
 * ever called a body. The first test closes that gap by comparing the two runs
 * against each other rather than against a list someone typed.
 *
 * The small workflows further down exist to exercise runtime semantics (ports,
 * error routing, cycles) that the 17-workflow corpus contains but cannot isolate.
 * The corpus stays the source of truth for graph SHAPE; it is not a source of
 * truth for what an executor does with one.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { createFakeCapabilities } from '../src/capabilities.ts';
import { chainThinker } from '../src/chain-thinker.ts';
import declaredChainThinker, { bindCapabilities } from '../src/automations/chain-thinker.declared.ts';
import { branch, loop, step, trigger, wait, workflow } from '../src/graph/authoring.ts';
import type { Ctx, TriggerEvent } from '../src/graph/contracts.ts';
import { execute, planLoops, type Bodies } from '../src/run/execute.ts';

const INPUT = 'Preach on Psalm 23 for a grieving congregation';

const EVENT: TriggerEvent = {
  id: 'chat-1',
  at: '2026-09-08T00:00:00.000Z',
  payload: { chatInput: INPUT },
};

const FIVE_CALLS = [
  'improve-prompt',
  'write-lecture',
  'review-bulletpoints',
  'summary-bulletpoints',
  'life-applications',
];

test('the declared graph drives the same five model calls, in the same order, as the function', async () => {
  const declaredCap = createFakeCapabilities();
  bindCapabilities(declaredCap);
  await execute(declaredChainThinker, {}, EVENT, 'run-1');

  const directCap = createFakeCapabilities();
  await chainThinker(INPUT, directCap);

  // Compared run against run, not against a typed-out list: if either side
  // changes its step ids or its ordering, this fails.
  assert.deepEqual(
    declaredCap.llmCalls.map((c) => c.stepId),
    directCap.llmCalls.map((c) => c.stepId),
  );
  assert.deepEqual(declaredCap.llmCalls.map((c) => c.stepId), FIVE_CALLS);
});

test('the declared Merge appends input 0 then input 1', async () => {
  const cap = createFakeCapabilities();
  bindCapabilities(cap);
  const run = await execute(declaredChainThinker, {}, EVENT, 'run-2');

  // input 0: Write Lecture, Review.  input 1: SummaryBp, Life Applications.
  assert.deepEqual(run.outputs['Merge'], [
    run.outputs['Write Lecture'],
    run.outputs['Review, Bulletpoints'],
    run.outputs['SummaryBp'],
    run.outputs["Life Applications Erikson's"],
  ]);
});

test('the orphaned Google Drive node still saves nothing', async () => {
  const cap = createFakeCapabilities();
  bindCapabilities(cap);
  const run = await execute(declaredChainThinker, {}, EVENT, 'run-3');

  // The defect that started this spike: a node with no inbound edge. The
  // executor must reproduce it, not paper over it.
  assert.equal(run.outcomes['Google Drive'], 'blocked');
  assert.equal(cap.fileWrites.length, 0);
});

test('bodies passed in override the ones declared in the file', async () => {
  const cap = createFakeCapabilities();
  bindCapabilities(cap);
  const run = await execute(
    declaredChainThinker,
    { 'Improve Prompt': async () => 'a substituted prompt' },
    EVENT,
    'run-4',
  );

  assert.equal(run.outputs['Improve Prompt'], 'a substituted prompt');
  assert.equal(cap.llmCalls.length, 4, 'the substituted step calls no model');
  assert.ok(cap.llmCalls[0]?.prompt.includes('a substituted prompt'));
});

test('the idempotency key is derived from the automation, the event and the step', async () => {
  let seen = '';
  const wf = workflow('keys', 'Key shape', [trigger('t'), step('s', { after: ['t'] })]);
  await execute(
    wf,
    {
      s: async (ctx: Ctx) => {
        seen = ctx.key('save-result');
        return null;
      },
    },
    EVENT,
    'run-5',
  );

  // Never the run id: a retry gets a new run and must not write twice.
  assert.equal(seen, 'keys|chat-1|save-result');
  assert.ok(!seen.includes('run-5'));
});

test('a node with no body passes its input through', async () => {
  const wf = workflow('passthrough', 'Pass through', [
    trigger('t'),
    step('produce', { after: ['t'] }),
    step('consume', { after: ['produce'] }),
  ]);
  const run = await execute(wf, { produce: async () => 'made this' }, EVENT, 'run-6');

  // Matters because a generated wiring file has no bodies at all, and must still
  // run end to end rather than throwing on the first empty node.
  assert.equal(run.outputs['consume'], 'made this');
  assert.deepEqual(run.outputs['t'], { chatInput: INPUT });
});

test('a false branch skips the true port and everything only reachable through it', async () => {
  const ran: string[] = [];
  const record = (id: string) => async () => {
    ran.push(id);
    return id;
  };

  const wf = workflow('branching', 'Branching', [
    trigger('t'),
    branch('is it actionable?', { after: ['t'], outputs: ['true', 'false'] }),
    step('act', { after: [{ from: 'is it actionable?', port: 0 }] }),
    step('report', { after: ['act'] }),
    step('ignore', { after: [{ from: 'is it actionable?', port: 1 }] }),
  ]);

  const bodies: Bodies = {
    'is it actionable?': async () => false,
    act: record('act'),
    report: record('report'),
    ignore: record('ignore'),
  };
  const run = await execute(wf, bodies, EVENT, 'run-7');

  assert.deepEqual(ran, ['ignore']);
  assert.equal(run.outcomes['act'], 'blocked');
  assert.equal(run.outcomes['report'], 'blocked', 'the block propagates past the direct child');
  assert.equal(run.outcomes['ignore'], 'ok');
});

test('a thrown body routes to its error edge and the run continues', async () => {
  let handled: unknown;
  const wf = workflow('routed', 'Routed failure', [
    trigger('t'),
    step('expensive', { after: ['t'], onError: 'handler' }),
    step('happy path', { after: ['expensive'] }),
    step('handler'),
    step('after handler', { after: ['handler'] }),
  ]);

  const run = await execute(
    wf,
    {
      expensive: async () => {
        throw new Error('model refused');
      },
      handler: async (ctx: Ctx) => {
        handled = ctx.inputs['expensive'];
        return 'handled';
      },
    },
    EVENT,
    'run-8',
  );

  assert.equal(run.outcomes['expensive'], 'failed');
  assert.equal(run.routedFailures['expensive'], 'model refused');
  assert.ok(handled instanceof Error, 'the handler receives the failure as its input');
  assert.equal(run.outcomes['handler'], 'ok');
  assert.equal(run.outcomes['after handler'], 'ok', 'the run continues past the handler');
  assert.equal(run.outcomes['happy path'], 'blocked', 'the main port does not fire');
});

test('a thrown body with no error edge fails the whole run', async () => {
  const wf = workflow('unrouted', 'Unrouted failure', [
    trigger('t'),
    step('expensive', { after: ['t'] }),
    step('never', { after: ['expensive'] }),
  ]);

  // Fail fast: a swallowed failure would report a green run that produced nothing.
  await assert.rejects(
    () =>
      execute(
        wf,
        {
          expensive: async () => {
            throw new Error('model refused');
          },
        },
        EVENT,
        'run-9',
      ),
    /node "expensive" failed: model refused/,
  );
});

test('a cycle is refused by name instead of looping', async () => {
  const wf = workflow('cyclic', 'Cyclic', [
    trigger('t'),
    step('a', { after: ['t', 'c'] }),
    step('b', { after: ['a'] }),
    step('c', { after: ['b'] }),
  ]);

  await assert.rejects(() => execute(wf, {}, EVENT, 'run-10'), (err: Error) => {
    assert.match(err.message, /cycle/);
    for (const id of ['"a"', '"b"', '"c"']) assert.ok(err.message.includes(id), `names ${id}`);
    return true;
  });
});

// ---------------------------------------------------------------------------
// Loop iteration (SPEC.md "5. Real loop iteration").
//
// Ground truth is the Youtube TRENDFinder n8n workflow, the surveyed corpus's
// only real loop:
//
//   loop_over_items1  --main[0]-->  retrieve_data_from_memory1     port 0 = done
//   loop_over_items1  --main[1]-->  find_video_data1               port 1 = each item
//   find_video_data1  --main[0]-->  if_longer_than_3_
//   if_longer_than_3_ --main[0]-->  group_data1 --> save_data_to_memory1
//   save_data_to_memory1 --main[0]--> loop_over_items1             back edge
//   if_longer_than_3_ --main[1]-->  loop_over_items1               back edge
//
// The back edges into the loop are the continue signal, so they must not be
// refused as a cycle. Everything below is built to that shape.
// ---------------------------------------------------------------------------

test('a loop runs its body once per item, in order, and fires done with every result', async () => {
  const seen: unknown[] = [];
  const wf = workflow('looping', 'Looping', [
    trigger('t'),
    // The back edge is declared on the loop itself, exactly as the corpus wires
    // save_data_to_memory1 -> loop_over_items1.
    loop('each', { after: ['t', 'handle'], outputs: ['done', 'item'] }),
    step('handle', { after: [{ from: 'each', port: 1 }] }),
    step('after the loop', { after: [{ from: 'each', port: 0 }] }),
  ]);

  const run = await execute(
    wf,
    {
      each: async function* () {
        yield 'a';
        yield 'b';
        yield 'c';
      },
      handle: async (ctx: Ctx) => {
        seen.push(ctx.inputs['each']);
        return `handled ${String(ctx.inputs['each'])}`;
      },
    },
    EVENT,
    'run-12',
  );

  // Three passes, in yield order. A single pass here is the defect being fixed.
  assert.deepEqual(seen, ['a', 'b', 'c']);
  assert.equal(run.executed.filter((id) => id === 'handle').length, 3);
  assert.deepEqual(run.outputs['each'], ['handled a', 'handled b', 'handled c']);
  assert.equal(run.outcomes['after the loop'], 'ok');
  assert.deepEqual(run.outputs['after the loop'], ['handled a', 'handled b', 'handled c']);
  assert.equal(
    run.executed.filter((id) => id === 'after the loop').length,
    1,
    'the done port fires once, not once per item',
  );
});

test('a loop with no body subtree runs zero times and fires done immediately', async () => {
  const wf = workflow('empty loop', 'Empty loop', [
    trigger('t'),
    loop('each', { after: ['t'] }),
    step('after the loop', { after: [{ from: 'each', port: 0 }] }),
  ]);

  let consumed = 0;
  const run = await execute(
    wf,
    {
      each: async function* () {
        consumed++;
        yield 'never processed';
      },
    },
    EVENT,
    'run-13',
  );

  assert.equal(consumed, 0, 'nothing can process an item, so no item is pulled');
  assert.deepEqual(run.outputs['each'], []);
  assert.equal(run.outcomes['after the loop'], 'ok');
});

test('the corpus loop shape runs: a branch inside the body returns on either port', async () => {
  const wf = workflow('trend shape', 'Corpus loop shape', [
    trigger('t'),
    // Two back edges, as the corpus has them: one from the end of the long path
    // (save_data_to_memory1) and one straight off the branch's second port
    // (if_longer_than_3_ --main[1]--> loop_over_items1).
    loop('each', { after: ['t', 'save', { from: 'check', port: 1 }], outputs: ['done', 'item'] }),
    step('fetch', { after: [{ from: 'each', port: 1 }] }),
    branch('check', { after: ['fetch'], outputs: ['long', 'short'] }),
    step('group', { after: [{ from: 'check', port: 0 }] }),
    step('save', { after: ['group'] }),
  ]);

  const run = await execute(
    wf,
    {
      each: async function* () {
        yield 1;
        yield 2;
        yield 3;
      },
      fetch: async (ctx: Ctx) => ctx.inputs['each'],
      check: async (ctx: Ctx) => Number(ctx.inputs['fetch']) > 1,
      group: async (ctx: Ctx) => `grouped ${String(ctx.inputs['check'])}`,
      save: async (ctx: Ctx) => `saved ${String(ctx.inputs['group'])}`,
    },
    EVENT,
    'run-14',
  );

  // Item 1 takes the short port straight back to the loop; items 2 and 3 take
  // the long path through group -> save. Both are "continue", and each
  // iteration accumulates whatever actually arrived back at the loop.
  assert.deepEqual(run.outputs['each'], [1, 'saved grouped 2', 'saved grouped 3']);
  assert.equal(run.executed.filter((id) => id === 'save').length, 2);
  assert.equal(run.executed.filter((id) => id === 'fetch').length, 3);
});

test('a genuine cycle beside a loop is still refused by name', async () => {
  const wf = workflow('cyclic beside a loop', 'Cyclic beside a loop', [
    trigger('t'),
    loop('each', { after: ['t', 'handle'] }),
    step('handle', { after: [{ from: 'each', port: 1 }] }),
    step('a', { after: [{ from: 'each', port: 0 }, 'c'] }),
    step('b', { after: ['a'] }),
    step('c', { after: ['b'] }),
  ]);

  // Exempting a loop's back edges must not exempt every back edge.
  await assert.rejects(() => execute(wf, {}, EVENT, 'run-16'), (err: Error) => {
    assert.match(err.message, /cycle/);
    for (const id of ['"a"', '"b"', '"c"']) assert.ok(err.message.includes(id), `names ${id}`);
    assert.ok(!err.message.includes('"handle"'), 'the loop body is not part of the cycle');
    return true;
  });
});

test('a nested loop is refused by name rather than under-run', async () => {
  const wf = workflow('nested', 'Nested loops', [
    trigger('t'),
    loop('outer', { after: ['t', 'inner'] }),
    loop('inner', { after: [{ from: 'outer', port: 1 }, 'inner body'] }),
    step('inner body', { after: [{ from: 'inner', port: 1 }] }),
  ]);

  await assert.rejects(() => execute(wf, {}, EVENT, 'run-17'), (err: Error) => {
    assert.match(err.message, /nested loop/);
    assert.ok(err.message.includes('"inner"'), 'names the inner loop');
    assert.ok(err.message.includes('"outer"'), 'names the outer loop');
    return true;
  });
});

test('a loop body that never returns to the loop is refused by name', async () => {
  const wf = workflow('leaky', 'Leaky loop body', [
    trigger('t'),
    loop('each', { after: ['t', 'returns'] }),
    step('returns', { after: [{ from: 'each', port: 1 }] }),
    step('dead end', { after: ['returns'] }),
  ]);

  await assert.rejects(() => execute(wf, {}, EVENT, 'run-18'), (err: Error) => {
    assert.match(err.message, /never returns/);
    assert.ok(err.message.includes('"dead end"'), 'names the node that never returns');
    assert.ok(!err.message.includes('"returns"'), 'does not name the node that does return');
    return true;
  });
});

test('a loop body node fed from outside the body is refused by name', async () => {
  const wf = workflow('fed', 'Body fed from outside', [
    trigger('t'),
    step('outside', { after: ['t'] }),
    loop('each', { after: ['t', 'inside'] }),
    step('inside', { after: [{ from: 'each', port: 1 }, 'outside'] }),
  ]);

  // An iteration can only supply the loop's own item; a second input from
  // outside would run once and be silently reused for every item.
  await assert.rejects(() => execute(wf, {}, EVENT, 'run-19'), (err: Error) => {
    assert.match(err.message, /outside the body/);
    assert.ok(err.message.includes('"inside"'));
    assert.ok(err.message.includes('"outside"'));
    return true;
  });
});

test('an iteration that does not reach the loop again fails loudly', async () => {
  const wf = workflow('stranded item', 'Stranded item', [
    trigger('t'),
    loop('each', { after: ['t', { from: 'check', port: 1 }], outputs: ['done', 'item'] }),
    branch('check', { after: [{ from: 'each', port: 1 }], outputs: ['nowhere', 'back'] }),
  ]);

  // Statically every body node reaches the loop, so this can only be caught at
  // run time: the branch picks port 2, which has no edges, and the remaining
  // items would be dropped without a word.
  await assert.rejects(
    () =>
      execute(
        wf,
        {
          each: async function* () {
            yield 1;
            yield 2;
          },
          check: async () => 2,
        },
        EVENT,
        'run-21',
      ),
    /loop "each" finished an iteration without returning to the loop/,
  );
});

test('a loop with a body but nothing to yield items fails loudly', async () => {
  const wf = workflow('bodiless loop', 'Bodiless loop', [
    trigger('t'),
    loop('each', { after: ['t', 'handle'] }),
    step('handle', { after: [{ from: 'each', port: 1 }] }),
  ]);

  // Running the body once would be the silent under-run this increment exists
  // to remove, so an unyieldable loop is a refusal instead.
  await assert.rejects(
    () => execute(wf, {}, EVENT, 'run-20'),
    /loop "each" drives 1 node\(s\) but has no body to yield items/,
  );
});

test('a wait node resolves immediately and is recorded as reached', async () => {
  const wf = workflow('waiting', 'Waiting', [
    trigger('t'),
    wait('hold', { after: ['t'], config: { seconds: 86400 } }),
    step('after the wait', { after: ['hold'] }),
  ]);

  const started = Date.now();
  const run = await execute(wf, {}, EVENT, 'run-11');

  // Durable sleep is deferred; the honest v1 behaviour is to pass straight
  // through and say so, not to block a test suite for a day.
  assert.deepEqual(run.waited, ['hold']);
  assert.equal(run.outcomes['after the wait'], 'ok');
  assert.ok(Date.now() - started < 1000);
});

/**
 * Concurrency. A declared fan-out is an instruction to go wide, so the executor
 * goes wide by default and `concurrency` is a CAP, not a permission. Queueing is
 * the backend's job. The cap exists for what the backend does not manage: an API
 * rate limit, or side effects that must not overlap.
 *
 * The property that must hold either way is that results never depend on it.
 */

/** Two independent branches off one step: exactly chain-thinker's shape. */
function forkWorkflow(record: string[], holdMs: number) {
  const slow = (id: string) => async () => {
    record.push(`${id}:start`);
    await new Promise((resolve) => setTimeout(resolve, holdMs));
    record.push(`${id}:end`);
    return id;
  };
  return workflow('fork', 'fork', [
    trigger('t'),
    step('root', { after: ['t'] }, slow('root')),
    step('left', { after: ['root'] }, slow('left')),
    step('right', { after: ['root'] }, slow('right')),
    step('join', { after: ['left', 'right'] }, slow('join')),
  ]);
}

test('results are identical capped at 1 and uncapped', async () => {
  // The safety property. Parallelism may change wall time and settle order; it
  // may never change what the automation produced.
  const sequential = await execute(forkWorkflow([], 1), {}, EVENT, 'c1', { concurrency: 1 });
  const parallel = await execute(forkWorkflow([], 1), {}, EVENT, 'uncapped');

  assert.deepEqual(parallel.outputs, sequential.outputs);
  assert.deepEqual(parallel.outcomes, sequential.outcomes);
  assert.deepEqual([...parallel.executed].sort(), [...sequential.executed].sort());
});

test('concurrency 1 never interleaves; concurrency 2 does', async () => {
  const serial: string[] = [];
  await execute(forkWorkflow(serial, 30), {}, EVENT, 'c1', { concurrency: 1 });
  // Sequential means each body closes before the next opens.
  assert.deepEqual(serial.slice(2, 6), ['left:start', 'left:end', 'right:start', 'right:end']);

  const overlapped: string[] = [];
  await execute(forkWorkflow(overlapped, 30), {}, EVENT, 'c2', { concurrency: 2 });
  assert.deepEqual(overlapped.slice(2, 6), ['left:start', 'right:start', 'left:end', 'right:end']);
});

test('a declared fan-out runs in parallel by DEFAULT', async () => {
  // A fan-out is an instruction to go wide. Queueing belongs to the backend --
  // llama-swap already serialises what a model cannot take, and the owner runs
  // several model servers, so throttling here would duplicate that badly from
  // the place with the least information.
  const record: string[] = [];
  await execute(forkWorkflow(record, 20), {}, EVENT, 'default');
  assert.deepEqual(record.slice(2, 6), ['left:start', 'right:start', 'left:end', 'right:end']);
});

test('nodes START in declaration order even when they run concurrently', async () => {
  // So a capability recording at call time still sees a deterministic sequence.
  // This is why the five-model-call ordering assertion survives going parallel.
  const record: string[] = [];
  await execute(forkWorkflow(record, 15), {}, EVENT, 'order');
  assert.deepEqual(
    record.filter((r) => r.endsWith(':start')),
    ['root:start', 'left:start', 'right:start', 'join:start'],
  );
});

test('a wave containing a loop stays sequential whatever the setting', async () => {
  // `each` and `sibling` are BOTH ready as soon as `t` settles, so they share a
  // wave. Without the loop guard they would be handed to Promise.all together
  // and the loop's body drain would interleave with the sibling against the same
  // edge-state array.
  const record: string[] = [];
  const two = async function* () {
    yield 'a';
    yield 'b';
  };
  const wf = workflow('loopfork', 'loopfork', [
    trigger('t'),
    loop('each', { after: ['t'] }, two as never),
    step('sibling', { after: ['t'] }, async () => {
      record.push('sibling');
      return 'sibling';
    }),
    step('work', { after: [{ from: 'each', port: 1 }] }, async (ctx) => {
      record.push(`work:${String((ctx as unknown as Ctx).inputs['each'])}`);
      return 'done';
    }),
    step('back', { after: ['work'] }, async () => 'back'),
    step('after', { after: [{ from: 'each', port: 0 }] }, async () => 'after'),
  ]);
  // `back` returns to the loop, which planLoops requires.
  (wf.graph.edges as { from: string; to: string; kind: string; port: number; inputPort: number }[])
    .push({ from: 'back', to: 'each', kind: 'main', port: 0, inputPort: 0 });

  const run = await execute(wf, {}, EVENT, 'loop-c3', { concurrency: 3 });
  // The loop drains both its iterations BEFORE the sibling starts. Interleaved
  // ('sibling' landing between the two iterations) is the shape the guard exists
  // to prevent, and is what appears if `width` ignores the loop.
  assert.deepEqual(record, ['work:a', 'work:b', 'sibling'], 'the loop finishes before its wave-mate');
  assert.equal(run.outcomes['after'], 'ok');
});
