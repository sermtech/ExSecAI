/**
 * The engine must forward projectRoot to the gate (2026-08-06, found by the e2e run).
 *
 * ---------------------------------------------------------------------------
 * THE INCIDENT THIS GUARDS, PRESERVED BECAUSE THE BUG IS ENGINE-INDEPENDENT
 * ---------------------------------------------------------------------------
 *
 * `workflow-service.js` -- the only production caller -- passes
 * `projectRoot: this.projectRoot` into the runner. The LEGACY `runWorkflow`
 * destructured only `{ onNotify, entry }` and called `executePhase(..., null, ...)`
 * at both call sites, so that value reached nothing.
 *
 * It is not cosmetic. `evaluateGate` hands projectRoot to `safeSpawn`, which
 * resolves `pi` through `resolveCliCommand` -> `resolveLocalCliEntry` ->
 * `findProjectRoot(hintDir)`. With no root the hint falls back to `cwd`, which is
 * the WORKFLOW directory -- it has no package.json and no node_modules, so the
 * repo-local `pi` entry is never found and Node spawns the bare name with
 * shell:false. On Windows that is ENOENT.
 *
 * Observed in the end-to-end run before the original fix:
 *   Gate gate-1 spawn error: spawn pi ENOENT           (x3)
 *   Gate gate-1 evaluator failed 3 times -- halting WITHOUT a content verdict
 *
 * So EVERY GATED WORKFLOW HALTED, for the feature's whole life, while every file
 * on disk read as correctly configured.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS FILE WAS CONVERTED RATHER THAN DELETED WITH THE LEGACY ENGINE
 * ---------------------------------------------------------------------------
 *
 * Stage 6 deleted `workflow-orchestrator.js`, and most of the tests that imported
 * it went with it because the graph engine already has its own twin. This one had
 * NO twin: `test/workflow-graph-runner.test.js` passes `projectRoot` in every
 * setup and never asserts that it arrives anywhere. Deleting it would have
 * dropped the only guard on a defect that silently disabled every gate in the
 * product.
 *
 * The graph runner reaches the same two consumers, so the guard is stated against
 * both: `resolveGateModel(workflow, projectRoot)` (the configured default gate
 * model) and `runVerify(cmd, cwd, logPath, { projectRoot })` (the mechanical
 * precondition's spawn). `opts.evaluateGate` and `opts.runVerifyCommand` are the
 * runner's own documented seams, so nothing under test is stubbed out.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { runGraphWorkflow } from '../scripts/supervisor/workflow-graph-runner.js';

let tmp;

function seedWorkflow({ gate = null, parallelPhases = false, phases = null } = {}) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-root-'));
  const built = phases ?? [{
    id: 'phase-1', name: 'P1', dependsOn: [],
    branches: [{ id: 'b1', name: 'B1', prdFile: 'branches/b1/prd.md', agent: 'pi' }],
    gate,
  }];
  fs.writeFileSync(path.join(tmp, 'workflow.json'), JSON.stringify({
    id: 'wf_root', name: 'Root probe', version: 1,
    maxParallelBranches: 1, parallelPhases, phases: built,
  }, null, 2), 'utf8');
  for (const phase of built) {
    for (const branch of phase.branches) {
      const dir = path.join(tmp, 'branches', branch.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'prd.md'), `# PRD: ${branch.name}\n\n## Overview\nx\n`, 'utf8');
    }
  }
  return tmp;
}

const gateOf = (extra = {}) => ({
  id: 'gate-1', evaluator: 'e.md', criteria: ['it works'],
  actionOnFail: 'retry_branch', maxRetries: 2, ...extra,
});

function loopServiceStub() {
  let n = 1;
  const loops = new Map();
  return {
    createLoop(options) { const l = { id: `l${n++}`, ...options, status: 'complete' }; loops.set(l.id, l); return l; },
    startLoop: () => ({ ok: true }),
    stopLoop: () => ({ ok: true }),
    updateLoop: () => ({ ok: true }),
    getLoop: (id) => loops.get(id) ?? { id, status: 'complete' },
    listLoops: () => [...loops.values()],
  };
}

const run = (dir, opts) => runGraphWorkflow(dir, loopServiceStub(), {
  entry: { commands: [] }, pollMs: 1, commandPollMs: 5, ...opts,
});

describe('the graph runner forwards projectRoot to the gate', () => {
  afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = null; });

  it('reaches the gate EVALUATOR, which is what resolves `pi`', async () => {
    const dir = seedWorkflow({ gate: gateOf() });
    const seen = [];

    await run(dir, {
      projectRoot: 'C:/the/repo',
      evaluateGate: async (_dir, _phase, _ps, gateOpts) => {
        seen.push(gateOpts.projectRoot);
        return { verdict: 'pass', reasoning: 'ok' };
      },
    });

    assert.deepEqual(seen, ['C:/the/repo'],
      'the evaluator got no project root -- gates cannot resolve `pi` without it');
  });

  it('reaches the VERIFY command, which spawns with the same resolution', async () => {
    // The gate's cheap layer runs first and spawns a binary of its own, so a root
    // that reached only the judge would still break every `gate.verify.cmd`.
    const dir = seedWorkflow({ gate: gateOf({ verify: { cmd: 'node check.js' } }) });
    const seen = [];

    await run(dir, {
      projectRoot: 'C:/the/repo',
      runVerifyCommand: async (_cmd, _cwd, _logPath, verifyOpts) => {
        seen.push(verifyOpts?.projectRoot);
        return { ok: true, output: '' };
      },
      evaluateGate: async () => ({ verdict: 'pass', reasoning: 'ok' }),
    });

    // EVERY spawn, not a count. The gate body runs its verify precondition once
    // per attempt, and how many attempts a passing gate makes is the gate's
    // business -- pinning the number here would make this guard fail for a reason
    // that has nothing to do with the project root.
    assert.ok(seen.length >= 1, 'the verify command never ran, so the guard proved nothing');
    assert.deepEqual([...new Set(seen)], ['C:/the/repo'], 'a verify spawn got no project root');
  });

  it('forwards it on the CONCURRENT path too', async () => {
    // The legacy engine dropped it at BOTH call sites and a fix applied to only
    // one left parallelPhases workflows broken in exactly the same way. The graph
    // engine has one gate construction site rather than two, which is why this
    // cannot regress independently -- the test states it anyway, because the
    // property the product depends on is "parallel phases still get a root".
    const dir = seedWorkflow({
      gate: null,
      parallelPhases: true,
      phases: [
        { id: 'phase-1', name: 'P1', dependsOn: [], branches: [{ id: 'b1', name: 'B1', prdFile: 'branches/b1/prd.md', agent: 'pi' }], gate: gateOf() },
        { id: 'phase-2', name: 'P2', dependsOn: [], branches: [{ id: 'b2', name: 'B2', prdFile: 'branches/b2/prd.md', agent: 'pi' }], gate: gateOf({ id: 'gate-2' }) },
      ],
    });
    const seen = [];

    await run(dir, {
      projectRoot: 'C:/the/repo',
      evaluateGate: async (_dir, _phase, _ps, gateOpts) => {
        seen.push(gateOpts.projectRoot);
        return { verdict: 'pass', reasoning: 'ok' };
      },
    });

    assert.equal(seen.length, 2, `expected both gates to run, got ${seen.length}`);
    assert.deepEqual([...new Set(seen)], ['C:/the/repo'], 'the concurrent path dropped the project root');
  });

  it('does not INVENT a root when the caller supplied none', async () => {
    // Undefined must stay undefined: safeSpawn then falls back to its own
    // package.json walk from process.cwd(), which is the documented behaviour.
    // Substituting the workflow dir here would be worse than passing nothing --
    // it is a directory that provably has no package.json.
    const dir = seedWorkflow({ gate: gateOf() });
    const seen = [];

    await run(dir, {
      evaluateGate: async (_dir, _phase, _ps, gateOpts) => {
        seen.push(gateOpts.projectRoot);
        return { verdict: 'pass', reasoning: 'ok' };
      },
    });

    assert.equal(seen.length, 1);
    assert.ok(seen[0] === undefined || seen[0] === null, `got ${JSON.stringify(seen[0])}`);
    assert.notEqual(seen[0], dir, 'the workflow dir must never be used as the binary-resolution root');
  });
});
