/**
 * The generated per-branch PROMPT.md must be SAFE TO USE (2026-08-06).
 *
 * `generateBranchPrompt` has written a per-branch template since the generator
 * was built, and nothing ever read it: ralph's promptPath defaulted to
 * scripts/ralph/PROMPT.md and the service never passed --prompt. It was
 * therefore never noticed that the template omits the single most important
 * instruction in the system -- tick `- [ ]` to `- [x]` in {{PRD_FILENAME}}
 * (RULE ZERO: one unticked box makes a loop re-run finished work forever) --
 * along with the completion signal and the story-selection context.
 *
 * Wiring it without fixing it would have regressed every workflow branch. These
 * tests are the drift guard: if the canonical prompt's load-bearing rules change
 * and the generator does not follow, they fail LOUDLY instead of a workflow
 * quietly looping.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { generateWorkflow } from '../scripts/supervisor/workflow-generator.js';

const CANONICAL = path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md');

let tmp;
const brief = {
  name: 'Test WF',
  overview: 'o',
  objectives: [],
  constraints: [],
  agents: [],
  skills: [],
  contextDocs: [],
  phases: [{
    name: 'Research',
    branches: [{ name: 'Market scan', description: 'd', agent: 'pi', agentPersona: 'analyst', skills: [], maxIterations: 5 }],
    gate: null,
  }],
};

function generated() {
  generateWorkflow(brief, tmp, { force: true });
  return fs.readFileSync(path.join(tmp, 'branches', 'branch-1a', 'PROMPT.md'), 'utf8');
}

describe('generated per-branch PROMPT.md', () => {
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-bprompt-')); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('tells the agent to tick the checkboxes in the PRD file (RULE ZERO)', () => {
    const t = generated();
    assert.match(t, /\{\{PRD_FILENAME\}\}/, 'no PRD filename -- the agent cannot know what to edit');
    assert.match(t, /- \[ \].*- \[x\]|`- \[ \]` to `- \[x\]`/,
      'the tick instruction is absent, so a branch would re-run finished work forever');
  });

  it('carries the completion signal', () => {
    assert.match(generated(), /<promise>COMPLETE<\/promise>/);
  });

  it('gives the agent its story-selection context', () => {
    const t = generated();
    assert.match(t, /\{\{SUMMARY\}\}/);
    assert.match(t, /\{\{NEXT_STORY\}\}/);
  });

  it('still carries the workflow-specific blocks that justify its existence', () => {
    const t = generated();
    assert.match(t, /\{\{AGENT_PERSONA_CONTENT\}\}/);
    assert.match(t, /\{\{CONTEXT_FILE_LIST\}\}/);
    assert.match(t, /\{\{PRD\}\}/);
    assert.match(t, /\{\{PROGRESS\}\}/);
    assert.match(t, /\{\{GUARDRAILS\}\}/);
    assert.match(t, /\{\{STEERING\}\}/);
  });

  it('leaves NO placeholder that ralph cannot substitute', () => {
    // The failure mode that made wiring this dangerous: literal mustache text
    // shipped to a model. Every token here must appear as a .replace() in
    // ralph.ts, checked against the source rather than a list restated here.
    const ralphSrc = fs.readFileSync(
      path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'ralph.ts'), 'utf8');
    const tokens = [...new Set((generated().match(/\{\{[A-Z_]+\}\}/g) || []))];
    assert.ok(tokens.length > 0, 'no placeholders found at all -- test is not measuring anything');

    // ralph.ts declares them as REGEX LITERALS -- `/\{\{PRD\}\}/g` -- so the
    // source contains the escaped form, never the bare token. Searching for the
    // bare token reports every placeholder as unsupported, including ones that
    // demonstrably work.
    const unsupported = tokens.filter(tok => {
      const name = tok.slice(2, -2);
      return !ralphSrc.includes(`\\{\\{${name}\\}\\}`);
    });
    assert.deepEqual(unsupported, [], `ralph.ts substitutes none of these: ${unsupported.join(', ')}`);
  });

  it('does not drift from the canonical prompt on the rules that matter', () => {
    const canonical = fs.readFileSync(CANONICAL, 'utf8');
    const t = generated();
    for (const token of ['{{PRD_FILENAME}}', '{{PRD}}', '{{PROGRESS}}', '{{GUARDRAILS}}']) {
      assert.ok(canonical.includes(token), `canonical prompt lost ${token} -- update this guard`);
      assert.ok(t.includes(token), `generated branch prompt is missing ${token}`);
    }
    assert.ok(canonical.includes('<promise>COMPLETE</promise>'));
    assert.ok(t.includes('<promise>COMPLETE</promise>'));
  });
});
