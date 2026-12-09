import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseGoalSpec, decideCompletion, agentClaimedDone, runGoalLoop, initGoalLoop } from '../scripts/ralph/goal-loop.ts';

function writeSpec(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-'));
  const p = path.join(dir, 'goal.md');
  fs.writeFileSync(p, content);
  return p;
}

// ---------------------------------------------------------------------------
// Task 1: parseGoalSpec
// ---------------------------------------------------------------------------

test('parseGoalSpec extracts required and optional sections', () => {
  const p = writeSpec([
    '## Goal', 'Reach inbox zero automation.', '',
    '## Success Criteria', '- triage rules exist', '- daily digest sends', '',
    '## Constraints', 'No paid APIs.', '',
    '## Verification', 'node score.js', '',
  ].join('\n'));
  const spec = parseGoalSpec(p);
  assert.match(spec.goal, /inbox zero/);
  assert.match(spec.successCriteria, /triage rules/);
  assert.equal(spec.constraints, 'No paid APIs.');
  assert.equal(spec.verification, 'node score.js');
});

test('parseGoalSpec throws without Goal or Success Criteria', () => {
  assert.throws(() => parseGoalSpec(writeSpec('## Goal\nX')), /Success Criteria/);
  assert.throws(() => parseGoalSpec(writeSpec('## Success Criteria\nX')), /Goal/);
});

test('parseGoalSpec leaves optional sections empty when absent', () => {
  const p = writeSpec([
    '## Goal', 'Do the thing.', '',
    '## Success Criteria', '- thing done', '',
  ].join('\n'));
  const spec = parseGoalSpec(p);
  assert.equal(spec.constraints, '');
  assert.equal(spec.context, '');
  assert.equal(spec.verification, '');
});

// ---------------------------------------------------------------------------
// Task 2: decideCompletion + agentClaimedDone
// ---------------------------------------------------------------------------

test('evaluator verdict wins over agent DONE claim', () => {
  const r = decideCompletion({
    hasEvaluator: true, hasJudge: false,
    agentClaimedDone: true,
    evalResult: { passed: false, score: 40, message: 'not yet' },
    judgeVerdict: null,
  });
  assert.deepEqual(r, { done: false, reason: 'evaluator: not yet (score 40)', stallEvidence: true });
});

test('evaluator pass completes', () => {
  const r = decideCompletion({
    hasEvaluator: true, hasJudge: false, agentClaimedDone: false,
    evalResult: { passed: true, score: 100, message: 'ok' }, judgeVerdict: null,
  });
  assert.equal(r.done, true);
});

test('judge decides when no evaluator', () => {
  const yes = decideCompletion({ hasEvaluator: false, hasJudge: true,
    agentClaimedDone: true, evalResult: null, judgeVerdict: { passed: true, reason: 'meets criteria' } });
  assert.equal(yes.done, true);
  const no = decideCompletion({ hasEvaluator: false, hasJudge: true,
    agentClaimedDone: true, evalResult: null, judgeVerdict: { passed: false, reason: 'criterion 2 unmet' } });
  assert.equal(no.done, false);
});

test('self-declare completes only without evaluator and judge', () => {
  const r = decideCompletion({ hasEvaluator: false, hasJudge: false,
    agentClaimedDone: true, evalResult: null, judgeVerdict: null });
  assert.equal(r.done, true);
  const idle = decideCompletion({ hasEvaluator: false, hasJudge: false,
    agentClaimedDone: false, evalResult: null, judgeVerdict: null });
  assert.equal(idle.done, false);
});

test('agentClaimedDone matches the sentinel with tolerance', () => {
  assert.equal(agentClaimedDone('all done <goal>DONE</goal> now'), true);
  assert.equal(agentClaimedDone('<goal> DONE </goal>'), true);
  assert.equal(agentClaimedDone('<GOAL>done</GOAL>'), true);
  assert.equal(agentClaimedDone('still working, not done'), false);
});

// ---------------------------------------------------------------------------
// Task 4: the loop (fake adapter injection, no process spawning)
// ---------------------------------------------------------------------------

function fakeDeps(overrides = {}) {
  return {
    spawnAndCapture: async () => ({ output: '{"passed": false, "score": 1, "message": "m"}', exitCode: 0, durationMs: 1 }),
    ensureGitRepo: () => {},
    gitCheckpoint: () => {},
    initProgressFile: (p) => { fs.writeFileSync(p, '# Progress\n'); },
    printBanner: () => {},
    assembleGuardrails: () => '',
    buildVerifyEditsBlock: () => '',
    readTrimmed: (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } },
    sleep: async () => {},
    GIT_TIMEOUT_MS: 1000,
    PROJECT_ROOT: process.cwd(),
    ...overrides,
  };
}

const GOAL_PROMPT_PATH = path.resolve('scripts/ralph/GOAL-PROMPT.md');

function baseConfig(dir, goalPath, overrides = {}) {
  return {
    goalPath,
    promptPath: GOAL_PROMPT_PATH,
    progressPath: path.join(dir, 'progress.md'),
    maxIterations: 5, timeoutMs: 10000, delayMs: 0, stuckThreshold: 3,
    judge: false, dryRun: false, verbose: false, verifyEdits: false,
    ...overrides,
  };
}

test('self-declare mode: loop stops when agent outputs the DONE marker', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-run-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nWrite hello.txt\n\n## Success Criteria\n- hello.txt exists\n');
  initGoalLoop(fakeDeps());
  let calls = 0;
  const adapter = {
    name: 'fake',
    isAvailable: async () => true,
    execute: async (opts) => {
      // Self-declare verify pass (identified by VERDICT in the prompt) confirms.
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      calls++;
      // Dual-gate (Issue 3a): a self-declared DONE now requires an evidence block.
      const doneOut = '### Done evidence\n- [hello.txt exists] VERIFIED: ran ls, present\n<goal>DONE</goal>';
      return { output: calls >= 2 ? doneOut : 'working on it', exitCode: 0, durationMs: 5 };
    },
  };
  const result = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(result.status, 'done');
  assert.equal(result.iterations, 2);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'goal-state.json'), 'utf8'));
  assert.equal(state.iterations, 2);
});

test('max iterations exhausts without DONE', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-max-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nWrite hello.txt\n\n## Success Criteria\n- hello.txt exists\n');
  initGoalLoop(fakeDeps());
  const adapter = {
    name: 'fake',
    isAvailable: async () => true,
    execute: async () => ({ output: 'still working', exitCode: 0, durationMs: 5 }),
  };
  const result = await runGoalLoop({ ...baseConfig(dir, goalPath, { maxIterations: 3 }), agent: adapter });
  assert.equal(result.status, 'max_iterations');
  assert.equal(result.iterations, 3);
});

test('evaluator mode: stalls on no score improvement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-stuck-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Verification\nnode score.js\n');
  initGoalLoop(fakeDeps({
    spawnAndCapture: async () => ({ output: '{"passed": false, "score": 1, "message": "flat"}', exitCode: 0, durationMs: 1 }),
  }));
  const adapter = {
    name: 'fake',
    isAvailable: async () => true,
    execute: async () => ({ output: 'tried', exitCode: 0, durationMs: 5 }),
  };
  const result = await runGoalLoop({ ...baseConfig(dir, goalPath, { maxIterations: 10, stuckThreshold: 3 }), agent: adapter });
  assert.equal(result.status, 'stuck');
  assert.ok(fs.existsSync(path.join(dir, 'STUCK')));
});

test('evaluator mode: completes when evaluator passes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-eval-done-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Verification\nnode score.js\n');
  let evals = 0;
  initGoalLoop(fakeDeps({
    spawnAndCapture: async () => {
      evals++;
      return evals >= 3
        ? { output: '{"passed": true, "score": 100, "message": "ok"}', exitCode: 0, durationMs: 1 }
        : { output: `{"passed": false, "score": ${evals}, "message": "wip"}`, exitCode: 0, durationMs: 1 };
    },
  }));
  const adapter = {
    name: 'fake',
    isAvailable: async () => true,
    execute: async () => ({ output: 'tried', exitCode: 0, durationMs: 5 }),
  };
  const result = await runGoalLoop({ ...baseConfig(dir, goalPath, { maxIterations: 10 }), agent: adapter });
  assert.equal(result.status, 'done');
  assert.equal(result.iterations, 3);
});

// ---------------------------------------------------------------------------
// FIX 1: prompt substitution must not mangle JS replacement patterns
// ---------------------------------------------------------------------------

test('prompt substitution preserves $-sequences in goal content literally', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-dollar-'));
  const goalPath = path.join(dir, 'goal.md');
  // Goal contains $& $` $' $1 -- all special in String.replace replacement patterns.
  fs.writeFileSync(goalPath, '## Goal\nSpend budget $50 and $& and $1 wisely.\n\n## Success Criteria\n- done\n');
  initGoalLoop(fakeDeps());
  let seenPrompt = '';
  const adapter = {
    name: 'fake',
    isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seenPrompt = opts.prompt;
      // Dual-gate (Issue 3a): DONE now requires an evidence block to complete.
      return { output: '### Done evidence\n- [done] VERIFIED: ok\n<goal>DONE</goal>', exitCode: 0, durationMs: 5 };
    },
  };
  const result = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(result.status, 'done');
  assert.ok(seenPrompt.includes('budget $50 and $& and $1 wisely'),
    `prompt should contain the literal goal text, got: ${seenPrompt.slice(0, 300)}`);
});

// ---------------------------------------------------------------------------
// FIX 2: corrupt goal-state.json must fail fast, not silently reset
// ---------------------------------------------------------------------------

test('corrupt goal-state.json rejects with a clear error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-corrupt-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  fs.writeFileSync(path.join(dir, 'goal-state.json'), '{ this is not valid json ]');
  initGoalLoop(fakeDeps());
  const adapter = { name: 'fake', isAvailable: async () => true, execute: async () => ({ output: '', exitCode: 0, durationMs: 1 }) };
  await assert.rejects(
    () => runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter }),
    /corrupt/
  );
});

// ---------------------------------------------------------------------------
// FIX 3: agent availability guard
// ---------------------------------------------------------------------------

test('rejects when the agent is not available', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-unavail-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  initGoalLoop(fakeDeps());
  const adapter = { name: 'fake', isAvailable: async () => false, execute: async () => ({ output: '', exitCode: 0, durationMs: 1 }) };
  await assert.rejects(
    () => runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter }),
    /not available/i
  );
});

// --- Stall evidence classification (bug: long judge/self-declare goals died at iter 5) ---
//
// repeatedReason was the substitute progress signal for judge/self-declare mode,
// but in those modes the reason string is a CONSTANT ("not declared done" /
// "judge did not run") on every productive iteration, so it climbed to the stuck
// threshold while files were changing every time. Only a repeated VERIFICATION
// FAILURE is evidence of a stall.

test('not-yet-claimed is not stall evidence (self-declare)', () => {
  const d = decideCompletion({ hasEvaluator: false, hasJudge: false, agentClaimedDone: false,
    evalResult: null, judgeVerdict: null });
  assert.equal(d.done, false);
  assert.equal(d.reason, 'not declared done');
  assert.equal(d.stallEvidence, false, 'a working agent that has not claimed done is not stalled');
});

test('judge-not-run is not stall evidence', () => {
  const d = decideCompletion({ hasEvaluator: false, hasJudge: true, agentClaimedDone: false,
    evalResult: null, judgeVerdict: null });
  assert.equal(d.stallEvidence, false);
});

test('a failing evaluator IS stall evidence', () => {
  const d = decideCompletion({ hasEvaluator: true, hasJudge: false, agentClaimedDone: false,
    evalResult: { passed: false, score: 0, message: '0/4 criteria' }, judgeVerdict: null });
  assert.equal(d.done, false);
  assert.equal(d.stallEvidence, true);
});

test('a failing judge IS stall evidence', () => {
  const d = decideCompletion({ hasEvaluator: false, hasJudge: true, agentClaimedDone: true,
    evalResult: null, judgeVerdict: { passed: false, reason: 'criteria 2 unmet' } });
  assert.equal(d.stallEvidence, true);
});

test('rejected DONE claims ARE stall evidence', () => {
  const noEvidence = decideCompletion({ hasEvaluator: false, hasJudge: false, agentClaimedDone: true,
    evalResult: null, judgeVerdict: null, selfDeclareEvidenceValid: false });
  assert.equal(noEvidence.stallEvidence, true);
  const rejected = decideCompletion({ hasEvaluator: false, hasJudge: false, agentClaimedDone: true,
    evalResult: null, judgeVerdict: null, selfDeclareVerified: false });
  assert.equal(rejected.stallEvidence, true);
});

test('preflight failure IS stall evidence', () => {
  const d = decideCompletion({ hasEvaluator: false, hasJudge: false, agentClaimedDone: false,
    evalResult: null, judgeVerdict: null, preflightFailed: true });
  assert.equal(d.stallEvidence, true);
});

test('a completed goal is never stall evidence', () => {
  const d = decideCompletion({ hasEvaluator: true, hasJudge: false, agentClaimedDone: false,
    evalResult: { passed: true, score: 4, message: '4/4' }, judgeVerdict: null });
  assert.equal(d.done, true);
  assert.equal(d.stallEvidence, false);
});
