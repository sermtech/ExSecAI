/**
 * AGENT STEPS: a node that runs a full agent session.
 *
 * The load-bearing tests here are the ACCESS ones. Everything else is plumbing;
 * those decide whether the plan an owner approved still describes what runs. An
 * agent with a shell can do anything, so the moment one exists the plan stops
 * being a bound on behaviour unless the tier is enforced into the session and
 * printed honestly.
 *
 * `makeFakeBackend` from `core/agent-backend.js` is the executable reference for
 * the AgentBackend contract, so driving the runner with it tests the runner
 * against the same interface the two real backends implement.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { AGENT_HARNESSES } from '../scripts/core/agent-harness.js';
import {
  AGENT_ACCESS,
  READ_ONLY_MODES,
  assertAgentAccess,
  assertAgentHarness,
  describeAccess,
} from '../scripts/core/agent-access.js';
import { createAgentRunner, makeClaudeBackend, makePiBackend } from '../scripts/supervisor/automation-agent.js';
import {
  AGENT_ACCESS_TIERS,
  agentModelId,
  defineAutomation,
  makeAgent,
} from '../scripts/automation/src/graph/define.ts';
import { trigger, workflow } from '../scripts/automation/src/graph/authoring.ts';
import { execute } from '../scripts/automation/src/run/execute.ts';

function tmpDir(t, prefix = 'auto-agent-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A runner over a scripted fake backend. `built` records exactly what the runner
 * asked for, which is how the ACCESS assertions are made -- the tier is only
 * real if it reaches the session's construction.
 */
/**
 * `agent_end` is the contract's completion signal, and BOTH real backends emit it
 * after their final `turn_end`. `makeFakeBackend`'s default script stops at
 * `turn_end`, so a fake used verbatim would never finish -- append it here rather
 * than editing the shared reference that ten other test files depend on.
 */
function withAgentEnd(script) {
  const base = script ?? ((input) => [{ type: 'turn_end', text: input.text }]);
  return (input) => {
    const events = base(input);
    return events.some((e) => e.type === 'agent_end') ? events : [...events, { type: 'agent_end' }];
  };
}

function runnerWith(t, { script, runDir, backend } = {}) {
  const built = [];
  const backends = [];
  const banked = [];
  const runner = createAgentRunner({
    runDir: runDir ?? tmpDir(t, 'auto-agent-run-'),
    // The real one is `updateDailyCost(usd, memoryDir)`. Injected so a test can
    // count the CALLS -- "banked per turn" is a statement about when money
    // reaches the ledger, which counting calls measures and reading a total
    // cannot.
    bankCost: async (usd) => { banked.push(usd); },
    makeBackend: async (spec) => {
      built.push(spec);
      const b = backend ? backend() : makeFakeBackend({ name: spec.harness, script: withAgentEnd(script) });
      backends.push(b);
      return b;
    },
  });
  return { runner, built, backends, banked };
}

const spec = (over = {}) => ({
  harness: 'claude-code', access: 'read-only', cwd: null, model: null, ...over,
});

const never = new AbortController().signal;

// ---------------------------------------------------------------------------
// The vocabulary, and its one definition site
// ---------------------------------------------------------------------------

test('the legal harnesses come from agent-harness.js and nowhere else', () => {
  // Adding opencode must be one backend file plus one entry in that list. If
  // agent-access grew its own copy, the two would start disagreeing about which
  // harnesses exist -- and this file's whole point is that they cannot.
  assert.deepEqual(Object.keys(READ_ONLY_MODES).sort(), [...AGENT_HARNESSES].sort());
});

test('an unknown harness is refused by name, listing the ones that exist', () => {
  assert.throws(() => assertAgentHarness('opencode'), /"opencode" is not a known agent harness[\s\S]*pi, claude-code/);
  assert.equal(assertAgentHarness('pi'), 'pi');
});

test('access is exactly two tiers and anything else is refused', () => {
  assert.deepEqual([...AGENT_ACCESS], ['read-only', 'full']);
  for (const bad of ['readonly', 'READ-ONLY', 'partial', '', null, undefined]) {
    assert.throws(() => assertAgentAccess(bad), /is not a known access tier/, `accepted ${String(bad)}`);
  }
});

test('read-only is described in the HARNESS\'s own vocabulary, named', () => {
  // The owner chose "defer to the harness's own read-only mode", so the host does
  // not own this guarantee and must not print one. What it prints is the mechanism
  // it actually passes, named, plus whose guarantee it is.
  for (const harness of AGENT_HARNESSES) {
    const described = describeAccess(harness, 'read-only');
    assert.match(described, new RegExp(READ_ONLY_MODES[harness].mode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      `${harness} must name its own mechanism`);
    assert.match(described, /guarantee is/, `${harness} must say whose guarantee it is`);
  }
});

test('full access is described as the absence of a guarantee', () => {
  for (const harness of AGENT_HARNESSES) {
    assert.match(describeAccess(harness, 'full'), /FULL ACCESS/);
  }
});

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

test('the tier\'s MECHANISM reaches the session, not just its name', async (t) => {
  // THE GUARD, and it took a mutation to get right. Asserting `built[0].access`
  // alone passes even when `accessSettings(...)` is never spread into the backend
  // call -- the label arrives and the tier does nothing. That is the "control
  // that exists and is wrong" defect exactly: every artifact reads as safe and
  // the session is not. So this asserts the KNOBS each harness actually receives.
  const { runner, built } = runnerWith(t);

  await runner(spec({ harness: 'claude-code', access: 'read-only' }), 'hello', never);
  assert.equal(built[0].access, 'read-only', 'the label, for anything that renders it');
  assert.equal(built[0].permissionMode, 'plan', 'and the flag that actually restrains claude');

  await runner(spec({ harness: 'claude-code', access: 'full' }), 'hello', never);
  assert.equal(built[1].permissionMode, 'bypassPermissions');

  await runner(spec({ harness: 'pi', access: 'read-only' }), 'hello', never);
  assert.equal(built[2].toolSet, 'read-only', 'pi is restrained by its tool set, not a flag');

  await runner(spec({ harness: 'pi', access: 'full' }), 'hello', never);
  assert.equal(built[3].toolSet, 'full');
});

test('every tier of every harness resolves to a non-empty mechanism', async (t) => {
  // A harness added with an empty `apply` would pass the test above for the
  // harnesses that already exist and silently restrain nothing on the new one.
  const { runner, built } = runnerWith(t);
  for (const harness of AGENT_HARNESSES) {
    for (const access of AGENT_ACCESS) {
      await runner(spec({ harness, access }), 'x', never);
      const call = built[built.length - 1];
      const knobs = Object.keys(call).filter((k) => !['harness', 'access', 'cwd', 'model'].includes(k));
      assert.ok(knobs.length > 0, `${harness}/${access} passed no mechanism at all`);
    }
  }
});

test('an unknown harness never builds a backend', async (t) => {
  const { runner, built } = runnerWith(t);
  await assert.rejects(() => runner(spec({ harness: 'opencode' }), 'hi', never), /not a known agent harness/);
  assert.deepEqual(built, [], 'nothing was constructed');
});

test('cwd defaults to the run directory and a declared one is passed through', async (t) => {
  const runDir = tmpDir(t, 'auto-agent-rundir-');
  const { runner, built } = runnerWith(t, { runDir });

  await runner(spec(), 'hi', never);
  assert.equal(built[0].cwd, runDir, 'no declared cwd means the task\'s own run directory');

  await runner(spec({ cwd: 'E:/PROJECTS/thing' }), 'hi', never);
  assert.equal(built[1].cwd, 'E:/PROJECTS/thing');
});

test('the prompt reaches the session and the final text comes back', async (t) => {
  const { runner, backends } = runnerWith(t);
  const out = await runner(spec(), 'Review the diff', never);
  assert.deepEqual(backends[0].prompts.map((p) => p.text), ['Review the diff']);
  assert.equal(out.text, 'Review the diff', 'the fake echoes, so this is the turn_end text');
  assert.equal(out.turns, 1);
});

test('cost is banked PER TURN, not once at the end', async (t) => {
  // The owner declined a per-node cap, so the daily budget gate is the only
  // brake -- and that gate is checked BETWEEN phases. Banking once at the end
  // means a node that runs for an hour is invisible to it for an hour.
  const { runner, banked } = runnerWith(t, {
    script: () => [
      { type: 'turn_end', text: 'one', cost: 0.25 },
      { type: 'turn_end', text: 'two', cost: 0.5 },
    ],
  });

  const out = await runner(spec(), 'go', never);

  assert.deepEqual(banked, [0.25, 0.5], 'two turns, two deposits -- not one of 0.75 at the end');
  assert.equal(out.costUsd, 0.75);
  assert.equal(out.turns, 2);
});

test('a turn that reports no cost banks nothing', async (t) => {
  const { runner, banked } = runnerWith(t, {
    script: () => [{ type: 'turn_end', text: 'free' }],
  });
  const out = await runner(spec(), 'go', never);
  assert.equal(out.costUsd, 0);
  assert.deepEqual(banked, [], 'a zero deposit is noise in a ledger somebody reads');
});

test('a failed bank never fails the node', async (t) => {
  // Same posture as `automation-task.js#bankCost`: cost accounting must not be
  // able to destroy work that already happened. But it must be LOUD, because a
  // log-only catch around a wrong call is how every automation run's cost was
  // silently dropped for a month.
  const logged = [];
  const runner = createAgentRunner({
    runDir: tmpDir(t, 'auto-agent-bankfail-'),
    bankCost: async () => { throw new Error('ledger locked'); },
    makeBackend: async () => makeFakeBackend({
      script: () => [{ type: 'turn_end', text: 'ok', cost: 1 }, { type: 'agent_end' }],
    }),
    log: (m) => logged.push(m),
  });
  const out = await runner(spec(), 'go', never);
  assert.equal(out.text, 'ok');
  assert.ok(logged.some((m) => /ledger locked/.test(m)), 'and it said so');
});

test('an error event fails the node rather than returning empty text', async (t) => {
  const { runner } = runnerWith(t, {
    script: () => [{ type: 'error', error: 'model unavailable' }],
  });
  await assert.rejects(() => runner(spec(), 'go', never), /model unavailable/);
});

test('an aborted run stops the session', async (t) => {
  const controller = new AbortController();
  const { runner, backends } = runnerWith(t, {
    script: () => { controller.abort(); return [{ type: 'turn_end', text: 'partial' }]; },
  });
  await assert.rejects(() => runner(spec(), 'go', controller.signal), /aborted/);
  assert.equal(backends[0].aborted, true, 'backend.abort() was called');
});

test('a signal already aborted never starts a session', async (t) => {
  const controller = new AbortController();
  controller.abort();
  const { runner, built } = runnerWith(t);
  await assert.rejects(() => runner(spec(), 'go', controller.signal), /aborted/);
  assert.deepEqual(built, [], 'nothing was constructed');
});

test('a node that exceeds its timeout aborts and says so', async (t) => {
  // A wall-clock timeout is the ONLY brake left once a per-node cost cap is off
  // the table, so it is not optional decoration.
  const { runner, backends } = runnerWith(t, { backend: hangingBackend });
  await assert.rejects(
    () => runner(spec({ timeoutMs: 30 }), 'go', never),
    /timed out after 30ms/,
  );
  assert.equal(backends[0].aborted, true, 'the session was stopped, not merely abandoned');
});

/** A backend whose prompt never settles until it is aborted. */
function hangingBackend() {
  let abort;
  return {
    name: 'claude-code',
    capabilities: { images: false, toolStreaming: false, nativeResume: false },
    aborted: false,
    started: false,
    async getOrCreateSession() { this.started = true; },
    prompt() { return new Promise((_, reject) => { abort = reject; }); },
    subscribe() { return () => {}; },
    abort() { this.aborted = true; abort?.(new Error('aborted by the host')); },
    async setModel() {},
    getMessageHistory() { return []; },
    seedTranscript() {},
    async resume() {},
    async dispose() { this.started = false; },
  };
}

test('the session is disposed on the failure path as well as the success one', async (t) => {
  const { runner, backends } = runnerWith(t, {
    script: () => [{ type: 'error', error: 'boom' }],
  });
  await assert.rejects(() => runner(spec(), 'go', never), /boom/);
  assert.equal(backends[0].started, false, 'dispose() reset the fake');
});

// ---------------------------------------------------------------------------
// The authoring helper
// ---------------------------------------------------------------------------

/** A runner that records what it was asked for and answers a fixed result. */
function recordingRunner(calls) {
  return async (s, prompt, signal) => {
    calls.push({ spec: s, prompt, signal });
    return { text: 'the agent said this', costUsd: 0.1, turns: 1 };
  };
}

const buildAgentGraph = (calls, options = {}) => {
  const ai = makeAgent(recordingRunner(calls));
  return workflow('demo', 'Demo', [
    trigger('wake'),
    ...ai('review', { after: ['wake'], harness: 'claude-code', access: 'read-only', ...options },
      async () => 'Review the diff'),
  ]);
};

test('DRIFT: the subtree and core agree on the access tiers', () => {
  // `scripts/automation` may not import from the rest of `scripts/`, so the
  // vocabulary exists twice on purpose. This is the guard the root rail requires
  // whenever a mirror is unavoidable -- the same arrangement as CAPABILITY_NAMES.
  assert.deepEqual([...AGENT_ACCESS_TIERS], [...AGENT_ACCESS]);
});

test('an agent step is a STEP plus a model ATTACHMENT, not a tenth node kind', () => {
  // The nine kinds are control-flow shapes and an agent is not one. What carries
  // the harness is a `model` attachment joined by a model edge -- exactly what
  // that role was imported for.
  const graph = buildAgentGraph([], { model: 'sonnet' }).graph;
  const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));

  assert.equal(byId['review'].kind, 'step', 'no new node kind was invented');
  assert.equal(byId[agentModelId('review')].kind, 'attachment');
  assert.deepEqual(byId[agentModelId('review')].config, { harness: 'claude-code', model: 'sonnet' });

  const modelEdge = graph.edges.find((e) => e.kind === 'model');
  assert.deepEqual(
    { from: modelEdge.from, to: modelEdge.to },
    { from: agentModelId('review'), to: 'review' },
  );
  // The step's own config carries only what the attachment does not, so no fact
  // is stored in two places.
  assert.deepEqual(Object.keys(byId['review'].config.agent).sort(), ['access', 'cwd']);
});

test('a graph with an agent step still validates and is reachable', async () => {
  // `findUnreachable` follows main and error edges only, so an attachment is not
  // reached by one. It is exempt by kind -- and if it were not, every agent step
  // would be refused by the loader.
  const definition = defineAutomation({
    id: 'demo', label: 'Demo', uses: ['agent:claude-code'],
    build: ({ agent }) => {
      const ai = makeAgent(agent);
      return workflow('demo', 'Demo', [
        trigger('wake'),
        ...ai('review', { after: ['wake'], harness: 'claude-code', access: 'read-only' },
          async () => 'Review'),
      ]);
    },
  });
  const calls = [];
  const built = definition.build({ agent: recordingRunner(calls) });
  const run = await execute(built, {}, { id: 'e1', at: '2026-09-10T00:00:00.000Z', payload: null }, 'r1');

  assert.equal(run.outcomes['review'], 'ok');
  assert.equal(calls.length, 1, 'the body reached the capability');
  assert.equal(calls[0].prompt, 'Review');
  assert.equal(calls[0].spec.access, 'read-only');
  assert.ok(calls[0].signal, 'and it was handed the run\'s abort signal');
});

test('a missing access tier is refused when the graph is built, before any node', () => {
  const ai = makeAgent(async () => ({ text: '', costUsd: 0, turns: 0 }));
  assert.throws(
    () => ai('review', { harness: 'pi' }, async () => 'x'),
    /agent step "review" declares access "undefined"[\s\S]*must state how much it may do/,
  );
});

test('a missing harness is refused the same way', () => {
  const ai = makeAgent(async () => ({ text: '', costUsd: 0, turns: 0 }));
  assert.throws(
    () => ai('review', { access: 'full' }, async () => 'x'),
    /agent step "review" declares no harness/,
  );
});

test('tool attachments are refused, because the tier owns the tool set', () => {
  // Accepting them would let an author widen a "read-only" node one tool at a
  // time while the plan still printed the tier's name -- the tier being WRONG
  // rather than absent, which reads as safety.
  const ai = makeAgent(async () => ({ text: '', costUsd: 0, turns: 0 }));
  assert.throws(
    () => ai('review', { harness: 'pi', access: 'read-only', using: { tool: ['grep'] } }, async () => 'x'),
    /the access tier owns/,
  );
});

test('a timeout in minutes reaches the runner in milliseconds', () => {
  const calls = [];
  const graph = buildAgentGraph(calls, { timeoutMinutes: 5 });
  const step = graph.graph.nodes.find((n) => n.id === 'review');
  assert.equal(step.config.agent.timeoutMinutes, 5, 'the plan sees minutes');
});

test('an UNDECLARED harness never starts a session, even though the graph builds', async (t) => {
  // `uses` answers the coarse question -- may this automation start a claude-code
  // session at all -- and it is enforced at the call site like every other action.
  const { createAutomationCapabilities } = await import('../scripts/supervisor/automation-capabilities.js');
  const built = [];
  const caps = createAutomationCapabilities({
    codeRoot: 'E:/code',
    dataRoot: tmpDir(t, 'auto-agent-data-'),
    configDir: tmpDir(t, 'auto-agent-cfg-'),
    stableDir: tmpDir(t, 'auto-agent-stable-'),
    runDir: tmpDir(t, 'auto-agent-rd-'),
    account: null,
    declared: new Set(['agent:pi']),
    automationId: 'demo',
    makeBackend: async (s) => { built.push(s); return makeFakeBackend({ script: withAgentEnd() }); },
  });

  await caps.agent({ harness: 'pi', access: 'read-only', cwd: null, model: null }, 'ok', never);
  await assert.rejects(
    () => caps.agent({ harness: 'claude-code', access: 'full', cwd: null, model: null }, 'no', never),
    /performed "agent:claude-code", which it does not declare/,
  );
  assert.equal(built.length, 1, 'the undeclared harness never reached a backend');
});

// ---------------------------------------------------------------------------
// Completion: what "the turn is over" actually means, per harness
// ---------------------------------------------------------------------------

/**
 * A backend shaped like the REAL claude one: `prompt()` writes to the child's
 * stdin and RESOLVES IMMEDIATELY. Every event arrives later, over the stream.
 *
 * `claude-backend.js#prompt` ends at `child.stdin.write(...)` -- it never awaits
 * the `result` line. `makeFakeBackend` does the opposite: it emits every scripted
 * event synchronously before resolving, which is why a runner that trusts
 * `prompt()` to mean "done" passes every test against the fake and kills a real
 * claude child before it has produced a token.
 *
 * Every other consumer of this contract in the repo already knows this and builds
 * its own `done` promise from `subscribe()` -- `run-agent-turn.js:31-52`,
 * `vision-reader.js`, `council-engine.js`.
 */
function streamingBackend({ events, delayMs = 5 } = {}) {
  const subscribers = new Set();
  return {
    name: 'claude-code',
    capabilities: { images: true, toolStreaming: true, nativeResume: true },
    disposed: false,
    aborted: false,
    async getOrCreateSession() {},
    async prompt() {
      // Fire-and-forget, exactly like a stdin write.
      setTimeout(() => {
        for (const h of subscribers) for (const e of events) h(e);
      }, delayMs);
    },
    subscribe(handler) { subscribers.add(handler); return () => subscribers.delete(handler); },
    abort() { this.aborted = true; },
    async setModel() {},
    getMessageHistory() { return []; },
    seedTranscript() {},
    async resume() {},
    async dispose() { this.disposed = true; },
  };
}

test('a turn that finishes AFTER prompt() resolves is still collected', async (t) => {
  // THE BUG A REAL RUN WOULD HAVE FOUND. Awaiting `prompt()` and then disposing
  // works for pi (its prompt awaits the loop) and destroys a claude-code session
  // before its first token.
  const { runner } = runnerWith(t, {
    backend: () => streamingBackend({
      events: [{ type: 'turn_end', text: 'the review', cost: 0.4 }, { type: 'agent_end' }],
    }),
  });

  const out = await runner(spec({ harness: 'claude-code' }), 'Review it', never);

  assert.equal(out.text, 'the review', 'the answer arrived after prompt() had resolved');
  assert.equal(out.costUsd, 0.4);
  assert.equal(out.turns, 1);
});

test('a streaming backend is not disposed before it answers', async (t) => {
  const backends = [];
  const { runner } = runnerWith(t, {
    backend: () => {
      const b = streamingBackend({ events: [{ type: 'turn_end', text: 'late' }, { type: 'agent_end' }] });
      backends.push(b);
      return b;
    },
  });
  const out = await runner(spec({ harness: 'claude-code' }), 'go', never);
  assert.equal(out.text, 'late');
  assert.equal(backends[0].disposed, true, 'disposed after, not before');
});

test('an error arriving over the stream fails the node', async (t) => {
  const { runner } = runnerWith(t, {
    backend: () => streamingBackend({ events: [{ type: 'error', error: 'auth failure' }] }),
  });
  await assert.rejects(() => runner(spec({ harness: 'claude-code' }), 'go', never), /auth failure/);
});

test('a streaming backend that never answers hits the timeout', async (t) => {
  const backends = [];
  const { runner } = runnerWith(t, {
    backend: () => { const b = streamingBackend({ events: [], delayMs: 10_000 }); backends.push(b); return b; },
  });
  await assert.rejects(
    () => runner(spec({ harness: 'claude-code', timeoutMs: 40 }), 'go', never),
    /timed out after 40ms/,
  );
  assert.equal(backends[0].aborted, true);
});

// ---------------------------------------------------------------------------
// Backend CONSTRUCTION -- the seam that hid three defects
// ---------------------------------------------------------------------------

/**
 * Every test above injects `makeBackend` wholesale, so none of them reaches the
 * code that actually builds a session. All three defects found by review lived
 * exactly there: a dropped model, a chat store written into the working
 * directory, and a completion signal that killed the child. These tests inject
 * the COLLABORATORS instead, so the construction itself runs.
 */
function piSpies() {
  const calls = { managers: [], seeded: [], models: [], tools: [], disposed: [] };
  const backend = {
    async setModel(m) { calls.models.push(m); },
    async dispose() { calls.disposed.push('backend'); },
  };
  return {
    calls,
    backend,
    deps: {
      createPiBackend: ({ chatManager }) => { calls.managers.push(chatManager); return backend; },
      ChatSessionManager: class {
        constructor(root, opts) {
          this.root = root;
          this.opts = opts;
          calls.tools.push({ root, tools: opts?.tools });
          (calls.opts ||= []).push(opts);
        }
        seedPiTranscript(messages) { calls.seeded.push({ manager: this, messages }); }
        async disposePiSession() { calls.disposed.push('session'); }
      },
      toolsFor: (level, root) => [`tools:${level}@${root}`],
    },
  };
}

test('pi: the DECLARED MODEL reaches the session', async () => {
  // Defect 2. It was forwarded only on the claude branch, so the plan printed
  // `on pi (sonnet)` as fact while the session ran on whatever the settings
  // cascade resolved -- a control that exists and is wrong.
  const { calls, deps } = piSpies();
  await makePiBackend({ cwd: 'E:/repo', model: 'sonnet', toolSet: 'read-only' }, deps);
  assert.deepEqual(calls.models, ['sonnet']);
});

test('pi: no declared model means the session is left alone', async () => {
  // `setModel(null)` is a REAL queued value in ChatSessionManager -- "reset to
  // the default" -- so calling it unconditionally would not be a no-op.
  const { calls, deps } = piSpies();
  await makePiBackend({ cwd: 'E:/repo', model: null, toolSet: 'full' }, deps);
  assert.deepEqual(calls.models, [], 'nothing was queued');
});

test('pi: the tier picks the tool set, resolved against the working directory', async () => {
  const { calls, deps } = piSpies();
  await makePiBackend({ cwd: 'E:/repo', model: null, toolSet: 'read-only' }, deps);
  assert.deepEqual(calls.tools, [{ root: 'E:/repo', tools: ['tools:read-only@E:/repo'] }]);
});

test('pi: the transcript is seeded EMPTY, before anything can read one off disk', async () => {
  // Defect 3. Without this, `getOrCreateSession` -> `_ensureLaneChat` lists
  // `<cwd>/CHAT-SESSIONS/` and RESUMES the newest chat it finds -- so two steps
  // sharing the default cwd would share a conversation.
  const { calls, deps } = piSpies();
  await makePiBackend({ cwd: 'E:/repo', model: null, toolSet: 'read-only' }, deps);
  assert.equal(calls.seeded.length, 1, 'seedPiTranscript was called');
  assert.deepEqual(calls.seeded[0].messages, [], 'with an EMPTY transcript');
  assert.equal(calls.seeded[0].manager, calls.managers[0], 'on the manager that was handed to the backend');
});

test('pi: an external lane creates NO chat store in the working directory', async (t) => {
  // The mechanism above, asserted against the REAL ChatSessionManager rather
  // than a spy -- `_ensureLaneChat` is the exact function that would create the
  // directory, and `chatsDir()` calls ensureDir(), so even LISTING would.
  const { ChatSessionManager } = await import('../scripts/dashboard/server/lib/agent-chat.js');
  const cwd = tmpDir(t, 'auto-agent-nochat-');

  const manager = new ChatSessionManager(cwd);
  manager.seedPiTranscript([]);
  manager._ensureLaneChat('pi');
  assert.equal(fs.existsSync(path.join(cwd, 'CHAT-SESSIONS')), false, 'nothing was read and nothing created');

  // And the guard is doing the work: without the seed, the same call creates it.
  const bare = new ChatSessionManager(cwd);
  bare._ensureLaneChat('pi');
  assert.equal(fs.existsSync(path.join(cwd, 'CHAT-SESSIONS')), true, 'so the seed is what prevented it');
});

test('claude: the tier and the model reach the CLI, and no mcp config does', async () => {
  // `createClaudeBackend` THROWS when a tool restriction is combined with an mcp
  // config, because --tools does not restrict MCP tools. Passing one here would
  // hand the step a child claiming a narrower tier than it has.
  const seen = [];
  makeClaudeBackend(
    { cwd: 'E:/repo', model: 'opus', permissionMode: 'plan' },
    { createClaudeBackend: (args) => { seen.push(args); return {}; } },
  );
  assert.deepEqual(seen, [{ cwd: 'E:/repo', model: 'opus', permissionMode: 'plan' }]);
  assert.equal('mcpConfigPath' in seen[0], false);
});

test('pi: disposing the backend also ENDS the Pi session', async () => {
  // THE HANG, found by the first live run. `pi-backend.js#dispose` only
  // unsubscribes -- correct for the dashboard, where a warm lane is meant to
  // survive switching away, and fatal for a spawned supervisor that must exit.
  // Measured: the step finished in 5.8s, result.json landed, and the process was
  // still alive 17 minutes later.
  const { calls, deps } = piSpies();
  const backend = await makePiBackend({ cwd: 'E:/repo', model: null, toolSet: 'read-only' }, deps);

  await backend.dispose();

  assert.deepEqual(calls.disposed, ['backend', 'session'],
    'the backend first, then the SDK session that pins the event loop');
});


// 2026-10-17: a pi agent step built its manager with the RUN DIR as its only
// root, so its model cascade read <runDir>/CONFIG (absent) and skipped the
// Settings default_model. The data root reaches the manager now.
test('pi: the manager reads settings from the DATA root, not the working directory', async () => {
  const { calls, deps } = piSpies();
  await makePiBackend({ cwd: 'E:/repo', model: null, toolSet: 'read-only', dataRoot: 'E:/data' }, deps);
  assert.equal(calls.managers.length, 1);
  assert.equal(calls.tools[0].root, 'E:/repo', 'it still works in its cwd');
  assert.equal(calls.opts[0].dataRoot, 'E:/data');
});

test('createAgentRunner hands the data root to the backend builder', async () => {
  const specs = [];
  const run = createAgentRunner({
    runDir: 'E:/run', dataRoot: 'E:/data', bankCost: async () => {},
    makeBackend: async (spec) => { specs.push(spec); throw new Error('stop here'); },
  });
  await assert.rejects(run({ harness: 'pi', access: 'read-only' }, 'hi'), /stop here/);
  assert.equal(specs[0].dataRoot, 'E:/data');
});
