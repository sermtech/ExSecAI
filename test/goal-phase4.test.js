import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseGoalSpec, runGoalLoop, initGoalLoop } from '../scripts/ralph/goal-loop.ts';
import { piRunnerToolsExpr, claudeArgsForToolMode } from '../scripts/ralph/ralph.ts';

const GOAL_PROMPT_PATH = path.resolve('scripts/ralph/GOAL-PROMPT.md');
const DONE = '### Done evidence\n- [c] VERIFIED: ok\n<goal>DONE</goal>';

function writeSpec(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp4-'));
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
    maxIterations: 6, timeoutMs: 10000, delayMs: 0, stuckThreshold: 3,
    judge: false, dryRun: false, verbose: false, verifyEdits: false, ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Issue 5: parseGoalSpec Recon
// ---------------------------------------------------------------------------

test('parseGoalSpec parses ## Recon true', () => {
  assert.equal(parseGoalSpec(writeSpec('## Goal\nG\n\n## Success Criteria\n- c\n\n## Recon\ntrue\n')).recon, true);
});

test('parseGoalSpec recon false when absent', () => {
  assert.equal(parseGoalSpec(writeSpec('## Goal\nG\n\n## Success Criteria\n- c\n')).recon, false);
});

// ---------------------------------------------------------------------------
// Issue 5: Pi runner tool-selection (enforcement wiring, pure)
// ---------------------------------------------------------------------------

test('piRunnerToolsExpr read-only selects readOnlyTools, never codingTools/subagent', () => {
  const expr = piRunnerToolsExpr('read-only', true);
  assert.equal(expr, 'readOnlyTools');
  assert.doesNotMatch(expr, /codingTools/);
  assert.doesNotMatch(expr, /_spawnSubagentTool/);
});

test('piRunnerToolsExpr coding mode preserves existing behavior', () => {
  assert.equal(piRunnerToolsExpr('coding', false), 'codingTools');
  assert.equal(piRunnerToolsExpr('coding', true), '[...codingTools, _spawnSubagentTool]');
  // default (undefined) is coding
  assert.equal(piRunnerToolsExpr(undefined, false), 'codingTools');
});

// ---------------------------------------------------------------------------
// Issue 5: loop wiring
// ---------------------------------------------------------------------------

test('recon-enabled fresh run: first pass is read-only, findings seed iteration 2', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp4-run-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Recon\ntrue\n');
  initGoalLoop(fakeDeps());
  const seen = [];
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seen.push({ toolMode: opts.toolMode, prompt: opts.prompt });
      if (seen.length === 1) return { output: '### Recon findings\n- Facts: RECON-FACT-77\n- First step: do it', exitCode: 0, durationMs: 5 };
      return { output: DONE, exitCode: 0, durationMs: 5 };
    },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(r.status, 'done');
  assert.equal(seen[0].toolMode, 'read-only', 'recon pass must request read-only tools');
  assert.match(seen[0].prompt, /READ-ONLY/, 'recon pass must use the recon prompt');
  assert.notEqual(seen[1].toolMode, 'read-only', 'second pass must not be read-only');
  const progress = fs.readFileSync(path.join(dir, 'progress.md'), 'utf8');
  assert.match(progress, /RECON-FACT-77/, 'findings must be written to progress.md by the loop');
  assert.match(seen[1].prompt, /RECON-FACT-77/, 'iteration 2 must see the recon findings');
});

test('resumed run (iterations > 0) never runs recon', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp4-resume-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Recon\ntrue\n');
  fs.writeFileSync(path.join(dir, 'goal-state.json'), JSON.stringify({ iterations: 2, history: [] }));
  initGoalLoop(fakeDeps());
  const seen = [];
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seen.push(opts.prompt);
      return { output: DONE, exitCode: 0, durationMs: 5 };
    },
  };
  await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.ok(!seen.some((p) => /RECON/i.test(p)), 'resumed run must not perform a recon pass');
});

test('recon with a non-pi adapter logs the enforcement-limitation line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goalp4-claude-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n\n## Recon\ntrue\n');
  const logs = [];
  const orig = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };
  initGoalLoop(fakeDeps());
  const adapter = {
    name: 'claude', isAvailable: async () => true,
    execute: async (opts) => (opts.toolMode === 'read-only'
      ? { output: '### Recon findings\n- Facts: x', exitCode: 0, durationMs: 5 }
      : { output: DONE, exitCode: 0, durationMs: 5 }),
  };
  try {
    await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  } finally {
    console.log = orig;
  }
  assert.ok(logs.some((l) => /enforcement is prompt-level/i.test(l)), 'expected an enforcement-limitation warning for claude');
});

// --- ClaudeAdapter tool restriction (verifier-isolation hole, fixed 2026-08-05) ---
//
// goal-loop asks for toolMode:"read-only" for the independent completion verifier
// and the recon pass. PiAdapter honoured it; ClaudeAdapter ignored it and always
// ran with --dangerously-skip-permissions and full write tools, so the agent
// checking the work had the same powers as the agent that did it.
// Probed against claude 2.1.219: --allowedTools "Read,Grep,Glob" WITHOUT
// --dangerously-skip-permissions completes unattended (exit 0), reads fine, and
// declines a write without hanging.

test('claudeArgsForToolMode: read-only drops skip-permissions and allowlists read tools', () => {
  const args = claudeArgsForToolMode('read-only', undefined);
  assert.ok(!args.includes('--dangerously-skip-permissions'),
    'a read-only verifier must not run with permission checks bypassed');
  const i = args.indexOf('--allowedTools');
  assert.ok(i >= 0, 'must pass an allowlist');
  const allow = args[i + 1];
  for (const t of ['Read', 'Grep', 'Glob']) assert.ok(allow.includes(t), `allowlist must include ${t}`);
  for (const t of ['Write', 'Edit', 'Bash']) assert.ok(!allow.includes(t), `allowlist must NOT include ${t}`);
});

test('claudeArgsForToolMode: coding mode is unchanged', () => {
  const args = claudeArgsForToolMode('coding', undefined);
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--allowedTools'));
});

test('claudeArgsForToolMode: undefined toolMode behaves as coding (back-compat)', () => {
  assert.deepEqual(claudeArgsForToolMode(undefined, undefined), claudeArgsForToolMode('coding', undefined));
});

test('claudeArgsForToolMode: model spec keeps only the id, in both modes', () => {
  for (const mode of ['coding', 'read-only']) {
    const args = claudeArgsForToolMode(mode, 'anthropic/claude-opus-4-6');
    const i = args.indexOf('--model');
    assert.ok(i >= 0);
    assert.equal(args[i + 1], 'claude-opus-4-6');
  }
});
