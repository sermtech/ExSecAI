/**
 * Branch identity reaching the loop (2026-08-06, defect C).
 *
 * `agentPersona`, `contextDir`, `timeout` and `delay` are authored per branch in
 * workflow.json by both the generator and the visual editor; `agentPersona` is
 * editable in PropertiesPanel and drawn on BranchNode. startBranch passed NONE
 * of them to createLoop, so every branch of every workflow ran with the generic
 * PRD prompt, no role, no knowledge of its context/ dir, and ralph's default
 * timeout regardless of what the workflow said.
 */

import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { startBranch, resolveBranchPrompt } from '../scripts/supervisor/workflow-branch-launcher.js';

const SAFE_PROMPT = 'Edit {{PRD_FILENAME}}\n{{PRD}}\nDone: <promise>COMPLETE</promise>\n';
// What every workflow folder created before 2026-08-06 actually contains.
const LEGACY_UNSAFE_PROMPT = '## Your Role\n{{AGENT_PERSONA_CONTENT}}\n## Task\n{{PRD}}\n';

let tmp;
let loopService;
let created;

function setup() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-identity-'));
  fs.mkdirSync(path.join(tmp, 'branches', 'branch-1a'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'branches', 'branch-1a', 'prd.md'),
    '# PRD\n\n### US-001: T [Priority: 1]\n- [ ] do it\n', 'utf8');
  created = [];
  loopService = {
    listLoops: () => [],
    createLoop: mock.fn((opts) => { created.push(opts); return { id: 'loop-1' }; }),
    startLoop: mock.fn(() => ({ ok: true })),
  };
}

function branch(extra = {}) {
  return { id: 'branch-1a', name: 'B', prdFile: 'branches/branch-1a/prd.md', agent: 'pi', ...extra };
}

describe('startBranch wires branch identity into the loop', () => {
  beforeEach(setup);
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); mock.restoreAll(); });

  it('resolves agentPersona against the WORKFLOW dir and passes it', () => {
    // workflow.json stores it as 'agents/<name>.md', i.e. relative to the
    // workflow root -- OUTSIDE the branch dir.
    fs.mkdirSync(path.join(tmp, 'agents'), { recursive: true });
    const persona = path.join(tmp, 'agents', 'researcher.md');
    fs.writeFileSync(persona, 'You are a researcher.', 'utf8');

    startBranch(tmp, branch({ agentPersona: 'agents/researcher.md' }), loopService);

    assert.equal(created[0].personaPath, persona);
  });

  it('passes contextDir when it exists', () => {
    const ctx = path.join(tmp, 'branches', 'branch-1a', 'context');
    fs.mkdirSync(ctx, { recursive: true });

    startBranch(tmp, branch({ contextDir: 'branches/branch-1a/context/' }), loopService);

    assert.equal(created[0].contextDir, path.resolve(ctx));
  });

  it('passes timeout and delay', () => {
    startBranch(tmp, branch({ timeout: 900000, delay: 5000 }), loopService);

    assert.equal(created[0].timeout, 900000);
    assert.equal(created[0].delay, 5000);
  });

  it('omits a persona whose file is missing rather than pointing ralph at nothing', () => {
    // The generator defaults agentPersona to `agents/<slug>.md` whether or not
    // it wrote one, so a dangling path is the common case, not an exotic one.
    startBranch(tmp, branch({ agentPersona: 'agents/never-written.md' }), loopService);

    assert.equal(created[0].personaPath, undefined);
  });

  it('omits a contextDir that does not exist', () => {
    startBranch(tmp, branch({ contextDir: 'branches/branch-1a/nope/' }), loopService);

    assert.equal(created[0].contextDir, undefined);
  });

  it('adopts a branch PROMPT.md that carries the load-bearing rules', () => {
    fs.writeFileSync(path.join(tmp, 'branches', 'branch-1a', 'PROMPT.md'), SAFE_PROMPT, 'utf8');

    startBranch(tmp, branch(), loopService);

    assert.equal(created[0].promptPath, path.join(tmp, 'branches', 'branch-1a', 'PROMPT.md'));
  });

  it('REFUSES a legacy branch PROMPT.md that would make the loop re-run finished work', () => {
    // Every workflow folder generated before 2026-08-06 holds this shape, and
    // the generator only replaces it under --force, so adopting whatever exists
    // would regress exactly the loops this change is meant to help.
    fs.writeFileSync(path.join(tmp, 'branches', 'branch-1a', 'PROMPT.md'), LEGACY_UNSAFE_PROMPT, 'utf8');

    startBranch(tmp, branch(), loopService);

    assert.equal(created[0].promptPath, undefined,
      'an unsafe template was adopted -- the branch would never tick a checkbox');
  });

  it('says WHY it refused, in the workflow log', () => {
    fs.writeFileSync(path.join(tmp, 'branches', 'branch-1a', 'PROMPT.md'), LEGACY_UNSAFE_PROMPT, 'utf8');
    const logPath = path.join(tmp, 'workflow.log');

    resolveBranchPrompt(path.join(tmp, 'branches', 'branch-1a'), logPath);

    const log = fs.readFileSync(logPath, 'utf8');
    assert.match(log, /Ignoring/);
    assert.match(log, /\{\{PRD_FILENAME\}\}/, 'the log must name what was missing');
  });

  it('leaves an ordinary branch with no identity fields untouched', () => {
    startBranch(tmp, branch(), loopService);

    const c = created[0];
    assert.equal(c.personaPath, undefined);
    assert.equal(c.contextDir, undefined);
    assert.equal(c.timeout, undefined);
    assert.equal(c.delay, undefined);
  });
});

/**
 * Identity reaching a branch that has ALREADY RUN (2026-08-06, second pass).
 *
 * The fix above only ever ran on the create path. `startBranch` short-circuits on
 * an existing loop for the branch dir and restarts it as-is, so every later edit
 * to workflow.json -- model, persona, context dir, timeout, iterations -- was
 * discarded for any branch that had run once. Observed live: the workflow model
 * was repointed at a working provider, every file on disk agreed, and the branch
 * came back up on the dead one.
 *
 * This is worse than config that is merely unreachable: it reads as applied.
 */
describe('startBranch reapplies identity to a branch that has already run', () => {
  let updated;

  function existingLoop(status = 'idle') {
    updated = [];
    loopService = {
      listLoops: () => [{
        id: 'loop-1',
        directory: path.resolve(tmp, 'branches', 'branch-1a'),
        status,
      }],
      createLoop: mock.fn(() => {
        throw new Error('createLoop must not be called for a branch that already has a loop');
      }),
      updateLoop: mock.fn((id, fields) => { updated.push({ id, fields }); return fields; }),
      startLoop: mock.fn(() => ({ ok: true })),
    };
  }

  beforeEach(setup);
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); mock.restoreAll(); });

  it('picks up a model changed at the workflow level', () => {
    existingLoop();

    startBranch(tmp, branch(), loopService, { model: 'llama-swap/new-model' });

    assert.equal(updated.length, 1, 'the existing loop was restarted without reapplying config');
    assert.equal(updated[0].id, 'loop-1');
    assert.equal(updated[0].fields.model, 'llama-swap/new-model');
  });

  it('lets a branch-level model still win over the workflow default', () => {
    existingLoop();

    startBranch(tmp, branch({ model: 'llama-swap/branch-pinned' }), loopService, {});

    assert.equal(updated[0].fields.model, 'llama-swap/branch-pinned');
  });

  it('picks up a persona, context dir, timeout and iteration count', () => {
    fs.mkdirSync(path.join(tmp, 'agents'), { recursive: true });
    const persona = path.join(tmp, 'agents', 'architect.md');
    fs.writeFileSync(persona, 'You are an architect.', 'utf8');
    const ctx = path.join(tmp, 'branches', 'branch-1a', 'context');
    fs.mkdirSync(ctx, { recursive: true });
    existingLoop();

    startBranch(tmp, branch({
      agentPersona: 'agents/architect.md',
      contextDir: 'branches/branch-1a/context/',
      timeout: 900000,
      delay: 5000,
      maxIterations: 12,
    }), loopService);

    const f = updated[0].fields;
    assert.equal(f.personaPath, persona);
    assert.equal(f.contextDir, path.resolve(ctx));
    assert.equal(f.timeout, 900000);
    assert.equal(f.delay, 5000);
    assert.equal(f.maxIterations, 12);
  });

  it('CLEARS a persona that was removed from workflow.json rather than keeping the stale one', () => {
    // null, not undefined: `updateLoop` only assigns fields that are !== undefined,
    // so undefined would silently leave the old persona in place -- the very
    // failure this block exists to stop.
    existingLoop();

    startBranch(tmp, branch(), loopService);

    assert.equal(updated[0].fields.personaPath, null);
    assert.equal(updated[0].fields.contextDir, null);
  });

  it('starts the loop after reapplying, not before', () => {
    existingLoop();

    startBranch(tmp, branch(), loopService, { model: 'llama-swap/new-model' });

    assert.equal(loopService.startLoop.mock.callCount(), 1);
    assert.equal(loopService.startLoop.mock.calls[0].arguments[0], 'loop-1');
  });

  it('leaves a RUNNING branch alone -- updateLoop refuses mid-run (409)', () => {
    // Accepted limit: a branch already running keeps its old config until it
    // stops. Reapplying would throw, and killing a working iteration to change a
    // model is worse than letting it finish.
    existingLoop('running');

    const res = startBranch(tmp, branch(), loopService, { model: 'llama-swap/new-model' });

    assert.equal(updated.length, 0);
    assert.equal(loopService.startLoop.mock.callCount(), 0);
    assert.equal(res.loopId, 'loop-1');
  });
});
