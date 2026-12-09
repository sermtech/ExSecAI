/**
 * PRD `Review: llm-judge` must be able to CHANGE the outcome (2026-09-24).
 *
 * Before this, a FAIL verdict only rewrote the iteration's exit code: the agent
 * had already ticked the boxes, so the story was recorded as a success and never
 * run again; on the last story the judge did not run at all. The judge also saw
 * only the last 2000 chars of the worker's chat, never the files, and always ran
 * on the `claude` CLI regardless of the loop's harness or model.
 *
 * Runs the REAL runRalphLoop against a fake AgentAdapter in a real git repo.
 * The fake answers a read-only call as the judge and a coding call as the worker.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { runRalphLoop, parsePrdDefaults } from '../scripts/ralph/ralph.ts';

const CANONICAL_PROMPT = path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md');
const WORKER_CLAIM = 'WORKER-CLAIMS-EVERYTHING-IS-PERFECT';

let tmp;

function setup(prd) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-judge-'));
  fs.writeFileSync(path.join(tmp, 'prd.md'), prd, 'utf8');
  const git = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore', windowsHide: true });
  git('init'); git('config', 'user.email', 't@l'); git('config', 'user.name', 'judge');
  git('add', '-A'); git('commit', '-m', 'seed');
}

const TWO_STORIES = [
  '# PRD: Judge probe',
  '',
  '### US-001: Write the essay [Priority: 1]',
  'Review: llm-judge',
  '- [ ] essay.md exists and argues one clear thesis',
  '',
  '### US-002: Later [Priority: 2]',
  '- [ ] something else',
  '',
].join('\n');

const ONE_STORY = [
  '# PRD: Judge probe',
  '',
  '### US-001: Write the essay [Priority: 1]',
  'Review: llm-judge',
  '- [ ] essay.md exists and argues one clear thesis',
  '',
].join('\n');

/** Worker ticks US-001 and writes the file; judge returns the given verdict. */
function fakeAgent(verdictText, calls) {
  return async (opts) => {
    calls.push(opts);
    if (opts.toolMode === 'read-only') {
      return { output: verdictText, exitCode: 0, durationMs: 1 };
    }
    fs.writeFileSync(path.join(tmp, 'essay.md'), 'an essay', 'utf8');
    const p = path.join(tmp, 'prd.md');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('- [ ] essay.md', '- [x] essay.md'), 'utf8');
    return { output: WORKER_CLAIM, exitCode: 0, durationMs: 1 };
  };
}

function config(execute, over = {}) {
  return {
    agent: { name: 'fake', isAvailable: async () => true, execute },
    prdPath: path.join(tmp, 'prd.md'),
    promptPath: CANONICAL_PROMPT,
    progressPath: path.join(tmp, 'progress.md'),
    maxIterations: 1,
    timeoutMs: 5000,
    delayMs: 0,
    completionSignal: '<promise>COMPLETE</promise>',
    dryRun: false,
    verbose: false,
    verifyEdits: false,
    stuckThreshold: 3,
    ...over,
  };
}

async function runTrapped(cfg) {
  const realExit = process.exit;
  process.exit = ((code) => { throw new Error(`__exit:${code}`); });
  try {
    await runRalphLoop(cfg);
  } catch (err) {
    if (!/^__exit:/.test(err.message)) throw err;
  } finally {
    process.exit = realExit;
  }
}

const readPrd = () => fs.readFileSync(path.join(tmp, 'prd.md'), 'utf8');
const readState = () => {
  const p = path.join(tmp, 'ralph-state.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
};
const FAIL = 'CRITERION 1: NO - essay.md has no thesis\nVERDICT: FAIL';
const PASS = 'CRITERION 1: YES - thesis stated in paragraph 1\nVERDICT: PASS';

describe('PRD llm-judge verdict changes the outcome', () => {
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('FAIL reopens the ticked boxes, records a failure, and tells the next iteration why', async () => {
    setup(TWO_STORIES);
    const calls = [];
    await runTrapped(config(fakeAgent(FAIL, calls)));

    assert.match(readPrd(), /- \[ \] essay\.md/, 'judge FAIL left the story ticked, so it would never rerun');
    assert.equal(readState()['US-001']?.failures, 1, 'judge FAIL was not recorded as a failure');
    const progress = fs.readFileSync(path.join(tmp, 'progress.md'), 'utf8');
    assert.match(progress, /Judge verdict.*US-001.*FAIL/, 'next iteration is not told the judge failed');
    assert.match(progress, /no thesis/, 'the verifier reason is not carried forward');
  });

  it('PASS keeps the story complete', async () => {
    setup(TWO_STORIES);
    await runTrapped(config(fakeAgent(PASS, [])));
    assert.match(readPrd(), /- \[x\] essay\.md/);
    assert.ok(!readState()['US-001']?.failures, 'a judge PASS was penalised');
  });

  it('judges the LAST story too, instead of skipping it because the PRD looks complete', async () => {
    setup(ONE_STORY);
    const calls = [];
    await runTrapped(config(fakeAgent(FAIL, calls)));
    assert.ok(calls.some((c) => c.toolMode === 'read-only'), 'the judge never ran on the final story');
    assert.match(readPrd(), /- \[ \] essay\.md/, 'final story stayed ticked despite a judge FAIL');
  });

  it('the judge is a read-only verifier of the workspace, not a reader of the chat tail', async () => {
    setup(TWO_STORIES);
    const calls = [];
    await runTrapped(config(fakeAgent(PASS, calls)));
    const judge = calls.find((c) => c.toolMode === 'read-only');
    assert.ok(judge, 'no read-only judge call');
    assert.ok(!judge.prompt.includes(WORKER_CLAIM), 'judge was handed the worker\'s own claims');
    assert.match(judge.prompt, /essay\.md exists and argues one clear thesis/, 'criteria missing from judge prompt');
  });

  it('runs the judge on Judge-Model from ## Defaults', async () => {
    setup(TWO_STORIES.replace('# PRD: Judge probe', '# PRD: Judge probe\n\n## Defaults\nJudge-Model: other/independent-model\n'));
    const calls = [];
    await runTrapped(config(fakeAgent(PASS, calls), { modelSpec: 'worker/model' }));
    const judge = calls.find((c) => c.toolMode === 'read-only');
    assert.equal(judge.modelSpec, 'other/independent-model');
    const worker = calls.find((c) => c.toolMode !== 'read-only');
    assert.equal(worker.modelSpec, 'worker/model', 'Judge-Model leaked into the worker');
  });
});

describe('judge reasons survive harness noise', () => {
  // Found by the 2026-09-24 Pi smoke run: pi prints extension banners before the
  // model's text, and the reason was the first 300 chars of the output, so the
  // banner ate the start of the reasons the next iteration needs.
  const BANNER = '[openai-fixed] Extension loaded. Debug: OFF (set OPENAI_FIXED_DEBUG=1)\n[background-process] Extension loaded.\n';

  it('the reason is the CRITERION and VERDICT lines, not the output head', async () => {
    const { parseCriterionJudgeResponse } = await import('../scripts/ralph/llm-judge.ts');
    const r = parseCriterionJudgeResponse(`${BANNER}Some preamble.\nCRITERION 1: NO - haiku.md has four lines\nCRITERION 2: YES - about the ocean\nVERDICT: FAIL\n`);
    assert.equal(r.pass, false);
    assert.equal(r.reasoning, 'CRITERION 1: NO - haiku.md has four lines\nCRITERION 2: YES - about the ocean\nVERDICT: FAIL');
  });

  it('a missing VERDICT reports the END of the output, where the model wrote', async () => {
    const { parseCriterionJudgeResponse } = await import('../scripts/ralph/llm-judge.ts');
    const r = parseCriterionJudgeResponse(`${BANNER}${'Weighing it up. '.repeat(10)}I could not decide about the criteria.`);
    assert.equal(r.pass, false);
    assert.match(r.reasoning, /could not decide about the criteria\.$/, 'the model\'s own words were cut off');
  });
});

describe('judge runtime resolution', () => {
  it('parses Judge-Model and Judge-Harness from ## Defaults', () => {
    const d = parsePrdDefaults('# P\n\n## Defaults\nModel: a/b\nJudge-Model: c/d\nJudge-Harness: claude\n\n### US-001: x\n');
    assert.deepEqual(d, { model: 'a/b', judgeModel: 'c/d', judgeHarness: 'claude' });
  });
});
