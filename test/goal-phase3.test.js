import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { assessStall, runGoalLoop, initGoalLoop } from '../scripts/ralph/goal-loop.ts';

const GOAL_PROMPT_PATH = path.resolve('scripts/ralph/GOAL-PROMPT.md');
const OPTS = { stuckThreshold: 3, recoveryBudget: 1 };

// ---------------------------------------------------------------------------
// assessStall (pure)
// ---------------------------------------------------------------------------

test('assessStall: fresh signals -> none', () => {
  assert.equal(assessStall({ noImprovement: 0, noChange: 0, repeatedReason: 0, recoveryUsed: 0 }, OPTS).phase, 'none');
});

test('assessStall: below threshold -> none', () => {
  assert.equal(assessStall({ noImprovement: 2, noChange: 0, repeatedReason: 0, recoveryUsed: 0 }, OPTS).phase, 'none');
});

test('assessStall: flat score at threshold, budget left -> recover', () => {
  const r = assessStall({ noImprovement: 3, noChange: 0, repeatedReason: 0, recoveryUsed: 0 }, OPTS);
  assert.equal(r.phase, 'recover');
  assert.match(r.note, /score/i);
});

test('assessStall: at threshold, budget spent -> stuck', () => {
  assert.equal(assessStall({ noImprovement: 4, noChange: 0, repeatedReason: 0, recoveryUsed: 1 }, OPTS).phase, 'stuck');
});

test('assessStall: no-change at threshold -> recover, note mentions changes', () => {
  const r = assessStall({ noImprovement: 0, noChange: 3, repeatedReason: 0, recoveryUsed: 0 }, OPTS);
  assert.equal(r.phase, 'recover');
  assert.match(r.note, /change/i);
});

test('assessStall: repeated reason at threshold -> recover', () => {
  assert.equal(assessStall({ noImprovement: 0, noChange: 0, repeatedReason: 3, recoveryUsed: 0 }, OPTS).phase, 'recover');
});

// ---------------------------------------------------------------------------
// Loop wiring
// ---------------------------------------------------------------------------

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
    maxIterations: 12, timeoutMs: 10000, delayMs: 0, stuckThreshold: 3,
    judge: false, dryRun: false, verbose: false, verifyEdits: false, ...overrides,
  };
}

test('self-declare mode: a never-changing run reaches STUCK instead of max_iterations', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp3-stuck-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  // git status --porcelain returns empty -> the agent changed nothing.
  initGoalLoop(fakeDeps({ spawnAndCapture: async () => ({ output: '', exitCode: 0, durationMs: 1 }) }));
  const adapter = { name: 'fake', isAvailable: async () => true, execute: async () => ({ output: 'still working, not done', exitCode: 0, durationMs: 5 }) };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(r.status, 'stuck');
  assert.ok(fs.existsSync(path.join(dir, 'STUCK')));
  assert.ok(r.iterations < 12, `should stuck before max, got ${r.iterations}`);
});

test('resume after STUCK resets stall counters (no instant re-STUCK)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp3-resume-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  // Prior run ended STUCK: stale counters at/over threshold + a STUCK marker.
  fs.writeFileSync(path.join(dir, 'goal-state.json'), JSON.stringify({
    iterations: 3, bestScore: null, noImprovement: 0,
    noChange: 5, repeatedReason: 5, recoveryUsed: 1,
    lastReason: 'not declared done', stallNote: '', history: [],
  }));
  fs.writeFileSync(path.join(dir, 'STUCK'), 'stalled earlier\n');
  // git status empty -> no-change signal fires again if counters were NOT reset.
  initGoalLoop(fakeDeps({ spawnAndCapture: async () => ({ output: '', exitCode: 0, durationMs: 1 }) }));
  const adapter = { name: 'fake', isAvailable: async () => true, execute: async () => ({ output: 'still working', exitCode: 0, durationMs: 5 }) };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath, { maxIterations: 6, stuckThreshold: 3 }), agent: adapter });
  // Without the reset it would re-STUCK on the first resumed iteration (iteration 4).
  assert.equal(r.status, 'max_iterations');
});

test('nonzero-exit output tail is fed into the recovery stall note', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp3-tail-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  const prompts = [];
  initGoalLoop(fakeDeps({ spawnAndCapture: async () => ({ output: '', exitCode: 0, durationMs: 1 }) }));
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async ({ prompt }) => { prompts.push(prompt); return { output: 'error happened FAILMARKER-XYZ', exitCode: 1, durationMs: 5 }; },
  };
  await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.ok(prompts.some((p) => p.includes('FAILMARKER-XYZ')), 'a later prompt should carry the failing output tail in the stall note');
});
