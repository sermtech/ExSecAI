/**
 * `caps.llm` -- ONE MODEL TURN, not an agent session.
 *
 * The load-bearing tests here are `choose` and the ledger. Everything else is
 * plumbing.
 *
 * `choose` exists because one caller picks a GRAPH EDGE from the answer
 * (`ambient-watch.declared.ts:238-244`). A `choose` that could hand back the
 * model's prose would put an enum parser in every copy of that template, and a
 * parse miss there silently picks "stay quiet" or "wake the owner" -- a control
 * that exists and is wrong, which reads as safety. So the tests below assert the
 * REFUSAL, not just the happy path.
 *
 * The ledger test deliberately does NOT inject `bankCost`. It runs the real
 * `updateDailyCost(cost, memoryDir)` against a throwaway MEMORY dir and reads the
 * file back, because `updateDailyCost(cost)` -- one argument to a two-argument
 * function -- is exactly how every automation run's cost was silently dropped for
 * a month (`automation-task.js:356-370`). A test that counts calls to an injected
 * spy cannot see that mistake.
 *
 * NOTHING HERE MAKES A REAL MODEL CALL. Every backend is a scripted fake over the
 * same AgentBackend contract the real one implements.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { getDailyCost } from '../scripts/core/cost-tracking.js';
import {
  DEFAULT_LLM_BACKEND,
  DEFAULT_LLM_TIMEOUT_MS,
  createLlmRunner,
  makePiLlmBackend,
  sharedReleaseFor,
} from '../scripts/supervisor/automation-llm.js';
import { llmAction } from '../scripts/supervisor/automation-capabilities.js';

function tmpDir(t, prefix = 'auto-llm-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * `agent_end` is the contract's completion signal and both real backends emit it
 * after their final `turn_end`. `makeFakeBackend`'s default script stops at
 * `turn_end`, so a fake used verbatim would never finish.
 */
function withAgentEnd(script) {
  return (input) => {
    const events = script(input);
    return events.some((e) => e.type === 'agent_end') ? events : [...events, { type: 'agent_end' }];
  };
}

/**
 * A runner over scripted fake backends. `answers` is consumed one per turn, so a
 * `choose` retry gets a DIFFERENT answer than its first attempt -- which is the
 * only way to test that the retry is a second real call and not a re-read.
 */
function runnerWith(t, options = {}) {
  const { answers = ['ok'], cost = null, memoryDir, bankCost, backend } = options;
  const built = [];
  const backends = [];
  const logged = [];
  let turn = 0;

  const runner = createLlmRunner({
    backend,
    dataRoot: options.dataRoot ?? tmpDir(t, 'auto-llm-data-'),
    memoryDir,
    ...(bankCost ? { bankCost } : {}),
    log: (m) => logged.push(m),
    makeBackend: async (spec) => {
      built.push(spec);
      const b = options.makeBackend
        ? options.makeBackend(spec)
        : makeFakeBackend({
          script: withAgentEnd(() => {
            const text = answers[Math.min(turn, answers.length - 1)];
            turn += 1;
            return [{ type: 'turn_end', text, ...(cost === null ? {} : { cost }) }];
          }),
        });
      const dispose = b.dispose.bind(b);
      b.disposed = 0;
      b.dispose = async () => { b.disposed += 1; await dispose(); };
      backends.push(b);
      return b;
    },
  });
  return { runner, built, backends, logged };
}

// ---------------------------------------------------------------------------
// ask
// ---------------------------------------------------------------------------

test('ask returns the assistant\'s text', async (t) => {
  const { runner, backends } = runnerWith(t, { answers: ['Three emails need a reply.'] });
  const text = await runner.ask('Summarise these emails');
  assert.equal(text, 'Three emails need a reply.');
  assert.deepEqual(backends[0].prompts.map((p) => p.text), ['Summarise these emails']);
});

test('ask refuses an empty prompt before building anything', async (t) => {
  const { runner, built } = runnerWith(t);
  await assert.rejects(() => runner.ask(''), /non-empty prompt/);
  await assert.rejects(() => runner.ask(null), /non-empty prompt/);
  assert.deepEqual(built, [], 'nothing was constructed');
});

test('an empty answer FAILS the call rather than becoming empty text', async (t) => {
  // The same rule `vision-reader.js` keeps: a step downstream of this would
  // otherwise act confidently on a summary nobody wrote.
  const { runner } = runnerWith(t, { answers: ['   '] });
  await assert.rejects(() => runner.ask('go'), /returned no text/);
});

test('an error event fails the call', async (t) => {
  const { runner } = runnerWith(t, {
    makeBackend: () => makeFakeBackend({ script: () => [{ type: 'error', error: 'provider 429' }] }),
  });
  await assert.rejects(() => runner.ask('go'), /provider 429/);
});

test('the declared model and timeout reach the backend, and their defaults are the host\'s', async (t) => {
  const { runner, built } = runnerWith(t);
  await runner.ask('go');
  assert.equal(built[0].model, null, 'absent means the app\'s own default, resolved by the host');
  assert.equal(built[0].backend, DEFAULT_LLM_BACKEND);

  await runner.ask('go', { model: 'anthropic/claude-haiku-4-20250414' });
  assert.equal(built[1].model, 'anthropic/claude-haiku-4-20250414');
});

// ---------------------------------------------------------------------------
// choose -- the closed set is the capability's problem, not the template's
// ---------------------------------------------------------------------------

test('choose returns a member of choices, and the reason under it', async (t) => {
  const { runner } = runnerWith(t, { answers: ['act\nThe invoice is overdue by nine days.'] });
  const out = await runner.choose('Urgent?', ['quiet', 'act']);
  assert.equal(out.choice, 'act');
  assert.ok(['quiet', 'act'].includes(out.choice), 'drawn from the set, never invented');
  assert.equal(out.why, 'The invoice is overdue by nine days.');
});

test('choose reads a DECORATED answer -- a bullet, bold, a trailing period', async (t) => {
  // A model told to answer with one word routinely answers with one word inside
  // a list item. Refusing that would burn a retry on formatting.
  const { runner } = runnerWith(t, { answers: ['- **Quiet**.\nNothing is due today.'] });
  const out = await runner.choose('Urgent?', ['quiet', 'act']);
  assert.equal(out.choice, 'quiet', 'and it comes back in the CALLER\'S spelling');
});

test('choose NEVER returns the model\'s raw text as the choice -- it throws', async (t) => {
  // THE GUARD. Returning `{choice: 'It depends on...'}` would typecheck, satisfy
  // a caller that switches on it with a default arm, and take a branch nobody
  // chose.
  const { runner, backends } = runnerWith(t, {
    answers: ['It depends on how you look at it.', 'Honestly, either could be right.'],
  });
  await assert.rejects(
    () => runner.choose('Urgent?', ['quiet', 'act']),
    (err) => {
      assert.match(err.message, /quiet, act/, 'names the closed set');
      assert.match(err.message, /either could be right/, 'and quotes what came back');
      return true;
    },
  );
  assert.equal(backends.length, 2, 'it retried ONCE, then stopped -- a bounded retry');
});

test('choose retries with the rejected answer in hand, and a good second answer wins', async (t) => {
  const { runner, backends } = runnerWith(t, { answers: ['maybe', 'act\nbecause it is overdue'] });
  const out = await runner.choose('Urgent?', ['quiet', 'act']);
  assert.equal(out.choice, 'act');
  assert.equal(backends.length, 2);
  assert.match(backends[1].prompts[0].text, /maybe/, 'the second attempt names what was wrong with the first');
});

test('choose refuses a choice list that cannot decide anything', async (t) => {
  const { runner, built } = runnerWith(t);
  await assert.rejects(() => runner.choose('x', []), /at least two/);
  await assert.rejects(() => runner.choose('x', ['only']), /at least two/);
  await assert.rejects(() => runner.choose('x', ['A', 'a']), /indistinguishable/);
  await assert.rejects(() => runner.choose('x', ['a', 1]), /non-empty string/);
  assert.deepEqual(built, [], 'no model was asked a question with no answer');
});

test('every choice is printed for the model to copy', async (t) => {
  const { runner, backends } = runnerWith(t, { answers: ['act'] });
  await runner.choose('Urgent?', ['quiet', 'act', 'escalate']);
  const asked = backends[0].prompts[0].text;
  for (const c of ['quiet', 'act', 'escalate']) assert.match(asked, new RegExp(c));
  assert.match(asked, /Urgent\?/, 'and the caller\'s own question is still in there');
});

// ---------------------------------------------------------------------------
// The ledger -- two arguments, and a test that fails if the second is dropped
// ---------------------------------------------------------------------------

test('cost is banked through the REAL ledger, with memoryDir', async (t) => {
  // No `bankCost` injection on purpose: the defect this guards is the ARGUMENT,
  // and a spy cannot see it.
  const memoryDir = tmpDir(t, 'auto-llm-mem-');
  const { runner, logged } = runnerWith(t, { answers: ['done'], cost: 0.0125, memoryDir });

  await runner.ask('go');

  const ledger = getDailyCost(memoryDir);
  assert.equal(ledger.total_usd, 0.0125, 'the money reached the file the budget gate reads');
  assert.ok(fs.existsSync(path.join(memoryDir, 'daily_cost.json')));
  assert.deepEqual(logged.filter((m) => /cost not recorded/.test(m)), [], 'and nothing was swallowed');
});

test('a turn that reports no cost banks nothing', async (t) => {
  const memoryDir = tmpDir(t, 'auto-llm-free-');
  const { runner } = runnerWith(t, { answers: ['done'], memoryDir });
  await runner.ask('go');
  assert.equal(fs.existsSync(path.join(memoryDir, 'daily_cost.json')), false,
    'a zero deposit is noise in a ledger somebody reads');
});

test('a failed bank never fails the call, and says so out loud', async (t) => {
  const { runner, logged } = runnerWith(t, {
    answers: ['done'], cost: 1, bankCost: async () => { throw new Error('ledger locked'); },
  });
  assert.equal(await runner.ask('go'), 'done');
  assert.ok(logged.some((m) => /ledger locked/.test(m)), 'a log-only catch around a wrong call is invisible');
});

// ---------------------------------------------------------------------------
// Disposal and the timeout
// ---------------------------------------------------------------------------

test('the backend is disposed on the success path', async (t) => {
  const { runner, backends } = runnerWith(t, { answers: ['done'] });
  await runner.ask('go');
  assert.equal(backends[0].disposed, 1);
});

test('the backend is disposed on the failure path', async (t) => {
  const { runner, backends } = runnerWith(t, {
    makeBackend: () => makeFakeBackend({ script: () => [{ type: 'error', error: 'boom' }] }),
  });
  await assert.rejects(() => runner.ask('go'), /boom/);
  assert.equal(backends[0].disposed, 1);
});

test('a call that exceeds its timeout ABORTS, disposes and fails loudly', async (t) => {
  // A timeout that only frees the caller leaves the model call running and
  // billing. `vision-reader.js:115-128` is the shape: cancel, then reject.
  const { runner, backends } = runnerWith(t, { makeBackend: hangingBackend });
  await assert.rejects(
    () => runner.ask('go', { timeoutMs: 30 }),
    /timed out after 30ms/,
  );
  assert.equal(backends[0].aborted, true, 'the call was stopped, not merely abandoned');
  assert.equal(backends[0].disposed, 1, 'and the session was let go');
});

test('a timeout NEVER returns empty text', async (t) => {
  const { runner } = runnerWith(t, { makeBackend: hangingBackend });
  let returned = 'NOT THROWN';
  try {
    returned = await runner.ask('go', { timeoutMs: 30 });
  } catch (err) {
    returned = null;
    assert.match(err.message, /timed out/);
  }
  assert.equal(returned, null, 'a timeout that answered "" would read as a model with nothing to say');
});

test('a session that hangs while STARTING is still bounded', async (t) => {
  // The timer is armed before the session is built, because building one loads a
  // model and can hang on its own.
  const { runner, backends } = runnerWith(t, { makeBackend: () => hangingBackend({ hangOnStart: true }) });
  await assert.rejects(() => runner.ask('go', { timeoutMs: 30 }), /timed out after 30ms/);
  assert.equal(backends[0].disposed, 1);
});

test('the default timeout is GENEROUS -- local models are slow (owner ruling 2026-09-26)', () => {
  // It was 90s, and a real priority-inbox preview died on it at `compose`: one
  // drafting turn through the hub took longer, then passed on the rerun. The
  // owner's ruling is that local models are always slow and get plenty of time.
  assert.ok(DEFAULT_LLM_TIMEOUT_MS >= 10 * 60_000, `${DEFAULT_LLM_TIMEOUT_MS}ms would cut off a slow local model`);
});

/** A backend whose prompt (or start) never settles until it is aborted. */
function hangingBackend(options = {}) {
  const hangOnStart = options?.hangOnStart === true;
  let release;
  return {
    name: 'pi',
    capabilities: { images: false, toolStreaming: false, nativeResume: false },
    aborted: false,
    // `disposed` is counted by `runnerWith`'s wrapper, not here -- incrementing
    // in both places made this fixture report two disposals for one call.
    async getOrCreateSession() {
      if (!hangOnStart) return;
      return new Promise((_, reject) => { release = reject; });
    },
    prompt() { return new Promise((_, reject) => { release = reject; }); },
    subscribe() { return () => {}; },
    abort() { this.aborted = true; release?.(new Error('aborted by the host')); },
    async setModel() {},
    getMessageHistory() { return []; },
    seedTranscript() {},
    async resume() {},
    async dispose() {},
  };
}

// ---------------------------------------------------------------------------
// The declaration -- `llm:<backend>`, enforced like every other action
// ---------------------------------------------------------------------------

test('llmAction names the BACKEND, mirroring agent:<harness>', () => {
  assert.equal(llmAction('pi'), 'llm:pi');
  assert.equal(llmAction('claude-code'), 'llm:claude-code');
});

test('an UNDECLARED llm backend never reaches a backend, and says what to add', async (t) => {
  const { createAutomationCapabilities } = await import('../scripts/supervisor/automation-capabilities.js');
  const built = [];
  const caps = createAutomationCapabilities({
    codeRoot: 'E:/code',
    dataRoot: tmpDir(t, 'auto-llm-cap-data-'),
    configDir: tmpDir(t, 'auto-llm-cap-cfg-'),
    stableDir: tmpDir(t, 'auto-llm-cap-stable-'),
    runDir: tmpDir(t, 'auto-llm-cap-run-'),
    memoryDir: tmpDir(t, 'auto-llm-cap-mem-'),
    account: null,
    declared: new Set(['state']),
    automationId: 'demo',
    makeLlmBackend: async (spec) => {
      built.push(spec);
      return makeFakeBackend({ script: withAgentEnd(() => [{ type: 'turn_end', text: 'hi' }]) });
    },
  });

  await assert.rejects(
    () => caps.llm.ask('summarise'),
    /performed "llm:pi", which it does not declare[\s\S]*Add it to `uses`/,
  );
  await assert.rejects(() => caps.llm.choose('pick', ['a', 'b']), /performed "llm:pi", which it does not declare/);
  assert.deepEqual(built, [], 'no session was created for an undeclared call');
});

// ---------------------------------------------------------------------------
// Backend CONSTRUCTION -- the seam every makeBackend injection skips over
// ---------------------------------------------------------------------------

/**
 * The real pi backend with its collaborators injected, the same arrangement
 * `test/automation-agent.test.js` uses for `makePiBackend` and for the same
 * reason: every test above hands the runner a whole fake backend, so none of
 * them reaches the code that builds a session -- which is exactly where rule 1
 * lives. No model is created and nothing is loaded from disk.
 */
function piSpies(options = {}) {
  const calls = { bootstrapped: [], disposed: [], released: 0 };
  const handlers = new Set();
  const session = {
    subscribe(h) { handlers.add(h); return () => handlers.delete(h); },
    async prompt() {},
    abort() { calls.aborted = true; },
    getSessionStats: () => ({ cost: options.cost ?? 0 }),
  };
  return {
    calls,
    session,
    emit: (event) => { for (const h of [...handlers]) h(event); },
    handlers,
    deps: {
      bootstrapAgentSession: async (root, opts) => {
        calls.bootstrapped.push({ root, opts });
        return { session };
      },
      disposeAgentSession: async (s) => { calls.disposed.push(s); },
      releaseShared: async () => { calls.released += 1; },
    },
  };
}

test('pi: BOTH switches reach the session -- tools AND sharedTools', async () => {
  // RULE 1, and `tools: []` alone passes a test that only checks `tools`.
  // `agent-bootstrap.js` spreads the shared WRITERS (memory_write, create_task)
  // in separately, so a summariser built with half this rule was handed a
  // meeting transcript and wrote into the owner's ledger from it.
  const { calls, deps } = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, deps);
  await b.getOrCreateSession();

  assert.deepEqual(calls.bootstrapped[0].opts.tools, [], 'no built-in coding tools');
  assert.equal(calls.bootstrapped[0].opts.sharedTools, false, 'and no memory/task writers either');
  assert.equal(calls.bootstrapped[0].root, 'E:/data',
    'the DATA root, because Tier 2 of the model cascade is <root>/CONFIG/advanced-settings.json');
});

test('pi: the declared model goes in as resolveDefaultModel\'s Tier 1, not a local cascade', async () => {
  const { calls, deps } = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: 'anthropic/haiku' }, deps);
  await b.getOrCreateSession();
  assert.equal(calls.bootstrapped[0].opts.modelSpec, 'anthropic/haiku');

  const bare = piSpies();
  const b2 = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, bare.deps);
  await b2.getOrCreateSession();
  assert.equal(bare.calls.bootstrapped[0].opts.modelSpec, null,
    'null means the app default -- resolved in agent-bootstrap, never re-derived here');
});

test('pi: the session is built ONCE however many times it is asked for', async () => {
  const { calls, deps } = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, deps);
  await b.getOrCreateSession();
  await b.getOrCreateSession();
  await b.prompt({ text: 'hi' });
  assert.equal(calls.bootstrapped.length, 1);
});

test('pi: a turn_end carries the DELTA of a cumulative session total', async () => {
  // `getSessionStats()` is cumulative, so banking it verbatim on a second turn
  // would bank the first one over again.
  let total = 0;
  const spies = piSpies();
  spies.session.getSessionStats = () => ({ cost: total });
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, spies.deps);
  const seen = [];
  b.subscribe((e) => seen.push(e));
  await b.getOrCreateSession();

  total = 0.10;
  spies.emit({ type: 'turn_end', message: { content: [{ type: 'text', text: 'one' }] } });
  total = 0.25;
  spies.emit({ type: 'turn_end', message: { content: [{ type: 'text', text: 'two' }] } });

  assert.deepEqual(seen.map((e) => e.cost), [0.10, 0.15]);
  assert.deepEqual(seen.map((e) => e.text), ['one', 'two']);
});

test('pi: a provider error NAMES ITSELF rather than arriving as empty text', async () => {
  // `vision-reader.js:179-181` records the cost of the alternative: reporting
  // "empty description" sent the next debugger after the image pipeline when the
  // real cause was an upstream 429 the SDK had already retried three times.
  const spies = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, spies.deps);
  const seen = [];
  b.subscribe((e) => seen.push(e));
  await b.getOrCreateSession();

  spies.emit({ type: 'turn_end', message: { stopReason: 'error', errorMessage: 'Upstream HTTP 429' } });
  assert.deepEqual(seen, [{ type: 'error', error: 'Upstream HTTP 429' }]);
});

test('pi: dispose goes through disposeAgentSession AND releases the shared singletons', async () => {
  // A bare `session.dispose()` skips `session_shutdown` and leaves extension
  // timers pinning the event loop -- and `bootstrapAgentSession` additionally
  // starts a chokidar watcher with `persistent: true` that only the dashboard
  // ever shut down. A supervisor that never exits means `trigger-daemon.js`
  // never clears `isRunning`, so the task can never fire again.
  const { calls, deps, session, handlers } = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, deps);
  await b.getOrCreateSession();
  assert.equal(handlers.size, 1);

  await b.dispose();

  assert.deepEqual(calls.disposed, [session]);
  assert.equal(calls.released, 1, 'and the shared memory index the bootstrap started');
  assert.equal(handlers.size, 0, 'unsubscribed from the session');
});

test('pi: dispose still releases the shared singletons when no session was built', async () => {
  // A timeout can fire while `bootstrapAgentSession` is still running, and the
  // watcher may already be up by then.
  const { calls, deps } = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, deps);
  await b.dispose();
  assert.deepEqual(calls.disposed, []);
  assert.equal(calls.released, 1);
});

test('pi: a one-shot turn asks for NO memory context', async () => {
  // The insight block is on by default for any context not listed in settings,
  // so without this switch every chat title ran a memory search -- and that
  // search is what started the dashboard's memory host (2026-11-08).
  const { calls, deps } = piSpies();
  const b = makePiLlmBackend({ dataRoot: 'E:/data', model: null }, deps);
  await b.getOrCreateSession();
  assert.equal(calls.bootstrapped[0].opts.memoryContext, false);
});

test('sharedReleaseFor: the dashboard never shuts down its own memory host', async () => {
  // The chat titler runs this runner INSIDE the dashboard. Shutting the shared
  // index down there killed the memory host after every title, and the next chat
  // turn paid a cold start: "graphSearch exceeded 3000ms" (2026-11-08).
  let shutdowns = 0;
  const shutdown = async () => { shutdowns += 1; };
  await sharedReleaseFor('writer-host', shutdown)();
  assert.equal(shutdowns, 0, 'writer-host keeps the shared index');
  await sharedReleaseFor('reader', shutdown)();
  assert.equal(shutdowns, 1, 'a supervisor still releases it, so it can exit');
});

test('a DECLARED llm backend runs', async (t) => {
  const { createAutomationCapabilities } = await import('../scripts/supervisor/automation-capabilities.js');
  const built = [];
  const caps = createAutomationCapabilities({
    codeRoot: 'E:/code',
    dataRoot: tmpDir(t, 'auto-llm-ok-data-'),
    configDir: tmpDir(t, 'auto-llm-ok-cfg-'),
    stableDir: tmpDir(t, 'auto-llm-ok-stable-'),
    runDir: tmpDir(t, 'auto-llm-ok-run-'),
    memoryDir: tmpDir(t, 'auto-llm-ok-mem-'),
    account: null,
    declared: new Set(['llm:pi']),
    automationId: 'demo',
    makeLlmBackend: async (spec) => {
      built.push(spec);
      return makeFakeBackend({ script: withAgentEnd(() => [{ type: 'turn_end', text: 'a short summary' }]) });
    },
  });

  assert.equal(await caps.llm.ask('summarise'), 'a short summary');
  assert.equal(built.length, 1);
  assert.equal(built[0].backend, 'pi');
});
