/**
 * `makeUpdateState` -- the serialized read-modify-write that typed nodes use for
 * every ledger and seen-set write. The point of these tests is the RACE: with a
 * whole-object state, two nodes that each read, change and write lose one update
 * unless something orders them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeUpdateState } from '../scripts/supervisor/automation-node-env.js';

/** A state whose read and write both yield, so unordered callers interleave. */
function slowState(initial = {}) {
  const box = { value: structuredClone(initial), reads: 0, writes: 0 };
  const yieldTick = () => new Promise((res) => setTimeout(res, 3));
  box.state = {
    read: async () => { box.reads++; await yieldTick(); return structuredClone(box.value); },
    write: async (v) => { await yieldTick(); box.writes++; box.value = structuredClone(v); },
  };
  return box;
}

test('two updates started together both survive; so do twenty', async () => {
  for (const n of [2, 20]) {
    const box = slowState({ keep: 'me' });
    const update = makeUpdateState(box.state);
    await Promise.all(Array.from({ length: n }, (_, i) => update((s) => ({ ...s, [`k${i}`]: i }))));
    assert.equal(box.value.keep, 'me');
    assert.equal(Object.keys(box.value).length, n + 1, `${n} concurrent updates, all present`);
  }
});

test('updates apply in the order they were started', async () => {
  const box = slowState({ log: [] });
  const update = makeUpdateState(box.state);
  await Promise.all(['a', 'b', 'c', 'd'].map((x) => update((s) => ({ ...s, log: [...s.log, x] }))));
  assert.deepEqual(box.value.log, ['a', 'b', 'c', 'd']);
});

test('the mutator sees the state as the previous update left it', async () => {
  const box = slowState({ n: 0 });
  const update = makeUpdateState(box.state);
  const seen = [];
  await Promise.all([1, 2, 3].map(() => update((s) => { seen.push(s.n); return { n: s.n + 1 }; })));
  assert.deepEqual(seen, [0, 1, 2]);
  assert.equal(box.value.n, 3);
});

test('returning undefined reads without writing, and resolves to the current state', async () => {
  const box = slowState({ a: 1 });
  const update = makeUpdateState(box.state);
  assert.deepEqual(await update(() => undefined), { a: 1 });
  assert.equal(box.writes, 0);
});

test('a mutator that throws writes nothing, rejects only its own caller, and the queue keeps moving', async () => {
  const box = slowState({ a: 1 });
  const update = makeUpdateState(box.state);
  const bad = update(() => { throw new Error('boom'); });
  const good = update((s) => ({ ...s, b: 2 }));
  await assert.rejects(bad, /boom/);
  assert.deepEqual(await good, { a: 1, b: 2 });
  assert.equal(box.writes, 1);
});

test('a failing write rejects that caller and later callers still run', async () => {
  const box = slowState({});
  let failNext = true;
  const state = {
    read: box.state.read,
    write: async (v) => { if (failNext) { failNext = false; throw new Error('disk full'); } return box.state.write(v); },
  };
  const update = makeUpdateState(state);
  const first = update(() => ({ x: 1 }));
  const second = update((s) => ({ ...s, y: 2 }));
  await assert.rejects(first, /disk full/);
  assert.deepEqual(await second, { y: 2 }, 'the failed write left no trace for the next reader');
});

test('an async mutator is awaited before the next update begins', async () => {
  const box = slowState({ log: [] });
  const update = makeUpdateState(box.state);
  await Promise.all([
    update(async (s) => { await new Promise((r) => setTimeout(r, 15)); return { log: [...s.log, 'slow'] }; }),
    update((s) => ({ log: [...s.log, 'fast'] })),
  ]);
  assert.deepEqual(box.value.log, ['slow', 'fast']);
});

test('a non-function mutator is refused at the call', () => {
  const update = makeUpdateState(slowState().state);
  assert.throws(() => update('nope'), /needs a mutator function/);
});

test('two runs get two queues: one run\'s slow update does not hold up the other', async () => {
  const a = slowState();
  const b = slowState();
  const updateA = makeUpdateState(a.state);
  const updateB = makeUpdateState(b.state);
  let releaseA;
  const gate = new Promise((res) => { releaseA = res; });
  const slowA = updateA(async () => { await gate; return { a: 1 }; });
  await updateB(() => ({ b: 1 }));
  assert.deepEqual(b.value, { b: 1 }, 'B finished while A was still waiting');
  releaseA();
  await slowA;
});
