import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { decideCompletion, runGoalLoop, initGoalLoop } from '../scripts/ralph/goal-loop.ts';
import { buildVerifyPrompt } from '../scripts/ralph/llm-judge.ts';

const GOAL_PROMPT_PATH = path.resolve('scripts/ralph/GOAL-PROMPT.md');
const DONE = '### Done evidence\n- c VERIFIED: checked, ok\n<goal>DONE</goal>';

function fakeDeps(overrides = {}) {
  return {
    spawnAndCapture: async () => ({ output: '', exitCode: 0, durationMs: 1 }),
    ensureGitRepo: () => {}, gitCheckpoint: () => {},
    initProgressFile: (p) => { if (!fs.existsSync(p)) fs.writeFileSync(p, '# Progress\n'); },
    printBanner: () => {}, assembleGuardrails: () => '', buildVerifyEditsBlock: () => '',
    readTrimmed: (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } },
    sleep: async () => {}, GIT_TIMEOUT_MS: 1000, PROJECT_ROOT: process.cwd(),
    ...overrides,
  };
}

function baseConfig(dir, goalPath, overrides = {}) {
  return {
    goalPath, promptPath: GOAL_PROMPT_PATH, progressPath: path.join(dir, 'progress.md'),
    maxIterations: 3, timeoutMs: 10000, delayMs: 0, stuckThreshold: 3,
    judge: false, dryRun: false, verbose: false, verifyEdits: false, ...overrides,
  };
}

// A fake agent: the normal turn claims DONE; the read-only verify pass returns
// the given verdict text. Distinguishes the two by toolMode.
function agentWithVerdict(verdict) {
  return {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => (opts.toolMode === 'read-only'
      ? { output: verdict, exitCode: 0, durationMs: 1 }
      : { output: DONE, exitCode: 0, durationMs: 5 }),
  };
}

// ---------------------------------------------------------------------------
// buildVerifyPrompt (pure)
// ---------------------------------------------------------------------------

test('buildVerifyPrompt tells the verifier to check the real workspace and emit a VERDICT', () => {
  const p = buildVerifyPrompt('create two files', ['a.txt exists', 'b.txt exists']);
  assert.match(p, /VERDICT:\s*PASS\|FAIL/);
  assert.match(p, /read-only|do not trust|independently/i);
  assert.match(p, /a\.txt exists/);
});

// ---------------------------------------------------------------------------
// decideCompletion verify gate
// ---------------------------------------------------------------------------

test('self-declare requires the verifier to pass', () => {
  const base = {
    hasEvaluator: false, hasJudge: false, agentClaimedDone: true,
    evalResult: null, judgeVerdict: null, selfDeclareEvidenceValid: true,
  };
  assert.equal(decideCompletion({ ...base, selfDeclareVerified: true }).done, true);
  const rejected = decideCompletion({ ...base, selfDeclareVerified: false });
  assert.equal(rejected.done, false);
  assert.match(rejected.reason, /verif/i);
});

// ---------------------------------------------------------------------------
// Loop: the false-DONE hole is closed
// ---------------------------------------------------------------------------

test('self-declare: a false DONE is rejected when the verifier fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-verify-no-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  initGoalLoop(fakeDeps());
  const adapter = agentWithVerdict('CRITERION 1: NO - c.txt does not actually exist\nVERDICT: FAIL');
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.notEqual(r.status, 'done');
});

test('self-declare: DONE completes when the verifier confirms it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-verify-yes-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  initGoalLoop(fakeDeps());
  const adapter = agentWithVerdict('CRITERION 1: YES - c is present\nVERDICT: PASS');
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(r.status, 'done');
  assert.equal(r.iterations, 1);
});

test('self-declare verify pass runs read-only tools', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-verify-ro-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  initGoalLoop(fakeDeps());
  let verifyToolMode = null;
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (opts.toolMode === 'read-only') { verifyToolMode = opts.toolMode; return { output: 'CRITERION 1: YES - ok\nVERDICT: PASS', exitCode: 0, durationMs: 1 }; }
      return { output: DONE, exitCode: 0, durationMs: 5 };
    },
  };
  await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(verifyToolMode, 'read-only');
});
