/**
 * The first automation that uses the graph for what a graph is FOR, tested with
 * no network.
 *
 * `test/manual/live-automation-google.mjs` runs this same graph against a real
 * Google account, and that is the proof that the capability works. This file is
 * the proof that the WIRING keeps working -- it injects the capability, so it
 * runs in `npm test` on any machine, in milliseconds, forever.
 *
 * Writing only the live script would have repeated the defect this project keeps
 * finding: a capability that exists and that nothing automated ever exercises.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { execute } from '../src/run/execute.ts';
import type { Workflow } from '../src/graph/authoring.ts';
import definition from '../src/automations/morning-readiness.declared.ts';

const ACCOUNT = 'someone@example.com';
const VALID = { data: { email: ACCOUNT, status: 'valid', scopes: ['a', 'b'] } };

const event = (id: string) => ({ id, at: '2026-09-09T00:00:00.000Z', payload: null });

function sink() {
  const written = new Map<string, string>();
  const refused: string[] = [];
  const fn = async (key: string, summary: string) => {
    if (written.has(key)) { refused.push(key); return; }
    written.set(key, summary);
  };
  return { written, refused, fn };
}

/**
 * One built graph, with its capabilities closed over.
 *
 * `build` is called PER TEST, which is the contract this file guards: the
 * capabilities are arguments, so no test can leak a Google client into the next
 * one, and nothing in the module holds state between runs. The `calls` array is
 * how a test asserts a capability was NOT reached.
 */
function buildWith(handler: (cmd: string) => unknown, s: { fn: (k: string, v: string) => Promise<void> }) {
  const calls: string[] = [];
  const automation: Workflow = definition.build({
    ...unusedCaps,
    account: ACCOUNT,
    sink: s.fn,
    google: async (cmd) => { calls.push(cmd); return handler(cmd); },
  });
  return { automation, calls };
}

/**
 * The capabilities this automation does NOT declare, as throwing stubs.
 *
 * `AutomationCapabilities` is a closed interface, so a build call has to supply
 * every member. Making the unused ones throw rather than no-op keeps the test
 * honest: if `morning-readiness` ever grows a notify, this file fails instead of
 * quietly passing over a send it never asserted.
 */
const unusedCaps = {
  notify: async () => { throw new Error('morning-readiness does not notify'); },
  state: {
    read: async () => { throw new Error('morning-readiness keeps no state'); },
    write: async () => { throw new Error('morning-readiness keeps no state'); },
  },
  file: {
    read: async () => { throw new Error('morning-readiness reads no file'); },
    write: async () => { throw new Error('morning-readiness writes no file'); },
    list: async () => { throw new Error('morning-readiness reads no file'); },
  },
  agent: async () => { throw new Error('morning-readiness runs no agent'); },
  table: {
    read: async () => { throw new Error('table not expected'); },
    lookup: async () => { throw new Error('table not expected'); },
    append: async () => { throw new Error('table not expected'); },
    upsert: async () => { throw new Error('table not expected'); },
  },
  publish: async () => { throw new Error('publish not expected'); },
  http: { request: async () => { throw new Error('http not expected'); } },
  ask: async () => { throw new Error('ask not expected'); },
  llm: {
    ask: async () => { throw new Error('morning-readiness asks no model'); },
    choose: async () => { throw new Error('morning-readiness asks no model'); },
  },
};

const twoEvents = { data: { events: [{ id: 1 }, { id: 2 }] } };

test('a missing account is refused at BUILD time, before any node runs', () => {
  // The whole reason capabilities are arguments. Under the old module-level
  // `bindAccount`, an unset account was the empty string, `auth-status --email ""`
  // failed inside a step body, the `error` edge caught it, and the run reported a
  // degraded but SUCCESSFUL morning report. Here nothing runs at all.
  assert.throws(
    () => definition.build({ ...unusedCaps, account: null, sink: async () => {}, google: async () => ({}) }),
    /Automation Account/,
  );
});

test('the happy path takes port 0 and BLOCKS the other side', async () => {
  const s = sink();
  const { automation, calls } = buildWith((cmd) => (cmd === 'auth-status' ? VALID : twoEvents), s);

  const run = await execute(automation, {}, event('t1'), 'run-1');

  assert.deepEqual(calls, ['auth-status', 'calendar-list']);
  assert.equal(run.outcomes['agenda'], 'ok');
  // BLOCKED, not skipped: nothing reached it. Nobody decided it should not run.
  assert.equal(run.outcomes['reauth-needed'], 'blocked');
  assert.equal(run.outcomes['agenda-unavailable'], 'blocked', 'no failure, so no error edge fired');
  assert.equal([...s.written.values()][0], `account ${ACCOUNT}: valid; 2 event(s) on the calendar today`);
});

test('an expired account takes port 1, and the calendar is never called', async () => {
  const s = sink();
  const { automation, calls } = buildWith((cmd) => {
    if (cmd === 'auth-status') return { data: { email: ACCOUNT, status: 'expired', scopes: [] } };
    throw new Error('the calendar must not be reached on the reauth path');
  }, s);

  const run = await execute(automation, {}, event('t2'), 'run-2');

  assert.deepEqual(calls, ['auth-status'], 'the branch stopped the work, not an if inside a body');
  assert.equal(run.outcomes['reauth-needed'], 'ok');
  assert.equal(run.outcomes['agenda'], 'blocked');
  assert.match([...s.written.values()][0]!, /needs re-authorising/);
});

test('a failing capability is routed down the ERROR EDGE and the run completes', async () => {
  // The plan's own example: "a single failing account must never abort" is an
  // `error` edge rather than a sentence asking a model to carry on.
  const s = sink();
  const { automation } = buildWith((cmd) => {
    if (cmd === 'auth-status') return VALID;
    throw new Error('Calendar API is down');
  }, s);

  const run = await execute(automation, {}, event('t3'), 'run-3');

  assert.equal(run.outcomes['agenda'], 'failed');
  assert.equal(run.outcomes['agenda-unavailable'], 'ok', 'the handler ran');
  assert.equal(run.outcomes['summary'], 'ok', 'and the run still finished');
  assert.match([...s.written.values()][0]!, /calendar UNAVAILABLE: Calendar API is down/);
});

test('the idempotency key comes from the TRIGGER, so a re-run writes nothing new', async () => {
  const s = sink();
  const { automation } = buildWith((cmd) => (cmd === 'auth-status' ? VALID : twoEvents), s);

  await execute(automation, {}, event('same-trigger'), 'run-A');
  await execute(automation, {}, event('same-trigger'), 'run-B-DIFFERENT');

  assert.equal(s.written.size, 1, 'one write for one trigger, across two runs');
  assert.deepEqual(s.refused, [...s.written.keys()], 'the second attempt was refused by key');
});

test('a DIFFERENT trigger writes its own summary', async () => {
  // The other half of the key rule: it must not deduplicate genuinely new work.
  const s = sink();
  const { automation } = buildWith((cmd) => (cmd === 'auth-status' ? VALID : twoEvents), s);

  await execute(automation, {}, event('trigger-1'), 'run-1');
  await execute(automation, {}, event('trigger-2'), 'run-2');

  assert.equal(s.written.size, 2);
  assert.equal(s.refused.length, 0);
});

test('a body that reads a NON-ADJACENT node fails loudly rather than guessing', async () => {
  // The defect the live run found in this file's first draft: `Ctx.inputs`
  // carries DIRECT predecessors only, so reaching two hops upstream yields
  // `undefined` -- and a `?? 'unknown'` fallback turned that into a confident,
  // wrong summary that read perfectly well. `requireInput` is why it now stops.
  const s = sink();
  const { automation } = buildWith(
    (cmd) => (cmd === 'auth-status' ? { data: { email: ACCOUNT, scopes: [] } } : twoEvents), s);

  await assert.rejects(
    () => execute(automation, {}, event('t4'), 'run-4'),
    /auth-status returned no status field/,
  );
  assert.equal(s.written.size, 0, 'nothing was reported for a run that could not decide');
});
