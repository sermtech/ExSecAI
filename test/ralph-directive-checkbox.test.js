/**
 * A PRD directive written as a checkbox must be UNBUILDABLE (2026-09-24).
 * Spec: docs/plans/2026-09-24-ralph-directive-checkbox-trap.md
 *
 * `- [ ] Review: llm-judge` is parsed as an ordinary checkbox: the judge never
 * runs and the box deadlocks the story (or, ticked, claims a review that never
 * happened). Measured: 103 such lines in 18 of 71 real PRDs. The loops now
 * reject the shape at start-up, and reject any Review value but `llm-judge`.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { runRalphLoop, directiveErrors } from '../scripts/ralph/ralph.ts';
import { runGanLoop } from '../scripts/ralph/gan-loop.ts';

const RALPH_DIR = path.join(import.meta.dirname, '..', 'scripts', 'ralph');

const prd = (...storyLines) => ['# PRD: probe', '', '## Overview', '- [ ] Review: llm-judge outside a story is ignored', '', ...storyLines, ''].join('\n');

describe('directiveErrors (pure)', () => {
  it('flags an UNTICKED checkbox directive with story, line and the fix', () => {
    const errs = directiveErrors(prd(
      '### US-001: Essay [Priority: 1]',
      '- [ ] essay.md exists',
      '- [ ] Review: llm-judge -- tone is warm',
    ));
    assert.equal(errs.length, 1);
    assert.match(errs[0], /US-001/);
    assert.match(errs[0], /line 8\b/);
    assert.match(errs[0], /Review: llm-judge/);
    assert.match(errs[0], /- \[ \] tone is warm/, 'the fix must move the trailing text into a criterion');
  });

  it('flags a TICKED checkbox directive, because that judge never ran', () => {
    const errs = directiveErrors(prd('### US-002: X [Priority: 1]', '- [x] Review: llm-judge', '- [x] done'));
    assert.equal(errs.length, 1);
    assert.match(errs[0], /US-002/);
  });

  it('flags Model, Harness and Critic in checkbox form, indented too', () => {
    const errs = directiveErrors(prd(
      '### US-003: X [Priority: 1]',
      '- [ ] a real criterion',
      '- [ ] Model: anthropic/claude-haiku-4-5',
      '  - [ ] Harness: pi',
      '- [X] Critic: skip',
    ));
    assert.equal(errs.length, 3);
  });

  it('rejects a Review value other than exactly llm-judge', () => {
    const errs = directiveErrors(prd(
      '### US-004: X [Priority: 1]',
      'Review: llm-judge "does the hook land?"',
      '- [ ] hook.md exists',
      '',
      '### US-005: Y [Priority: 2]',
      'Review: human',
      '- [ ] y',
    ));
    assert.equal(errs.length, 2);
    assert.match(errs[0], /US-004/);
    assert.match(errs[1], /US-005.*human/);
  });

  it('accepts bare directives and ordinary criteria, CRLF included', () => {
    const ok = prd(
      '### US-006: Fine [Priority: 1]',
      'Review: llm-judge',
      'Model: anthropic/claude-haiku-4-5',
      '- [ ] the hook creates a curiosity gap',
      '- [ ] mentions the Review: section of the report',
    );
    assert.deepEqual(directiveErrors(ok), []);
    assert.deepEqual(directiveErrors(ok.replace(/\n/g, '\r\n')), []);
  });
});

let tmp;
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });

async function exitCodeOf(run) {
  const realExit = process.exit;
  let code = null;
  process.exit = ((c) => { code = c; throw new Error(`__exit:${c}`); });
  try {
    await run();
  } catch (err) {
    if (!/^__exit:/.test(err.message)) throw err;
  } finally {
    process.exit = realExit;
  }
  return code;
}

const BAD = prd('### US-001: Essay [Priority: 1]', '- [ ] essay.md exists', '- [ ] Review: llm-judge');

describe('the loops refuse the shape before any iteration', () => {
  it('PRD mode exits 1 and never calls the agent', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-directive-'));
    fs.writeFileSync(path.join(tmp, 'prd.md'), BAD, 'utf8');
    let called = false;
    const code = await exitCodeOf(() => runRalphLoop({
      agent: { name: 'fake', isAvailable: async () => true, execute: async () => { called = true; return { output: '', exitCode: 0, durationMs: 1 }; } },
      prdPath: path.join(tmp, 'prd.md'),
      promptPath: path.join(RALPH_DIR, 'PROMPT.md'),
      progressPath: path.join(tmp, 'progress.md'),
      maxIterations: 1, timeoutMs: 5000, delayMs: 0,
      completionSignal: '<promise>COMPLETE</promise>',
      dryRun: false, verbose: false, verifyEdits: false, stuckThreshold: 3,
    }));
    assert.equal(code, 1);
    assert.equal(called, false, 'the agent ran on a PRD that should have been rejected');
    assert.ok(!fs.existsSync(path.join(tmp, 'progress.md')), 'the loop got past start-up');
  });

  it('GAN mode exits 1 before touching git or the runtime', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-directive-gan-'));
    fs.writeFileSync(path.join(tmp, 'prd.md'), BAD, 'utf8');
    const code = await exitCodeOf(() => runGanLoop({
      prdPath: path.join(tmp, 'prd.md'),
      promptPath: path.join(RALPH_DIR, 'GAN-PROMPT.md'),
      progressPath: path.join(tmp, 'progress.md'),
      maxIterations: 1, timeoutMs: 5000, delayMs: 0,
      dryRun: false, verbose: false, verifyEdits: false,
      runtime: 'pi', criticEnabled: true, stuckThreshold: 3, noGit: true,
    }));
    assert.equal(code, 1);
    assert.ok(!fs.existsSync(path.join(tmp, 'progress.md')), 'GAN got past start-up');
  });
});
