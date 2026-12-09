/**
 * Workflow branches can run in any ralph mode (2026-08-06).
 *
 * RalphLoopService.createLoop has supported prd / goal / evolve / gan for a long
 * time, but `startBranch` passed no `mode`, so `effectiveMode` fell to 'prd' for
 * every branch of every workflow. Goal mode's layered termination predicate
 * (evaluator > llm-judge > self-declare-with-evidence), its stall detection and
 * its best-intermediate selection were unreachable from the workflow engine.
 *
 * Two properties this file pins hardest:
 *  - `mode` ABSENT means 'prd'. Every workflow.json already on disk must behave
 *    exactly as it does today.
 *  - a non-prd branch keeps its identity. `_createGoalLoop` / `_createEvolveLoop`
 *    / `_createGanLoop` accepted none of timeout/delay/promptPath/personaPath/
 *    contextDir, so shipping goal mode without threading them would have meant a
 *    goal branch silently losing its persona, its context dir and its timeout --
 *    the exact "fully-built capability behind a missing control" defect this repo
 *    keeps paying for.
 */

import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { startBranch } from '../scripts/supervisor/workflow-branch-launcher.js';
import { RalphLoopService } from '../scripts/dashboard/server/lib/ralph-loop-service.js';
import { parseProjectBrief, generateWorkflow } from '../scripts/supervisor/workflow-generator.js';

const GOAL_SPEC = [
  '# Goal: Ship the thing',
  '',
  '## Goal',
  'Ship the thing.',
  '',
  '## Success Criteria',
  '- The thing is shipped',
  '',
].join('\n');

const EVOLVE_SPEC = [
  '# Evolve: Raise the score',
  '',
  '## Goal',
  'Raise the score.',
  '',
  '## Verification',
  'node score.mjs',
  '',
].join('\n');

const PRD_SPEC = '# PRD\n\n### US-001: T [Priority: 1]\n- [ ] do it\n';

// ---------------------------------------------------------------------------
// startBranch -- mode dispatch
// ---------------------------------------------------------------------------

describe('startBranch dispatches the branch mode', () => {
  let tmp;
  let loopService;
  let created;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-modes-'));
    fs.mkdirSync(path.join(tmp, 'branches', 'branch-1a'), { recursive: true });
    created = [];
    loopService = {
      listLoops: () => [],
      createLoop: mock.fn((opts) => { created.push(opts); return { id: 'loop-1' }; }),
      startLoop: mock.fn(() => ({ ok: true })),
    };
  });

  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); mock.restoreAll(); });

  const branchDir = () => path.join(tmp, 'branches', 'branch-1a');
  function branch(extra = {}) {
    return { id: 'branch-1a', name: 'B', prdFile: 'branches/branch-1a/prd.md', agent: 'pi', ...extra };
  }
  function writeSpec(name, content) {
    fs.writeFileSync(path.join(branchDir(), name), content, 'utf8');
  }

  it('defaults to prd mode when the branch declares none', () => {
    writeSpec('prd.md', PRD_SPEC);

    startBranch(tmp, branch(), loopService);

    assert.equal(created[0].mode, 'prd');
    assert.equal(created[0].prdContent, PRD_SPEC);
    assert.equal(created[0].goalContent, undefined);
    assert.equal(created[0].evolveContent, undefined);
  });

  it('reads goal.md and passes goalContent for a goal-mode branch', () => {
    writeSpec('goal.md', GOAL_SPEC);

    startBranch(tmp, branch({ mode: 'goal' }), loopService);

    assert.equal(created[0].mode, 'goal');
    assert.equal(created[0].goalContent, GOAL_SPEC);
    assert.equal(created[0].prdContent, undefined,
      'a goal branch must not also be handed a PRD -- createLoop would ignore it and the UI would lie');
  });

  it('reads evolve.md and passes evolveContent for an evolve-mode branch', () => {
    writeSpec('evolve.md', EVOLVE_SPEC);

    startBranch(tmp, branch({ mode: 'evolve' }), loopService);

    assert.equal(created[0].mode, 'evolve');
    assert.equal(created[0].evolveContent, EVOLVE_SPEC);
    assert.equal(created[0].prdContent, undefined);
  });

  it('reads prd.md for a gan-mode branch (GAN is story-driven)', () => {
    writeSpec('prd.md', PRD_SPEC);

    startBranch(tmp, branch({ mode: 'gan' }), loopService);

    assert.equal(created[0].mode, 'gan');
    assert.equal(created[0].prdContent, PRD_SPEC);
  });

  it('keeps carrying branch identity into a goal-mode loop', () => {
    writeSpec('goal.md', GOAL_SPEC);
    fs.mkdirSync(path.join(tmp, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'agents', 'r.md'), 'You are a researcher.', 'utf8');
    fs.mkdirSync(path.join(branchDir(), 'context'), { recursive: true });

    startBranch(tmp, branch({
      mode: 'goal',
      agentPersona: 'agents/r.md',
      contextDir: 'branches/branch-1a/context/',
      timeout: 900000,
      delay: 5000,
      maxIterations: 7,
    }), loopService);

    const c = created[0];
    assert.equal(c.personaPath, path.join(tmp, 'agents', 'r.md'));
    assert.equal(c.contextDir, path.resolve(path.join(branchDir(), 'context')));
    assert.equal(c.timeout, 900000);
    assert.equal(c.delay, 5000);
    assert.equal(c.maxIterations, 7);
  });

  it('does NOT hand a PRD-shaped PROMPT.md to a goal-mode loop', () => {
    // The generator writes a PRD template into every branch dir, and it carries
    // {{PRD}} / {{PRD_FILENAME}} -- placeholders goal-loop.ts never substitutes,
    // while the ones it does substitute ({{GOAL}}, {{SUCCESS_CRITERIA}}) are
    // absent. Adopting it would run the goal loop on a prompt with no goal in it.
    writeSpec('goal.md', GOAL_SPEC);
    writeSpec('PROMPT.md', 'Edit {{PRD_FILENAME}}\n{{PRD}}\nDone: <promise>COMPLETE</promise>\n');

    startBranch(tmp, branch({ mode: 'goal' }), loopService);

    assert.equal(created[0].promptPath, undefined,
      'a PRD prompt template reached a goal loop');
  });

  it('still adopts a safe PROMPT.md for a prd-mode branch', () => {
    writeSpec('prd.md', PRD_SPEC);
    writeSpec('PROMPT.md', 'Edit {{PRD_FILENAME}}\n{{PRD}}\nDone: <promise>COMPLETE</promise>\n');

    startBranch(tmp, branch(), loopService);

    assert.equal(created[0].promptPath, path.join(branchDir(), 'PROMPT.md'));
  });

  it('throws with the missing filename when a goal branch has no goal.md', () => {
    assert.throws(
      () => startBranch(tmp, branch({ mode: 'goal' }), loopService),
      /goal\.md/,
      'the reason must name the file the author has to create',
    );
    assert.equal(loopService.createLoop.mock.callCount(), 0,
      'createLoop must not be reached -- it would throw a less useful 400');
  });

  it('throws with the missing filename when an evolve branch has no evolve.md', () => {
    assert.throws(() => startBranch(tmp, branch({ mode: 'evolve' }), loopService), /evolve\.md/);
  });

  it('refuses an unknown mode by name rather than silently running prd', () => {
    writeSpec('prd.md', PRD_SPEC);

    assert.throws(
      () => startBranch(tmp, branch({ mode: 'gaol' }), loopService),
      /gaol/,
      'a typo in workflow.json must be reported, not quietly treated as prd',
    );
  });

  it('invents a PRD stub only for prd mode, exactly as before', () => {
    // Pre-existing behaviour: a prd branch with no prd.md gets a generated stub.
    // goal/evolve deliberately do NOT, because no invented stub can satisfy
    // createLoop's "## Goal" + "## Success Criteria" requirement meaningfully.
    startBranch(tmp, branch(), loopService);

    assert.match(created[0].prdContent, /# PRD: B/);
  });
});

// ---------------------------------------------------------------------------
// A bad mode file fails the BRANCH, not the phase
// ---------------------------------------------------------------------------

/**
 * A mode file that cannot start a loop fails only that branch.
 *
 * REPOINTED AT `startBranch` when stage 6 deleted `workflow-orchestrator.js`.
 * These three cases used to drive `startPendingBranches`, which caught the throw,
 * marked the branch failed and wrote the reason to `workflow.log`. That catch was
 * the LEGACY CONCURRENCY POLICY and was deliberately not ported -- the graph
 * engine replaces it with a scope-level cap and its own error edges.
 *
 * What survives, and is what these tests were really about, is `startBranch`'s
 * own contract: it THROWS, and the throw NAMES the file that is missing or the
 * validator reason that rejected it. A caller that turns that into a failed
 * branch is interchangeable; an error that does not say which file is wrong is
 * not.
 */
describe('a mode file that cannot start a loop fails only that branch', () => {
  let tmp;
  let service;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-modes-fail-'));
    fs.mkdirSync(path.join(tmp, 'CONFIG', 'ralph-loops'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'wf', 'branches', 'branch-1a'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'wf', 'branches', 'branch-1b'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'wf', 'workflow.log'), '', 'utf8');
    service = new RalphLoopService(path.join(tmp, 'CONFIG'), tmp);
    // startLoop would spawn a real ralph process; the failure under test happens
    // strictly before that.
    service.startLoop = mock.fn(() => ({ ok: true, pid: 1 }));
  });

  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); mock.restoreAll(); });

  const badGoalBranch = { id: 'branch-1a', name: 'Bad goal', mode: 'goal', prdFile: 'branches/branch-1a/prd.md', agent: 'pi' };
  const goodPrdBranch = { id: 'branch-1b', name: 'Good prd', prdFile: 'branches/branch-1b/prd.md', agent: 'pi' };

  it('throws and NAMES the missing file when a goal branch has no goal.md', () => {
    const wf = path.join(tmp, 'wf');
    assert.throws(
      () => startBranch(wf, badGoalBranch, service, {}),
      /goal\.md/,
      'the error must name the file that is missing',
    );
  });

  it('carries the VALIDATOR REASON when goal.md is malformed', () => {
    const wf = path.join(tmp, 'wf');
    // No '## Success Criteria' -- createLoop rejects this with a 400.
    fs.writeFileSync(path.join(wf, 'branches', 'branch-1a', 'goal.md'), '# Goal\n\n## Goal\nDo it.\n', 'utf8');
    assert.throws(
      () => startBranch(wf, badGoalBranch, service, {}),
      /Success Criteria/,
      'the validator reason must survive into the thrown error',
    );
  });

  it('leaves a sibling branch startable -- the failure is per branch', () => {
    const wf = path.join(tmp, 'wf');
    fs.writeFileSync(path.join(wf, 'branches', 'branch-1b', 'prd.md'), PRD_SPEC, 'utf8');
    assert.throws(() => startBranch(wf, badGoalBranch, service, {}));
    // The bad branch threw; the good one still starts, with nothing shared
    // between them that the first one could have poisoned.
    const result = startBranch(wf, goodPrdBranch, service, {});
    assert.ok(result, 'one bad mode file took the sibling down with it');
  });
});

// ---------------------------------------------------------------------------
// RalphLoopService -- branch identity for the non-prd modes
// ---------------------------------------------------------------------------

describe('createLoop keeps branch identity in every mode', () => {
  let tmp;
  let service;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-modes-svc-'));
    fs.mkdirSync(path.join(tmp, 'CONFIG', 'ralph-loops'), { recursive: true });
    service = new RalphLoopService(path.join(tmp, 'CONFIG'), tmp);
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const identity = () => ({
    timeout: 900000,
    delay: 5000,
    promptPath: path.join(tmp, 'P.md'),
    personaPath: path.join(tmp, 'A.md'),
    contextDir: path.join(tmp, 'ctx'),
  });

  function assertIdentity(cfg) {
    const want = identity();
    assert.equal(cfg.timeout, want.timeout, 'timeout was dropped');
    assert.equal(cfg.delay, want.delay, 'delay was dropped');
    assert.equal(cfg.promptPath, want.promptPath, 'promptPath was dropped');
    assert.equal(cfg.personaPath, want.personaPath, 'personaPath was dropped');
    assert.equal(cfg.contextDir, want.contextDir, 'contextDir was dropped');
  }

  it('goal mode', () => {
    const cfg = service.createLoop({
      name: 'G', directory: path.join(tmp, 'g'), mode: 'goal', goalContent: GOAL_SPEC, ...identity(),
    });
    assert.equal(cfg.mode, 'goal');
    assertIdentity(cfg);
  });

  it('evolve mode', () => {
    const cfg = service.createLoop({
      name: 'E', directory: path.join(tmp, 'e'), mode: 'evolve', evolveContent: EVOLVE_SPEC, ...identity(),
    });
    assert.equal(cfg.mode, 'evolve');
    assertIdentity(cfg);
  });

  it('gan mode', () => {
    const cfg = service.createLoop({
      name: 'N', directory: path.join(tmp, 'n'), mode: 'gan', prdContent: PRD_SPEC, ...identity(),
    });
    assert.equal(cfg.mode, 'gan');
    assertIdentity(cfg);
  });

  it('prd mode (unchanged)', () => {
    const cfg = service.createLoop({
      name: 'P', directory: path.join(tmp, 'p'), mode: 'prd', prdContent: PRD_SPEC, ...identity(),
    });
    assert.equal(cfg.mode, 'prd');
    assertIdentity(cfg);
  });

  it('persists the identity to ralph-loop.json, where startLoop reads it back', () => {
    // workflowFlagsFor(config) runs off the SAVED config, not the create args.
    service.createLoop({
      name: 'G', directory: path.join(tmp, 'g2'), mode: 'goal', goalContent: GOAL_SPEC, ...identity(),
    });
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'g2', 'ralph-loop.json'), 'utf8'));
    assertIdentity(saved);
  });

  it('leaves an ordinary goal loop with no identity fields at the shared defaults', () => {
    const cfg = service.createLoop({
      name: 'G', directory: path.join(tmp, 'g3'), mode: 'goal', goalContent: GOAL_SPEC,
    });
    assert.equal(cfg.timeout, 3600000);
    assert.equal(cfg.delay, 2000);
    assert.equal(cfg.promptPath, undefined);
    assert.equal(cfg.personaPath, undefined);
    assert.equal(cfg.contextDir, undefined);
  });
});

// ---------------------------------------------------------------------------
// Generator -- emitting a branch mode from the brief
// ---------------------------------------------------------------------------

describe('the generator can emit a branch mode', () => {
  let tmp;

  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-modes-gen-')); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function brief(lines) {
    const p = path.join(tmp, 'project-brief.md');
    fs.writeFileSync(p, lines.join('\n'), 'utf8');
    return p;
  }

  it('leaves a branch line with no Mode: exactly as it parses today', () => {
    const b = parseProjectBrief(brief([
      '# Project: Back Compat',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **Branch A**: do stuff (Agent: researcher, Iterations: 4)',
    ]));

    const branch = b.phases[0].branches[0];
    assert.equal(branch.mode, 'prd');
    assert.equal(branch.name, 'Branch A');
    assert.equal(branch.description, 'do stuff (Agent: researcher, Iterations: 4)');
    assert.equal(branch.agentPersona, 'researcher');
    assert.equal(branch.maxIterations, 4);
  });

  it('parses (Mode: goal) off the branch line', () => {
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **Branch A**: reach the goal (Agent: researcher, Mode: goal)',
    ]));

    assert.equal(b.phases[0].branches[0].mode, 'goal');
  });

  it('accepts Mode: in any case and for every supported mode', () => {
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: x (Mode: GOAL)',
      '- **B**: x (mode: evolve, Verify: node score.mjs)',
      '- **C**: x (Mode: gan)',
      '- **D**: x (Mode: prd)',
    ]));

    assert.deepEqual(b.phases[0].branches.map(x => x.mode), ['goal', 'evolve', 'gan', 'prd']);
  });

  it('refuses an unknown mode at parse time, naming the value and the allowed set', () => {
    assert.throws(
      () => parseProjectBrief(brief([
        '# Project: Modes',
        '## Phases',
        '### Phase 1: One',
        '#### Branches',
        '- **A**: x (Mode: goul)',
      ])),
      /goul[\s\S]*prd/,
    );
  });

  it('writes mode onto the branch in workflow.json', () => {
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: reach the goal (Mode: goal)',
      '- **B**: write the doc',
    ]));

    const wf = generateWorkflow(b, path.join(tmp, 'out'));

    assert.equal(wf.phases[0].branches[0].mode, 'goal');
    assert.equal(wf.phases[0].branches[1].mode, 'prd');
  });

  it('writes goal.md (not prd.md) for a goal-mode branch, with both required sections', () => {
    // createLoop rejects a goal spec lacking either section with a 400, so a
    // generator that emitted a mode without its spec file would produce a
    // workflow whose every goal branch fails to start.
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: reach the goal (Mode: goal)',
      '#### Gate: Quality',
      '- Criteria: the goal is demonstrably reached',
    ]));

    generateWorkflow(b, path.join(tmp, 'out'));

    const dir = path.join(tmp, 'out', 'branches', 'branch-1a');
    const goal = fs.readFileSync(path.join(dir, 'goal.md'), 'utf8');
    assert.match(goal, /^## Goal$/m);
    assert.match(goal, /^## Success Criteria$/m);
    assert.match(goal, /the goal is demonstrably reached/, 'gate criteria are the natural success criteria');
    assert.equal(fs.existsSync(path.join(dir, 'prd.md')), false,
      'a goal branch has no PRD; writing one invites the wrong file being edited');
  });

  it('writes evolve.md with the Verification command the brief supplied', () => {
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: raise the score (Mode: evolve, Verify: node score.mjs)',
    ]));

    generateWorkflow(b, path.join(tmp, 'out'));

    const evolve = fs.readFileSync(path.join(tmp, 'out', 'branches', 'branch-1a', 'evolve.md'), 'utf8');
    assert.match(evolve, /^## Goal$/m);
    assert.match(evolve, /^## Verification$/m);
    assert.match(evolve, /node score\.mjs/);
  });

  it('refuses to emit an evolve branch with no Verify: command', () => {
    // evolve-loop.ts exits(1) on an evolve.md with no '## Verification', so such
    // a branch can never run. Fail at generation, where the author can fix it.
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: raise the score (Mode: evolve)',
    ]));

    assert.throws(() => generateWorkflow(b, path.join(tmp, 'out')), /Verify:/);
  });

  it('does not write a PRD-shaped PROMPT.md into a goal branch', () => {
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: reach the goal (Mode: goal)',
    ]));

    generateWorkflow(b, path.join(tmp, 'out'));

    assert.equal(fs.existsSync(path.join(tmp, 'out', 'branches', 'branch-1a', 'PROMPT.md')), false,
      'a PRD template in a goal branch dir is a trap for both the agent and startBranch');
  });

  it('still writes prd.md and PROMPT.md for an ordinary branch', () => {
    const b = parseProjectBrief(brief([
      '# Project: Modes',
      '## Phases',
      '### Phase 1: One',
      '#### Branches',
      '- **A**: write the doc',
    ]));

    generateWorkflow(b, path.join(tmp, 'out'));

    const dir = path.join(tmp, 'out', 'branches', 'branch-1a');
    assert.ok(fs.existsSync(path.join(dir, 'prd.md')));
    assert.ok(fs.existsSync(path.join(dir, 'PROMPT.md')));
  });
});
