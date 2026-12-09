import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  parseGoalSpec,
  buildGoalJudgeEvidence,
  runGoalLoop,
  initGoalLoop,
} from '../scripts/ralph/goal-loop.ts';
import {
  buildCriterionJudgePrompt,
  parseCriterionJudgeResponse,
} from '../scripts/ralph/llm-judge.ts';

const GOAL_PROMPT_PATH = path.resolve('scripts/ralph/GOAL-PROMPT.md');
const DONE = '### Done evidence\n- [c] VERIFIED: checked, ok\n<goal>DONE</goal>';

function writeSpec(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp2-'));
  const p = path.join(dir, 'goal.md');
  fs.writeFileSync(p, content);
  return p;
}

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

// ---------------------------------------------------------------------------
// Issue 3b: preflight parsing
// ---------------------------------------------------------------------------

test('parseGoalSpec parses ## Preflight', () => {
  const spec = parseGoalSpec(writeSpec('## Goal\nG\n\n## Success Criteria\n- c\n\n## Preflight\nnode pf.js\n'));
  assert.equal(spec.preflight, 'node pf.js');
});

test('parseGoalSpec throws on Preflight + Verification together', () => {
  assert.throws(
    () => parseGoalSpec(writeSpec('## Goal\nG\n\n## Success Criteria\n- c\n\n## Preflight\nnode pf.js\n\n## Verification\nnode s.js\n')),
    /Preflight/,
  );
});

test('parseGoalSpec preflight empty when absent', () => {
  const spec = parseGoalSpec(writeSpec('## Goal\nG\n\n## Success Criteria\n- c\n'));
  assert.equal(spec.preflight, '');
});

// ---------------------------------------------------------------------------
// Issue 3d-lite: per-criterion judge prompt + parser (pure)
// ---------------------------------------------------------------------------

test('parseCriterionJudgeResponse: all YES + PASS passes', () => {
  const r = parseCriterionJudgeResponse('CRITERION 1: YES - ok\nCRITERION 2: YES - ok\nVERDICT: PASS');
  assert.equal(r.pass, true);
});

test('parseCriterionJudgeResponse: one NO fails even with VERDICT PASS', () => {
  const r = parseCriterionJudgeResponse('CRITERION 1: YES - ok\nCRITERION 2: NO - missing\nVERDICT: PASS');
  assert.equal(r.pass, false);
});

test('parseCriterionJudgeResponse: FAIL verdict fails', () => {
  assert.equal(parseCriterionJudgeResponse('CRITERION 1: YES - ok\nVERDICT: FAIL').pass, false);
});

test('parseCriterionJudgeResponse: missing VERDICT fails (fail-closed)', () => {
  assert.equal(parseCriterionJudgeResponse('some rambling with no verdict').pass, false);
});

test('buildCriterionJudgePrompt lists each criterion and demands the format', () => {
  const p = buildCriterionJudgePrompt('reach zero', ['a', 'b'], 'EVIDENCE-MARKER');
  assert.match(p, /VERDICT: PASS\|FAIL/);
  assert.match(p, /EVIDENCE-MARKER/);
});

// ---------------------------------------------------------------------------
// Issue 3d-lite: evidence widening (the verified truncation defect)
// ---------------------------------------------------------------------------

test('buildGoalJudgeEvidence keeps the agent output tail even when huge', () => {
  const bigOutput = 'x'.repeat(20000) + '\nAGENT-TAIL-MARKER';
  const ev = buildGoalJudgeEvidence(bigOutput, '### Done evidence\n- [c] VERIFIED: y', 'HANDOFF-CONTENT');
  assert.match(ev, /AGENT-TAIL-MARKER/, 'agent output tail must survive');
  assert.match(ev, /Done evidence/, 'done-evidence block included');
  assert.match(ev, /HANDOFF-CONTENT/, 'handoff included');
});

// ---------------------------------------------------------------------------
// Issue 3b loop wiring
// ---------------------------------------------------------------------------

test('judge mode: failing preflight blocks the judge and denies completion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp2-pfj-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Preflight\nnode pf.js\n');
  const agentPrompts = [];
  initGoalLoop(fakeDeps({
    spawnAndCapture: async (cmd, args) => {
      if ((args || []).some((a) => a.includes('pf.js'))) return { output: 'boom', exitCode: 1, durationMs: 1 };
      return { output: '', exitCode: 0, durationMs: 1 };
    },
  }));
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => { agentPrompts.push(opts.prompt); return { output: DONE, exitCode: 0, durationMs: 5 }; },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath, { judge: true }), agent: adapter });
  assert.equal(r.status, 'max_iterations');
  // The judge now runs via the configured agent (identified by VERDICT in its prompt).
  assert.ok(!agentPrompts.some((p) => /VERDICT/.test(p)), 'judge must not run when preflight fails');
});

test('self-declare mode: failing preflight denies a DONE + evidence claim', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp2-pfs-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Preflight\nnode pf.js\n');
  initGoalLoop(fakeDeps({
    spawnAndCapture: async () => ({ output: 'fail', exitCode: 1, durationMs: 1 }),
  }));
  const adapter = { name: 'fake', isAvailable: async () => true, execute: async () => ({ output: DONE, exitCode: 0, durationMs: 5 }) };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(r.status, 'max_iterations');
});

test('judge mode: judge runs via the configured agent in the goal dir, PASS completes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp2-cwd-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  let judgeCwd = null;
  initGoalLoop(fakeDeps());
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) { judgeCwd = opts.cwd; return { output: 'CRITERION 1: YES - ok\nVERDICT: PASS', exitCode: 0, durationMs: 1 }; }
      return { output: DONE, exitCode: 0, durationMs: 5 };
    },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath, { judge: true }), agent: adapter });
  assert.equal(r.status, 'done');
  assert.equal(judgeCwd, dir, 'judge must run in the goal workspace dir via the configured agent');
});
