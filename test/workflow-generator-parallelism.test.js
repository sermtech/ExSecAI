/**
 * Generated workflows can declare their own parallelism (2026-08-06).
 *
 * `generateWorkflow` hardcoded `maxParallelBranches: 1` and never set
 * `parallelPhases` at all, so the generator path could NEVER emit a workflow
 * that exercises the engine's parallelism however the brief was written. A brief
 * whose phases are genuinely independent produced a workflow that executes as a
 * chain, and nothing told the author.
 *
 * The default stays 1 / serial on purpose (owner's call): against a single-slot
 * llama-swap backend, concurrent branches cause the client-timeout and
 * swap-thrash failures documented in .references/workflows/10. So this makes
 * parallelism DECLARABLE and its absence VISIBLE -- it does not make it default.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseProjectBrief, generateWorkflow } from '../scripts/supervisor/workflow-generator.js';

let tmp;

function writeBrief(body) {
  const p = path.join(tmp, 'project-brief.md');
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

/**
 * Two SIBLING phases -- both `(after: 1)`, so neither depends on the other and
 * they could genuinely overlap.
 *
 * Note this needs the explicit `(after: 1)`: a brief that says nothing gets a
 * linear chain by design (`dependsOn = [previous phase]`), so consecutive phases
 * are a DECLARED chain, not a missed opportunity. Verified against the
 * generator, and the reason the naive two-phase fixture proves nothing here.
 */
function briefWithIndependentPhases(extra = '') {
  return [
    '# Project: Parallel Probe',
    '',
    '## Overview',
    'Two sibling phases after a common first phase.',
    '',
    extra,
    '## Phases',
    '',
    '### Phase 1: Research',
    '',
    '#### Branches',
    '- **Market scan**: look around (Agent: pi)',
    '',
    '### Phase 2: Fly mode (after: 1)',
    '',
    '#### Branches',
    '- **Fly**: fly it (Agent: pi)',
    '',
    '### Phase 3: Drive mode (after: 1)',
    '',
    '#### Branches',
    '- **Drive**: drive it (Agent: pi)',
    '',
  ].join('\n');
}

function generate(body) {
  const brief = parseProjectBrief(writeBrief(body));
  generateWorkflow(brief, tmp, { force: true });
  return JSON.parse(fs.readFileSync(path.join(tmp, 'workflow.json'), 'utf8'));
}

describe('generated workflow parallelism', () => {
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-par-')); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('defaults to one branch at a time and serial phases', () => {
    // Back-compat: every brief written before this feature must generate exactly
    // what it generated before.
    const wf = generate(briefWithIndependentPhases());
    assert.equal(wf.maxParallelBranches, 1);
    assert.equal(wf.parallelPhases, false);
  });

  it('honours a declared branch parallelism', () => {
    const wf = generate(briefWithIndependentPhases('Max Parallel Branches: 3\n'));
    assert.equal(wf.maxParallelBranches, 3);
  });

  it('honours declared phase parallelism', () => {
    const wf = generate(briefWithIndependentPhases('Parallel Phases: true\n'));
    assert.equal(wf.parallelPhases, true);
  });

  it('accepts an explicit false without treating it as unset', () => {
    const wf = generate(briefWithIndependentPhases('Parallel Phases: false\n'));
    assert.equal(wf.parallelPhases, false);
  });

  for (const bad of ['0', '-2', 'lots', '2.5', '']) {
    it(`refuses a nonsense branch parallelism (${JSON.stringify(bad)}) instead of coercing it`, () => {
      // Silent coercion is how a declared brake ends up meaning something the
      // author never wrote. Fail fast and name the field.
      assert.throws(
        () => generate(briefWithIndependentPhases(`Max Parallel Branches: ${bad}\n`)),
        /Max Parallel Branches/i,
      );
    });
  }

  it('refuses a nonsense phase parallelism instead of guessing', () => {
    assert.throws(
      () => generate(briefWithIndependentPhases('Parallel Phases: maybe\n')),
      /Parallel Phases/i,
    );
  });

  it('WARNS in the workflow log when independent phases will run serially anyway', () => {
    // The actual defect was silence: the brief's phases were independent, the
    // workflow ran them as a chain, and nothing said so. The default is still
    // serial -- but the author must be able to find out.
    generate(briefWithIndependentPhases());

    const log = fs.readFileSync(path.join(tmp, 'workflow.log'), 'utf8');
    assert.match(log, /parallelPhases/, `log does not mention the setting: ${log}`);
    assert.match(log, /serial|sequentially|one at a time/i);
  });

  it('does not warn when the author asked for parallel phases', () => {
    generate(briefWithIndependentPhases('Parallel Phases: true\n'));

    const logPath = path.join(tmp, 'workflow.log');
    const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    assert.doesNotMatch(log, /will run serially/i);
  });

  it('does not warn when the phases are a genuine chain', () => {
    // phase-2 depends on phase-1, so serial execution is not a lost opportunity.
    const body = [
      '# Project: Chain',
      '',
      '## Phases',
      '',
      '### Phase 1: First',
      '',
      '#### Branches',
      '- **A**: a (Agent: pi)',
      '',
      '### Phase 2: Second (after: 1)',
      '',
      '#### Branches',
      '- **B**: b (Agent: pi)',
      '',
    ].join('\n');
    generate(body);

    const logPath = path.join(tmp, 'workflow.log');
    const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    assert.doesNotMatch(log, /will run serially/i);
  });

  it('never writes the warning into workflow.json', () => {
    // workflow.json is the executable contract; notes belong in the log.
    const wf = generate(briefWithIndependentPhases());
    assert.equal(wf.warnings, undefined);
    assert.ok(!JSON.stringify(wf).includes('serially'));
  });
});
