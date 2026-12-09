import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  extractLatestHandoff,
  guardrailsBudgetNote,
  criteriaList,
  extractDoneEvidence,
  decideCompletion,
  runGoalLoop,
  initGoalLoop,
} from '../scripts/ralph/goal-loop.ts';

const GOAL_PROMPT_PATH = path.resolve('scripts/ralph/GOAL-PROMPT.md');

function fakeDeps(overrides = {}) {
  return {
    spawnAndCapture: async () => ({ output: '{"passed": false, "score": 1, "message": "m"}', exitCode: 0, durationMs: 1 }),
    ensureGitRepo: () => {},
    gitCheckpoint: () => {},
    initProgressFile: (p) => { if (!fs.existsSync(p)) fs.writeFileSync(p, '# Progress\n'); },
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

const DONE_BLOCK = [
  '### Done evidence',
  '- [hello.txt exists] VERIFIED: ran ls, file present',
  '<goal>DONE</goal>',
].join('\n');

// ---------------------------------------------------------------------------
// Issue 1: extractLatestHandoff (pure)
// ---------------------------------------------------------------------------

test('extractLatestHandoff picks the last of multiple blocks', () => {
  const progress = [
    '# Progress', '',
    '### Handoff (iteration 1)',
    '- Intent: first', '- Next step: do B', '',
    '## Iteration 2', 'stuff',
    '### Handoff (iteration 2)',
    '- Intent: second', '- Next step: do C', '',
  ].join('\n');
  const r = extractLatestHandoff(progress);
  assert.ok(r);
  assert.equal(r.iteration, 2);
  assert.match(r.block, /Intent: second/);
  assert.doesNotMatch(r.block, /Intent: first/);
});

test('extractLatestHandoff returns null when absent', () => {
  assert.equal(extractLatestHandoff('# Progress\nno handoff here\n'), null);
});

test('extractLatestHandoff ignores fenced code blocks', () => {
  const progress = [
    '# Progress',
    '```md',
    '### Handoff (iteration 9)',
    '- Intent: fake inside fence',
    '```',
    'real text',
  ].join('\n');
  assert.equal(extractLatestHandoff(progress), null);
});

test('extractLatestHandoff caps at 2000 chars and preserves Next step', () => {
  const filler = 'x'.repeat(3000);
  const progress = [
    '### Handoff (iteration 5)',
    '- Intent: ' + filler,
    '- Next step: THE-EXACT-NEXT-ACTION',
  ].join('\n');
  const r = extractLatestHandoff(progress);
  assert.ok(r);
  assert.ok(r.block.length <= 2100, `block too long: ${r.block.length}`);
  assert.match(r.block, /THE-EXACT-NEXT-ACTION/);
});

// ---------------------------------------------------------------------------
// Issue 2: guardrailsBudgetNote (pure)
// ---------------------------------------------------------------------------

test('guardrailsBudgetNote empty under both caps', () => {
  assert.equal(guardrailsBudgetNote('- a\n- b\n', 4000, 60), '');
});

test('guardrailsBudgetNote fires over char cap', () => {
  const note = guardrailsBudgetNote('x'.repeat(5000), 4000, 60);
  assert.match(note, /over budget/i);
});

test('guardrailsBudgetNote fires over line cap', () => {
  const many = Array.from({ length: 70 }, (_, i) => `- lesson ${i}`).join('\n');
  const note = guardrailsBudgetNote(many, 4000, 60);
  assert.match(note, /over budget/i);
});

// ---------------------------------------------------------------------------
// Issue 3a: criteriaList + extractDoneEvidence (pure)
// ---------------------------------------------------------------------------

test('criteriaList counts bullet lines, minimum 1', () => {
  assert.equal(criteriaList('- a\n- b\n* c').length, 3);
  assert.equal(criteriaList('no bullets here').length, 1);
});

test('extractDoneEvidence valid when enough VERIFIED lines', () => {
  const out = [
    'blah',
    '### Done evidence',
    '- [c1] VERIFIED: ran test, green',
    '- [c2] VERIFIED: checked file',
    '<goal>DONE</goal>',
  ].join('\n');
  const r = extractDoneEvidence(out, 2);
  assert.equal(r.valid, true);
});

test('extractDoneEvidence invalid when too few lines', () => {
  const out = '### Done evidence\n- [c1] VERIFIED: x\n';
  const r = extractDoneEvidence(out, 2);
  assert.equal(r.valid, false);
});

test('extractDoneEvidence invalid when block absent', () => {
  assert.equal(extractDoneEvidence('just <goal>DONE</goal>', 1).valid, false);
});

// Regression: real haiku (live smoke 2026-07-11) emitted VERIFIED lines WITHOUT
// the [criterion] brackets the prompt showed, and the strict regex rejected an
// otherwise-valid DONE -> self-declare goals would never complete.
test('extractDoneEvidence accepts bracket-less VERIFIED lines (real model format)', () => {
  const out = [
    '<goal>DONE</goal>', '',
    '### Done evidence',
    '- greeting.txt exists and contains "hello world" VERIFIED: Read returned "hello world" on line 1',
    '- count.txt exists and contains 42 VERIFIED: Read returned "42" on line 1',
  ].join('\n');
  assert.equal(extractDoneEvidence(out, 2).valid, true);
});

test('extractDoneEvidence ignores a header inside a code fence', () => {
  const out = [
    '```',
    '### Done evidence',
    '- [c1] VERIFIED: fenced, should not count',
    '```',
  ].join('\n');
  assert.equal(extractDoneEvidence(out, 1).valid, false);
});

// ---------------------------------------------------------------------------
// Issue 3a: decideCompletion dual-gate
// ---------------------------------------------------------------------------

test('self-declare with valid evidence completes; invalid does not', () => {
  const ok = decideCompletion({
    hasEvaluator: false, hasJudge: false, agentClaimedDone: true,
    evalResult: null, judgeVerdict: null, selfDeclareEvidenceValid: true,
  });
  assert.equal(ok.done, true);
  const bad = decideCompletion({
    hasEvaluator: false, hasJudge: false, agentClaimedDone: true,
    evalResult: null, judgeVerdict: null, selfDeclareEvidenceValid: false,
  });
  assert.equal(bad.done, false);
  assert.match(bad.reason, /evidence/i);
});

test('evaluator branch ignores the evidence field', () => {
  const r = decideCompletion({
    hasEvaluator: true, hasJudge: false, agentClaimedDone: true,
    evalResult: { passed: true, score: 100, message: 'ok' }, judgeVerdict: null,
    selfDeclareEvidenceValid: false,
  });
  assert.equal(r.done, true);
});

// ---------------------------------------------------------------------------
// Issue 1 + 2 loop wiring
// ---------------------------------------------------------------------------

test('prompt contains the latest handoff when present', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-ho-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nWrite hello.txt\n\n## Success Criteria\n- hello.txt exists\n');
  const progressPath = path.join(dir, 'progress.md');
  fs.writeFileSync(progressPath, [
    '# Progress', '',
    '### Handoff (iteration 1)',
    '- Intent: seed', '- Next step: UNIQUE-HANDOFF-MARKER-42', '',
  ].join('\n'));
  initGoalLoop(fakeDeps({ initProgressFile: () => {} }));
  let seen = '';
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seen = opts.prompt; return { output: DONE_BLOCK, exitCode: 0, durationMs: 5 };
    },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath, { progressPath }), agent: adapter });
  assert.equal(r.status, 'done');
  assert.match(seen, /UNIQUE-HANDOFF-MARKER-42/);
});

test('prompt falls back to raw tail with a warning when handoff missing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-noho-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nWrite hello.txt\n\n## Success Criteria\n- hello.txt exists\n');
  const progressPath = path.join(dir, 'progress.md');
  fs.writeFileSync(progressPath, '# Progress\nRAW-TAIL-CONTENT-NO-HANDOFF\n');
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); };
  initGoalLoop(fakeDeps({ initProgressFile: () => {} }));
  let seen = '';
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seen = opts.prompt; return { output: DONE_BLOCK, exitCode: 0, durationMs: 5 };
    },
  };
  try {
    const r = await runGoalLoop({ ...baseConfig(dir, goalPath, { progressPath }), agent: adapter });
    assert.equal(r.status, 'done');
  } finally {
    console.log = origLog;
  }
  assert.match(seen, /RAW-TAIL-CONTENT-NO-HANDOFF/);
  assert.ok(logs.some((l) => /handoff/i.test(l)), 'expected a handoff fallback warning');
});

// Live smoke (2026-07-11) showed real models routinely OMIT the handoff block on
// both completing and mid-run turns, so carry-forward is the raw tail in practice.
// The tail must stay generous (>= the pre-handoff 3000) or long runs lose memory.
test('raw-tail carry-forward stays generous when the model omits the handoff', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-tail-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nWrite hello.txt\n\n## Success Criteria\n- hello.txt exists\n');
  const progressPath = path.join(dir, 'progress.md');
  // MARKER sits ~2000 chars from the end: past the shrunk 1200 cap, within 3000.
  fs.writeFileSync(progressPath, 'MARKER-DEEP-2600\n' + 'x'.repeat(2000));
  initGoalLoop(fakeDeps({ initProgressFile: () => {} }));
  let seen = '';
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seen = opts.prompt; return { output: DONE_BLOCK, exitCode: 0, durationMs: 5 };
    },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath, { progressPath }), agent: adapter });
  assert.equal(r.status, 'done');
  assert.match(seen, /MARKER-DEEP-2600/, 'raw-tail carry-forward must reach past 1200 chars back');
});

test('prompt includes the consolidation directive when guardrails.md is over budget', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-gr-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nG\n\n## Success Criteria\n- c\n');
  const bigGuard = Array.from({ length: 70 }, (_, i) => `- lesson ${i} (iter ${i})`).join('\n');
  fs.writeFileSync(path.join(dir, 'guardrails.md'), bigGuard);
  // assembleGuardrails that concatenates non-empty layer contents so we can inspect.
  const assemble = (layers) => layers.filter(([, c]) => c).map(([l, c]) => `### ${l}\n${c}`).join('\n\n');
  initGoalLoop(fakeDeps({ assembleGuardrails: assemble }));
  let seen = '';
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      seen = opts.prompt; return { output: '### Done evidence\n- [c] VERIFIED: ok\n<goal>DONE</goal>', exitCode: 0, durationMs: 5 };
    },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(r.status, 'done');
  assert.match(seen, /over budget/i);
});

test('self-declare: bare DONE continues, DONE+evidence completes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-dual-'));
  const goalPath = path.join(dir, 'goal.md');
  fs.writeFileSync(goalPath, '## Goal\nWrite hello.txt\n\n## Success Criteria\n- hello.txt exists\n');
  initGoalLoop(fakeDeps());
  let calls = 0;
  const adapter = {
    name: 'fake', isAvailable: async () => true,
    execute: async (opts) => {
      if (/VERDICT/.test(opts.prompt)) return { output: 'CRITERION 1: YES\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
      calls++;
      // iter 1: bare DONE (must NOT complete); iter 2: DONE + evidence (completes)
      return { output: calls >= 2 ? DONE_BLOCK : 'did it <goal>DONE</goal>', exitCode: 0, durationMs: 5 };
    },
  };
  const r = await runGoalLoop({ ...baseConfig(dir, goalPath), agent: adapter });
  assert.equal(r.status, 'done');
  assert.equal(r.iterations, 2);
});

// ---------------------------------------------------------------------------
// GOAL-PROMPT.md template regression guards
// ---------------------------------------------------------------------------

test('GOAL-PROMPT.md instructs handoff, guardrail append, and done-evidence', () => {
  const tpl = fs.readFileSync(GOAL_PROMPT_PATH, 'utf8');
  assert.match(tpl, /\{\{HANDOFF\}\}/, 'HANDOFF placeholder missing');
  assert.match(tpl, /### Handoff/, 'handoff format missing');
  assert.match(tpl, /guardrails\.md/, 'guardrails append instruction missing');
  assert.match(tpl, /\(iter N\)/, 'guardrail append format marker missing');
  assert.match(tpl, /### Done evidence/, 'done-evidence block missing');
});
