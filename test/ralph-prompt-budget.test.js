/**
 * Bound the fixed per-iteration prompt (2026-09-24).
 * Spec: docs/plans/2026-09-24-ralph-prompt-budget.md
 *
 * B1: past a cap, {{PRD}} is the preamble plus the CURRENT story only; under
 *     it, the PRD is injected verbatim (every small PRD's prompt is unchanged).
 * (B2, the guardrails budget, is now test/ralph-lessons.test.js.)
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import {
  renderPrdForPrompt, PRD_INJECT_CAP, buildPrompt, parsePrd,
} from '../scripts/ralph/ralph.ts';

const RALPH_DIR = path.join(import.meta.dirname, '..', 'scripts', 'ralph');
const PAD = 'x'.repeat(200);

function bigPrd(n = 80) {
  const out = ['# PRD: Big', '', '## Overview', 'PREAMBLE-MARKER standing rules.', ''];
  for (let k = 1; k <= n; k++) {
    const id = String(k).padStart(3, '0');
    out.push(`### US-${id}: Story ${k} [Priority: ${k}]`, `- [ ] criterion-of-US-${id} ${PAD}`, '');
  }
  return out.join('\n');
}

describe('B1: renderPrdForPrompt', () => {
  it('is verbatim under the cap', () => {
    const small = '# PRD\n\n### US-001: A [Priority: 1]\n- [ ] a\n';
    assert.equal(renderPrdForPrompt(small, 'US-001', 'prd.md'), small);
  });

  it('past the cap keeps the preamble and the current story only, and says where the rest is', () => {
    const prd = bigPrd();
    assert.ok(prd.length > PRD_INJECT_CAP, 'fixture must exceed the cap');
    const view = renderPrdForPrompt(prd, 'US-040', 'prd.md');
    assert.match(view, /PREAMBLE-MARKER/);
    assert.match(view, /criterion-of-US-040/);
    assert.doesNotMatch(view, /criterion-of-US-004 /);
    assert.doesNotMatch(view, /criterion-of-US-041/);
    assert.match(view, /`prd\.md`/);
    assert.ok(view.length < PRD_INJECT_CAP);
  });

  it('handles the last story, no preamble, and CRLF', () => {
    const prd = bigPrd();
    assert.match(renderPrdForPrompt(prd, 'US-080', 'prd.md'), /criterion-of-US-080/);
    const noPreamble = prd.slice(prd.indexOf('### US-001'));
    assert.match(renderPrdForPrompt(noPreamble, 'US-002', 'prd.md'), /criterion-of-US-002/);
    const crlf = renderPrdForPrompt(prd.replace(/\n/g, '\r\n'), 'US-040', 'prd.md');
    assert.match(crlf, /criterion-of-US-040/);
    assert.doesNotMatch(crlf, /criterion-of-US-041/);
  });

  it('fails fast on a story that is not in the PRD', () => {
    assert.throws(() => renderPrdForPrompt(bigPrd(), 'US-999', 'prd.md'), /US-999/);
  });
});

let tmp;
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });

function project(prdText, guardrails) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-budget-'));
  fs.writeFileSync(path.join(tmp, 'prd.md'), prdText, 'utf8');
  if (guardrails !== undefined) fs.writeFileSync(path.join(tmp, 'guardrails.md'), guardrails, 'utf8');
  const git = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore', windowsHide: true });
  git('init'); git('config', 'user.email', 't@l'); git('config', 'user.name', 'budget');
  git('add', '-A'); git('commit', '-m', 'seed');
  return tmp;
}

function config(execute, over = {}) {
  return {
    agent: { name: 'fake', isAvailable: async () => true, execute },
    prdPath: path.join(tmp, 'prd.md'),
    promptPath: path.join(RALPH_DIR, 'PROMPT.md'),
    progressPath: path.join(tmp, 'progress.md'),
    maxIterations: 1, timeoutMs: 5000, delayMs: 0,
    completionSignal: '<promise>COMPLETE</promise>',
    dryRun: false, verbose: false, verifyEdits: false, stuckThreshold: 3,
    ...over,
  };
}

describe('B1: buildPrompt uses the view for the story the LOOP is running', () => {
  it('small PRD: {{PRD}} is the file verbatim', () => {
    const small = '# PRD\n\n### US-001: A [Priority: 1]\n- [ ] a\n\n### US-002: B [Priority: 2]\n- [ ] b\n';
    project(small);
    const prompt = buildPrompt(config(async () => ({})), 1, parsePrd(small)[1]);
    assert.ok(prompt.includes(small), 'small PRD was not injected verbatim');
    assert.match(prompt, /US-002: B/);
  });

  it('big PRD: the passed story is rendered, not the first incomplete one', () => {
    const prd = bigPrd();
    project(prd);
    const story = parsePrd(prd).find((s) => s.id === 'US-040');
    const prompt = buildPrompt(config(async () => ({})), 1, story);
    assert.match(prompt, /criterion-of-US-040/);
    assert.doesNotMatch(prompt, /criterion-of-US-001 /);
    assert.match(prompt, /Next story to implement: US-040/);
  });
});

describe('B1: GAN generator prompt uses the same view', () => {
  it('big PRD: only the current story reaches {{PRD}}', async () => {
    const { buildGanGeneratorPrompt } = await import('../scripts/ralph/gan-loop.ts');
    const prd = bigPrd();
    project(prd);
    const story = parsePrd(prd).find((s) => s.id === 'US-040');
    const prompt = buildGanGeneratorPrompt({
      prdPath: path.join(tmp, 'prd.md'), promptPath: path.join(RALPH_DIR, 'GAN-PROMPT.md'),
      progressPath: path.join(tmp, 'progress.md'), maxIterations: 1, verifyEdits: false,
    }, 1, story);
    assert.match(prompt, /criterion-of-US-040/);
    assert.doesNotMatch(prompt, /criterion-of-US-041/);
  });
});
