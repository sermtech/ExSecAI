/**
 * The gate as a step body.
 *
 * The fold maps a host GATE to a `step` fed by every branch, whose body runs the
 * mechanical precondition, then the judge, then -- on a rejection -- the
 * remediation write, and finally throws so the enclosing subgraph's retry budget
 * catches it. Until this module existed that mapping was written inline in
 * `test/automation-equivalence.test.js`, three times, which is three copies of a
 * rule and no definition site.
 *
 * Every expectation here is derived from the host and cited in `gate-body.ts`.
 * The bytes of the remediation blocks are asserted EXACTLY, because
 * `test/automation-equivalence.test.js` compares the two engines' written files
 * for equality and a fuzzy assertion here would let that gate pass on prose that
 * had quietly drifted.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  gateBody,
  GateRejection,
  EVALUATOR_HALT_REASON,
  GATE_EVALUATOR_MAX_ATTEMPTS,
  GATE_EVALUATOR_RETRY_MS,
} from '../src/host/gate-body.ts';
import type { GateVerdict } from '../src/host/gate-body.ts';
import type { HostBranch, HostGate } from '../src/host/compile-workflow.ts';
import { createController, RunControlError } from '../src/run/controller.ts';
import type { Ctx } from '../src/graph/contracts.ts';

const BRANCH: HostBranch = {
  id: 'branch-1a', name: 'Branch A', agent: 'pi', agentPersona: null, prdFile: 'branches/branch-1a/prd.md',
};

const GATE: HostGate = {
  id: 'gate-1', evaluator: 'e.md', criteria: ['c1'], actionOnFail: 'retry_branch', maxRetries: 2,
};

const PRD_SEED = '# PRD\n\n### US-1: work [Priority: 1]\n- [x] done\n';

function fixture(branches: readonly HostBranch[] = [BRANCH], seed: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'gate-body-'));
  for (const branch of branches) {
    mkdirSync(join(dir, 'branches', branch.id), { recursive: true });
  }
  for (const [rel, content] of Object.entries(seed)) {
    writeFileSync(join(dir, rel), content, 'utf8');
  }
  return dir;
}

function ctxOf(inputs: Record<string, unknown>, signal: AbortSignal): Ctx {
  return {
    runId: 'run-1',
    event: { id: 'evt-1', at: '2026-01-01T00:00:00.000Z', payload: null },
    inputs,
    key: (stepId: string) => `wf|evt-1|${stepId}`,
    config: {},
    signal,
    upstream: {},
    loop: null,
  };
}

function pass(): GateVerdict {
  return { verdict: 'pass', reasoning: 'good', criteriaResults: [], feedback: '' };
}

function fail(): GateVerdict {
  return {
    verdict: 'fail',
    reasoning: 'not good enough',
    criteriaResults: [{ criterion: 'c1', met: false, evidence: 'nothing found' }],
    feedback: 'do better',
  };
}

/** No verdict was obtained at all -- the evaluator could not be run or read. */
function outage(): GateVerdict {
  return { verdict: 'fail', error: 'spawn', reasoning: 'spawn ENOENT', criteriaResults: [], feedback: '' };
}

function read(dir: string, ...parts: string[]): string {
  return readFileSync(join(dir, ...parts), 'utf8');
}

// ---------------------------------------------------------------------------
// The judge
// ---------------------------------------------------------------------------

test('a passing gate returns gate_passed and writes nothing', async () => {
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller, evaluate: async () => pass(),
  });

  const result = await body(ctxOf({ 'branch-1a': {} }, controller.signal));

  assert.deepEqual(result, { verdict: 'pass', stoppedBy: 'gate_passed', attempt: 1 });
  assert.equal(read(dir, 'branches', 'branch-1a', 'prd.md'), PRD_SEED, 'the PRD is untouched');
  assert.equal(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-1.md')), false);
});

test('a rejected gate writes remediation and THROWS, so the subgraph retry catches it', async () => {
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller, evaluate: async () => fail(),
  });

  await assert.rejects(
    () => body(ctxOf({ 'branch-1a': {} }, controller.signal)),
    (err: unknown) => {
      assert.ok(err instanceof GateRejection, 'a rejection is not a control error');
      assert.equal(err.attempt, 1);
      return true;
    },
  );

  // The durable artifact, byte for byte as `handleGateFailure` writes it.
  assert.equal(
    read(dir, 'branches', 'branch-1a', 'gate-feedback-1.md'),
    '# Gate Feedback (Attempt 1)\n\n' +
      '**Verdict**: fail\n' +
      '**Reasoning**: not good enough\n\n' +
      '## Failed Criteria\n- c1: nothing found\n\n' +
      '## Feedback\ndo better\n',
  );

  // The live channel: an UNCHECKED story, because ralph exits "nothing to do"
  // when every box is ticked and would re-score identical bytes.
  assert.equal(
    read(dir, 'branches', 'branch-1a', 'prd.md'),
    PRD_SEED +
      '\n### US-GATE-1: Address gate feedback (attempt 1) [Priority: 1]\n' +
      '- [ ] c1\n' +
      '\n' +
      'Gate `gate-1` returned verdict `fail` on attempt 1.\n' +
      '\n' +
      'Gate reasoning:\n' +
      '> not good enough\n' +
      '\n' +
      'Feedback:\n' +
      '> do better\n',
  );
});

test('the attempt number advances across subgraph retries, so stories do not collide', async () => {
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  // ONE body instance per run: the counter lives in the factory closure, because
  // a subgraph retry calls the SAME body again and a counter inside the returned
  // function would reset to 1 every attempt and overwrite gate-feedback-1.md.
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller, evaluate: async () => fail(),
  });
  const ctx = ctxOf({ 'branch-1a': {} }, controller.signal);

  await assert.rejects(() => body(ctx));
  await assert.rejects(() => body(ctx));

  assert.ok(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-1.md')));
  assert.ok(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-2.md')));
  const prd = read(dir, 'branches', 'branch-1a', 'prd.md');
  assert.ok(prd.includes('### US-GATE-1:'), 'attempt 1 story');
  assert.ok(prd.includes('### US-GATE-2:'), 'attempt 2 story');
});

test('THE FINAL rejection writes no remediation, because nothing will ever read it', async () => {
  // `handleGateFailure` halts BEFORE writing anything when the budget is gone or
  // the gate halts by policy. Writing anyway would leave an unchecked story in
  // the PRD that no run will address, poisoning the next manual run.
  const halting: HostGate = { ...GATE, actionOnFail: 'halt' };
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  const body = gateBody(halting, {
    workflowDir: dir, branches: [BRANCH], controller, evaluate: async () => fail(),
  });

  await assert.rejects(() => body(ctxOf({ 'branch-1a': {} }, controller.signal)), GateRejection);

  assert.equal(read(dir, 'branches', 'branch-1a', 'prd.md'), PRD_SEED, 'no story');
  assert.equal(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-1.md')), false, 'no feedback file');
});

test('a budget-exhausted rejection also writes nothing', async () => {
  const once: HostGate = { ...GATE, maxRetries: 1 };
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  const body = gateBody(once, {
    workflowDir: dir, branches: [BRANCH], controller, evaluate: async () => fail(),
  });
  const ctx = ctxOf({ 'branch-1a': {} }, controller.signal);

  await assert.rejects(() => body(ctx));   // attempt 1: one retry left, remediation written
  await assert.rejects(() => body(ctx));   // attempt 2: budget gone, nothing written

  assert.ok(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-1.md')));
  assert.equal(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-2.md')), false);
  const prd = read(dir, 'branches', 'branch-1a', 'prd.md');
  assert.ok(prd.includes('US-GATE-1'));
  assert.ok(!prd.includes('US-GATE-2'));
});

// ---------------------------------------------------------------------------
// Which branches get remediated
// ---------------------------------------------------------------------------

test('remediation reaches only the branches that actually reached the gate', async () => {
  // `ctx.inputs` is keyed by the nodes whose edges FIRED into this one, so a
  // skipped branch is absent from it -- which is exactly the host's rule that a
  // skipped branch is not reset. Derived, not invented.
  const other: HostBranch = { ...BRANCH, id: 'branch-1b', name: 'Branch B', prdFile: 'branches/branch-1b/prd.md' };
  const dir = fixture([BRANCH, other], {
    'branches/branch-1a/prd.md': PRD_SEED,
    'branches/branch-1b/prd.md': PRD_SEED,
  });
  const controller = createController();
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH, other], controller, evaluate: async () => fail(),
  });

  await assert.rejects(() => body(ctxOf({ 'branch-1a': {} }, controller.signal)));

  assert.ok(read(dir, 'branches', 'branch-1a', 'prd.md').includes('US-GATE-1'), 'the branch that ran');
  assert.equal(read(dir, 'branches', 'branch-1b', 'prd.md'), PRD_SEED, 'the branch that was skipped');
});

test('a branch with no PRD is warned about, not crashed on', async () => {
  // `appendGateStory` returns null and logs when the PRD is missing. The gate
  // must still reject; a missing file is not a reason to convert a rejection
  // into a crash.
  const dir = fixture([BRANCH]);   // no prd.md seeded
  const controller = createController();
  const warnings: string[] = [];
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller, evaluate: async () => fail(),
    onWarn: (message) => warnings.push(message),
  });

  await assert.rejects(() => body(ctxOf({ 'branch-1a': {} }, controller.signal)), GateRejection);

  assert.equal(existsSync(join(dir, 'branches', 'branch-1a', 'prd.md')), false, 'no PRD was invented');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /prd\.md/);
});

test('goal and evolve branches get their own channel, created when absent', async () => {
  // A single channel would be DEAD for three of the four modes: goal-loop reads
  // steering.md, evolve-loop reads guardrails.md and has no steering read at all.
  const goal: HostBranch = { ...BRANCH, id: 'branch-g', name: 'Goal', mode: 'goal' };
  const evolve: HostBranch = { ...BRANCH, id: 'branch-e', name: 'Evolve', mode: 'evolve' };
  const dir = fixture([goal, evolve]);
  const controller = createController();
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [goal, evolve], controller, evaluate: async () => fail(),
  });

  await assert.rejects(() => body(ctxOf({ 'branch-g': {}, 'branch-e': {} }, controller.signal)));

  const steering = read(dir, 'branches', 'branch-g', 'steering.md');
  assert.equal(
    steering,
    '\n## Gate feedback (attempt 1)\n' +
      '\n' +
      'Gate `gate-1` reviewed the work and returned verdict `fail`.\n' +
      'The work is not accepted yet. Address the following before anything else,\n' +
      'then continue.\n' +
      '\n' +
      'Criteria that were not met:\n- c1\n' +
      '\n' +
      'Gate reasoning:\n> not good enough\n' +
      '\n' +
      'Feedback:\n> do better\n',
  );
  assert.ok(existsSync(join(dir, 'branches', 'branch-e', 'guardrails.md')));
  assert.equal(existsSync(join(dir, 'branches', 'branch-g', 'guardrails.md')), false, 'one channel each');
});

test('model prose cannot forge a story boundary', async () => {
  // Both PRD parsers split on a line starting '### ', so an unquoted heading in
  // the model's reasoning would invent a story.
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => ({
      verdict: 'fail' as const,
      reasoning: '### US-999: forged\n- [ ] mischief',
      criteriaResults: [],
      feedback: '',
    }),
  });

  await assert.rejects(() => body(ctxOf({ 'branch-1a': {} }, controller.signal)));

  const prd = read(dir, 'branches', 'branch-1a', 'prd.md');
  assert.ok(prd.includes('> ### US-999: forged'), 'the heading is blockquoted');
  assert.ok(!/^### US-999/m.test(prd), 'and so cannot start a story');
  // No criterion was reported, so one actionable box is still written: ralph
  // refuses a story that can never be detected as complete.
  assert.ok(prd.includes('- [ ] Address the gate feedback below'));
});

// ---------------------------------------------------------------------------
// The mechanical precondition
// ---------------------------------------------------------------------------

test('a verify command that passes with no criteria skips the judge entirely', async () => {
  const gate: HostGate = { ...GATE, criteria: [], verify: { cmd: 'node check.js' } };
  const dir = fixture();
  const controller = createController();
  let evaluated = 0;
  const body = gateBody(gate, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => { evaluated++; return pass(); },
    runVerify: async () => ({ exitCode: 0, outputTail: '' }),
  });

  const result = await body(ctxOf({ 'branch-1a': {} }, controller.signal));

  assert.equal(evaluated, 0, 'no model call was bought');
  // Named distinctly: an exit code alone is weaker evidence than a judge.
  assert.deepEqual(result, { verdict: 'pass', stoppedBy: 'verify_passed', attempt: 1 });
});

test('a verify command is a PRECONDITION, not a decision -- criteria still reach the judge', async () => {
  const gate: HostGate = { ...GATE, verify: { cmd: 'node check.js' } };
  const dir = fixture();
  const controller = createController();
  let evaluated = 0;
  const body = gateBody(gate, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => { evaluated++; return pass(); },
    runVerify: async () => ({ exitCode: 0, outputTail: '' }),
  });

  const result = await body(ctxOf({ 'branch-1a': {} }, controller.signal));

  assert.equal(evaluated, 1, 'the criteria the author could not mechanise still need judging');
  assert.deepEqual(result, { verdict: 'pass', stoppedBy: 'gate_passed', attempt: 1 });
});

test('a failing verify command rejects without calling the judge, and names the command', async () => {
  const gate: HostGate = { ...GATE, verify: { cmd: 'node check.js' } };
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  let evaluated = 0;
  const body = gateBody(gate, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => { evaluated++; return pass(); },
    runVerify: async () => ({ exitCode: 2, outputTail: 'missing output' }),
  });

  await assert.rejects(() => body(ctxOf({ 'branch-1a': {} }, controller.signal)), GateRejection);

  assert.equal(evaluated, 0, 'a phase refutable by an exit code never pays for a model call');
  const feedback = read(dir, 'branches', 'branch-1a', 'gate-feedback-1.md');
  assert.match(feedback, /Verification command failed \(exit 2\): node check\.js/);
  assert.match(feedback, /Verification command must pass: node check\.js: missing output/);
});

test('a gate carrying a verify command but given no runner fails fast at construction', async () => {
  const gate: HostGate = { ...GATE, verify: { cmd: 'node check.js' } };
  const dir = fixture();
  assert.throws(
    () => gateBody(gate, {
      workflowDir: dir, branches: [BRANCH], controller: createController(), evaluate: async () => pass(),
    }),
    /runVerify/,
    'silently skipping the precondition would turn a refutable gate into a model call',
  );
});

// ---------------------------------------------------------------------------
// The evaluator outage: no verdict, so no budget is spent
// ---------------------------------------------------------------------------

test('an evaluator that never answers is retried, then HALTS the run without a verdict', async () => {
  const dir = fixture([BRANCH], { 'branches/branch-1a/prd.md': PRD_SEED });
  const controller = createController();
  let calls = 0;
  const slept: number[] = [];
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => { calls++; return outage(); },
    sleep: async (ms) => { slept.push(ms); },
  });

  await assert.rejects(
    () => body(ctxOf({ 'branch-1a': {} }, controller.signal)),
    (err: unknown) => {
      // A halt is a CONTROL decision, never a node failure: routing it down an
      // error edge would report an outage as the work being wrong.
      assert.ok(err instanceof RunControlError);
      assert.ok(!(err instanceof GateRejection));
      assert.equal(err.message, EVALUATOR_HALT_REASON);
      return true;
    },
  );

  assert.equal(calls, GATE_EVALUATOR_MAX_ATTEMPTS);
  assert.deepEqual(slept, [GATE_EVALUATOR_RETRY_MS, GATE_EVALUATOR_RETRY_MS], 'waits between, not after');
  assert.equal(controller.signal.aborted, true, 'the whole run is stopped');

  // NO remediation and NO retry: a verdict we never received must not be
  // invented in either direction.
  assert.equal(read(dir, 'branches', 'branch-1a', 'prd.md'), PRD_SEED);
  assert.equal(existsSync(join(dir, 'branches', 'branch-1a', 'gate-feedback-1.md')), false);
});

test('an evaluator that recovers on its second attempt costs nothing', async () => {
  const dir = fixture();
  const controller = createController();
  const script = [outage(), pass()];
  let i = 0;
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => script[Math.min(i++, script.length - 1)]!,
    sleep: async () => {},
  });

  const result = await body(ctxOf({ 'branch-1a': {} }, controller.signal));

  assert.deepEqual(result, { verdict: 'pass', stoppedBy: 'gate_passed', attempt: 1 });
  assert.equal(controller.signal.aborted, false);
});

test('a stop during the evaluator backoff leaves the run stopped, not rejected', async () => {
  const dir = fixture();
  const controller = createController();
  const body = gateBody(GATE, {
    workflowDir: dir, branches: [BRANCH], controller,
    evaluate: async () => outage(),
    sleep: async (_ms, signal) => { if (signal.aborted) throw signal.reason; controller.abort(); throw controller.signal.reason; },
  });

  await assert.rejects(
    () => body(ctxOf({ 'branch-1a': {} }, controller.signal)),
    (err: unknown) => {
      assert.ok(err instanceof RunControlError);
      assert.equal(err.message, 'user_stopped', 'the operator\'s reason wins, not the evaluator\'s');
      return true;
    },
  );
});
