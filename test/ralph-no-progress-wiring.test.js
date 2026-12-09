/**
 * The productivity check must be WIRED, not merely written (2026-08-06).
 *
 * `ralph-no-progress.test.js` covers the pure helpers. It does NOT cover the loop
 * that calls them -- verified by deleting `|| !productive` from the failure
 * condition and watching all 105 ralph tests still pass. That is precisely the
 * "plumbing that delivers nothing" shape this whole day has been about, so the
 * wiring gets its own test.
 *
 * Runs the REAL `runRalphLoop` against a fake AgentAdapter in a real git repo.
 * No model, no network, ~instant.
 *
 * Note on the fixture: the PRD has TWO stories on purpose. Once every incomplete
 * story is blocked the loop calls `process.exit(1)`, which would kill the test
 * runner; a second unblocked story keeps it alive so the state file can be read.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { runRalphLoop } from '../scripts/ralph/ralph.ts';

const CANONICAL_PROMPT = path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md');

let tmp;

const PRD = [
  '# PRD: Probe',
  '',
  '### US-001: Write the spec [Priority: 1]',
  '- [ ] produce spec.md',
  '',
  '### US-002: Later [Priority: 2]',
  '- [ ] something else',
  '',
].join('\n');

function setup() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-wiring-'));
  fs.writeFileSync(path.join(tmp, 'prd.md'), PRD, 'utf8');
  const git = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore', windowsHide: true });
  git('init'); git('config', 'user.email', 't@l'); git('config', 'user.name', 'wiring');
  git('add', '-A'); git('commit', '-m', 'seed');
}

function config(agentExecute, over = {}) {
  return {
    agent: { name: 'fake', isAvailable: async () => true, execute: agentExecute },
    prdPath: path.join(tmp, 'prd.md'),
    promptPath: CANONICAL_PROMPT,
    progressPath: path.join(tmp, 'progress.md'),
    maxIterations: 3,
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

/**
 * `runRalphLoop` calls `process.exit(1)` when it reaches max iterations, which
 * would kill the test runner. Trap it as a throw instead. The max-iterations exit
 * is OUTSIDE the per-iteration try/catch, so it propagates cleanly out.
 */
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

const readState = () => {
  const p = path.join(tmp, 'ralph-state.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
};

describe('runRalphLoop counts an unproductive iteration as a failure', () => {
  beforeEach(setup);
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('records failures for an agent that exits 0 and writes NOTHING', async () => {
    // The exact observed pathology: clean exit, no checkbox, no file.
    await runTrapped(config(async () => ({ output: 'I looked around.', exitCode: 0, durationMs: 10 })));

    const st = readState();
    assert.equal(st['US-001']?.failures, 3,
      `an idle-but-clean agent recorded ${st['US-001']?.failures ?? 0} failures instead of 3`);
    assert.equal(st['US-001']?.blocked, true,
      'the story never blocked, so STUCK could never fire -- this is the 6-empty-run bug');
  });

  it('records NOTHING against an agent that writes a real deliverable', async () => {
    let n = 0;
    await runTrapped(config(async () => {
      fs.writeFileSync(path.join(tmp, `spec-${++n}.md`), `content ${n}`, 'utf8');
      return { output: 'wrote the spec', exitCode: 0, durationMs: 10 };
    }));

    const st = readState();
    assert.ok(!st['US-001']?.failures,
      `a productive agent was penalised: ${JSON.stringify(st['US-001'])}`);
  });

  it('does NOT count runner artifacts as work', async () => {
    // Writing only the trace/progress/state files must not buy a pass, or the
    // check is permanently green: the runner rewrites those every iteration.
    await runTrapped(config(async () => {
      fs.appendFileSync(path.join(tmp, 'trace.jsonl'), '{"a":1}\n', 'utf8');
      fs.appendFileSync(path.join(tmp, 'progress.md'), '\nnoise\n', 'utf8');
      return { output: 'busy doing nothing', exitCode: 0, durationMs: 10 };
    }));

    assert.equal(readState()['US-001']?.blocked, true,
      'runner artifacts were accepted as evidence of work');
  });

  it('accepts a ticked checkbox as progress even with no other file change', async () => {
    // Partial progress on a multi-box story is legitimate work.
    let done = false;
    await runTrapped(config(async () => {
      if (!done) {
        const p = path.join(tmp, 'prd.md');
        fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('- [ ] produce spec.md', '- [x] produce spec.md'), 'utf8');
        done = true;
      }
      return { output: 'ticked it', exitCode: 0, durationMs: 10 };
    }), );

    const st = readState();
    assert.ok(!st['US-001']?.blocked, `story blocked despite completing: ${JSON.stringify(st)}`);
  });

  it('does not penalise anything when git cannot be read (noGit)', async () => {
    // changedFiles === null means "unknown", not "nothing happened".
    await runTrapped(config(
      async () => ({ output: 'no git here', exitCode: 0, durationMs: 10 }),
      { noGit: true },
    ));

    assert.ok(!readState()['US-001']?.blocked,
      'an unknown diff was treated as proof of idleness');
  });
});

/**
 * PRD-mode progress memory is WIRED into the real prompt (2026-08-06, spike).
 *
 * buildProgressMemory has its own pure tests. This proves the loop actually
 * substitutes it into {{PROGRESS}} instead of the whole file -- the same
 * "plumbing that delivers nothing" guard the file above exists for. Mutation
 * check: revert the {{PROGRESS}} replace to `progressContent` and the OLDEST
 * assertion goes red.
 */
describe('runRalphLoop bounds {{PROGRESS}} through buildProgressMemory', () => {
  beforeEach(setup);
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('injects Codebase Patterns + recent tail, and drops the oldest, on a long log', async () => {
    const filler = ('FILLER old padding line to push the log well past the 4000-char cap\n').repeat(120);
    const progress = [
      '# Progress Log',
      '',
      '## Codebase Patterns',
      '- PATTERN_MARKER routes live in src/routes',
      '',
      '## Iteration 1',
      'OLDEST_MARKER the very first work done',
      filler,
      '## Iteration 999',
      'RECENT_MARKER the newest work done',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(tmp, 'progress.md'), progress, 'utf8');

    const prompts = [];
    await runTrapped(config(async ({ prompt }) => {
      prompts.push(prompt);
      return { output: 'looked around', exitCode: 0, durationMs: 10 };
    }));

    const p = prompts[0];
    assert.ok(p, 'no prompt was captured');
    assert.ok(p.includes('PATTERN_MARKER'), 'Codebase Patterns section was lost from the prompt');
    assert.ok(p.includes('RECENT_MARKER'), 'the recent tail was lost from the prompt');
    assert.ok(!p.includes('OLDEST_MARKER'),
      'the whole progress.md was injected -- buildProgressMemory is not wired');
  });

  it('leaves a SHORT log byte-identical in the prompt (no regression)', async () => {
    const progress = '# Progress Log\n\n## Iteration 1\nSHORT_MARKER small log kept whole.\n';
    fs.writeFileSync(path.join(tmp, 'progress.md'), progress, 'utf8');

    const prompts = [];
    await runTrapped(config(async ({ prompt }) => {
      prompts.push(prompt);
      return { output: 'x', exitCode: 0, durationMs: 10 };
    }));

    assert.ok(prompts[0].includes('SHORT_MARKER small log kept whole.'),
      'a short log was altered -- short runs must be unchanged');
  });
});

/**
 * The guardrails-append instruction (memory #1) must stay in PROMPT.md, or the
 * only durable cross-run lesson channel silently vanishes. It shipped, was
 * verified accumulating in real runs, and this pins it against regression.
 */
describe('PROMPT.md keeps the guardrails-append step', () => {
  it('still instructs the agent to append a lesson to guardrails.md', () => {
    const prompt = fs.readFileSync(CANONICAL_PROMPT, 'utf8');
    assert.match(prompt, /append one line to `guardrails\.md`/,
      'the guardrails-append instruction was removed -- lessons no longer persist');
    assert.match(prompt, /\(iter \{\{ITERATION\}\}\)/,
      'the guardrail line format lost its iteration stamp');
  });
});
