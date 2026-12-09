/**
 * Branch persona + context wiring (2026-08-06).
 *
 * Workflow branches carry `agentPersona` and `contextDir` in workflow.json.
 * Both were authored by the generator, editable in the UI (PropertiesPanel) and
 * rendered on the node (BranchNode) -- and consumed by NOTHING, so every branch
 * of every workflow ran the same generic PRD prompt with no role and no idea its
 * context/ directory existed. `generateBranchPrompt` even emitted a per-branch
 * PROMPT.md with {{AGENT_PERSONA_CONTENT}} and {{CONTEXT_FILE_LIST}}
 * placeholders, so the intent was designed and never wired.
 *
 * These pin the wiring at the level that actually decides what the agent sees:
 * buildPrompt. Placeholders absent from a template must leave it untouched, so
 * non-workflow loops (which use scripts/ralph/PROMPT.md) are unaffected.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { buildPrompt } from '../scripts/ralph/ralph.ts';

let tmp;

function baseConfig(overrides = {}) {
  return {
    agent: { name: 'claude', isAvailable: async () => true, execute: async () => ({}) },
    prdPath: path.join(tmp, 'prd.md'),
    promptPath: path.join(tmp, 'PROMPT.md'),
    progressPath: path.join(tmp, 'progress.md'),
    maxIterations: 5,
    timeoutMs: 1000,
    delayMs: 0,
    completionSignal: 'COMPLETE',
    dryRun: false,
    verbose: false,
    verifyEdits: false,
    stuckThreshold: 3,
    ...overrides,
  };
}

function writePrd() {
  fs.writeFileSync(path.join(tmp, 'prd.md'),
    '# PRD\n\n### US-001: Do the thing [Priority: 1]\n- [ ] Make it work\n', 'utf8');
}

describe('buildPrompt: branch persona and context wiring', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-ctx-'));
    writePrd();
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('substitutes the persona file content into {{AGENT_PERSONA_CONTENT}}', () => {
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), 'Role:\n{{AGENT_PERSONA_CONTENT}}\n\n{{PRD}}', 'utf8');
    const personaPath = path.join(tmp, 'persona.md');
    fs.writeFileSync(personaPath, 'You are a meticulous market researcher.', 'utf8');

    const out = buildPrompt(baseConfig({ personaPath }), 1);

    assert.match(out, /You are a meticulous market researcher\./);
    assert.doesNotMatch(out, /\{\{AGENT_PERSONA_CONTENT\}\}/, 'placeholder left unsubstituted');
  });

  it('lists the context directory into {{CONTEXT_FILE_LIST}}', () => {
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), 'Context:\n{{CONTEXT_FILE_LIST}}\n\n{{PRD}}', 'utf8');
    const contextDir = path.join(tmp, 'context');
    fs.mkdirSync(contextDir);
    fs.writeFileSync(path.join(contextDir, 'brief.md'), 'x', 'utf8');
    fs.writeFileSync(path.join(contextDir, 'data.csv'), 'y', 'utf8');

    const out = buildPrompt(baseConfig({ contextDir }), 1);

    assert.match(out, /brief\.md/);
    assert.match(out, /data\.csv/);
    assert.doesNotMatch(out, /\{\{CONTEXT_FILE_LIST\}\}/);
  });

  it('gives the context list a usable path, not a bare filename', () => {
    // A bare name is useless to an agent that must open the file. The listing
    // must be relative to the loop's own working directory.
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), '{{CONTEXT_FILE_LIST}}', 'utf8');
    const contextDir = path.join(tmp, 'context');
    fs.mkdirSync(contextDir);
    fs.writeFileSync(path.join(contextDir, 'brief.md'), 'x', 'utf8');

    const out = buildPrompt(baseConfig({ contextDir }), 1);

    assert.match(out, /context[/\\]brief\.md/, `no openable path in: ${out}`);
  });

  it('says so plainly when there is a context dir but it is empty', () => {
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), '{{CONTEXT_FILE_LIST}}', 'utf8');
    const contextDir = path.join(tmp, 'context');
    fs.mkdirSync(contextDir);

    const out = buildPrompt(baseConfig({ contextDir }), 1);

    assert.doesNotMatch(out, /\{\{CONTEXT_FILE_LIST\}\}/);
    assert.match(out, /none|empty/i, `an empty context dir must be stated, got: ${out}`);
  });

  it('never leaves a placeholder unsubstituted when the inputs are absent', () => {
    // Shipping literal mustache text to a model is the failure mode that made
    // wiring the generated per-branch PROMPT.md dangerous in the first place.
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'),
      'P:{{AGENT_PERSONA_CONTENT}}|C:{{CONTEXT_FILE_LIST}}|{{PRD}}', 'utf8');

    const out = buildPrompt(baseConfig(), 1);

    assert.doesNotMatch(out, /\{\{AGENT_PERSONA_CONTENT\}\}/);
    assert.doesNotMatch(out, /\{\{CONTEXT_FILE_LIST\}\}/);
  });

  it('leaves a template that uses neither placeholder byte-identical', () => {
    // Regression guard for every non-workflow loop on the machine.
    const template = '# Ralph\n{{PRD}}\n{{PROGRESS}}\n{{GUARDRAILS}}\n';
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), template, 'utf8');

    const withWiring = buildPrompt(baseConfig({
      personaPath: path.join(tmp, 'nope.md'),
      contextDir: path.join(tmp, 'nope'),
    }), 1);
    const without = buildPrompt(baseConfig(), 1);

    assert.equal(withWiring, without);
  });

  it('collapses {{PERSONA_BLOCK}} and {{CONTEXT_BLOCK}} to nothing when unset', () => {
    // The canonical scripts/ralph/PROMPT.md uses the block forms so that an
    // ordinary loop's prompt is byte-identical to the pre-wiring one -- not two
    // empty headings shipped to the model on every iteration.
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), 'A\n{{PERSONA_BLOCK}}{{CONTEXT_BLOCK}}B', 'utf8');

    const out = buildPrompt(baseConfig(), 1);

    assert.equal(out, 'A\nB');
  });

  it('renders a full section for each block when set', () => {
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), '{{PERSONA_BLOCK}}{{CONTEXT_BLOCK}}END', 'utf8');
    const personaPath = path.join(tmp, 'persona.md');
    fs.writeFileSync(personaPath, 'You are a analyst.', 'utf8');
    const contextDir = path.join(tmp, 'context');
    fs.mkdirSync(contextDir);
    fs.writeFileSync(path.join(contextDir, 'brief.md'), 'x', 'utf8');

    const out = buildPrompt(baseConfig({ personaPath, contextDir }), 1);

    assert.match(out, /## Your Role/);
    assert.match(out, /You are a analyst\./);
    assert.match(out, /## Shared Context Files/);
    assert.match(out, /context\/brief\.md/);
    assert.match(out, /END$/);
  });

  it('the shipped PROMPT.md really carries the block placeholders', () => {
    // Otherwise the whole persona/context pipeline is plumbing that delivers
    // nothing -- the exact defect class this change exists to fix.
    const canonical = fs.readFileSync(
      path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md'), 'utf8');
    assert.match(canonical, /\{\{PERSONA_BLOCK\}\}/);
    assert.match(canonical, /\{\{CONTEXT_BLOCK\}\}/);
  });

  it('tolerates a persona path that does not exist', () => {
    fs.writeFileSync(path.join(tmp, 'PROMPT.md'), 'R:{{AGENT_PERSONA_CONTENT}}', 'utf8');

    const out = buildPrompt(baseConfig({ personaPath: path.join(tmp, 'missing.md') }), 1);

    assert.doesNotMatch(out, /\{\{AGENT_PERSONA_CONTENT\}\}/);
    assert.doesNotMatch(out, /missing\.md/, 'leaked a path where content was expected');
  });
});
