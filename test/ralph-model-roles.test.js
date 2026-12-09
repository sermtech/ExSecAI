/**
 * Who does what (2026-09-24). Spec: docs/plans/2026-09-24-ralph-small-model-support.md
 *
 * By DEFAULT the harness and model chosen for the whole PRD (## Defaults, else the
 * CLI) do everything besides the stories themselves: judging and lesson cleanup.
 * A story that pins its own Model: does not drag the judge along. Each role can be
 * overridden in ## Defaults: <Role>-Model / <Role>-Harness / <Role>-Thinking, for
 * roles Judge and Consolidation. No model-specific behaviour anywhere.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import {
  parsePrdDefaults, prdRuntime, resolveRoleRuntime, piRunnerThinkingExpr, runRalphLoop,
} from '../scripts/ralph/ralph.ts';

describe('role runtime resolution (pure)', () => {
  it('parses every role line from ## Defaults', () => {
    const d = parsePrdDefaults([
      '# P', '', '## Defaults', 'Model: prd/model', 'Harness: pi',
      'Judge-Model: j/model', 'Judge-Harness: claude', 'Judge-Thinking: low',
      'Consolidation-Model: c/model', 'Consolidation-Harness: pi', 'Consolidation-Thinking: high',
      '', '### US-001: x', '',
    ].join('\n'));
    assert.deepEqual(d, {
      model: 'prd/model', harness: 'pi',
      judgeModel: 'j/model', judgeHarness: 'claude', judgeThinking: 'low',
      consolidationModel: 'c/model', consolidationHarness: 'pi', consolidationThinking: 'high',
    });
  });

  it('the PRD runtime is ## Defaults over the CLI', () => {
    assert.deepEqual(prdRuntime({}, { model: 'cli/m', harness: 'pi' }), { model: 'cli/m', harness: 'pi' });
    assert.deepEqual(prdRuntime({ model: 'prd/m', harness: 'claude-code' }, { model: 'cli/m', harness: 'pi' }),
      { model: 'prd/m', harness: 'claude' });
  });

  it('by default every role runs on the PRD runtime, with the model\'s own thinking', () => {
    const prd = { model: 'prd/m', harness: 'pi' };
    for (const role of ['judge', 'consolidation']) {
      assert.deepEqual(resolveRoleRuntime(role, {}, prd), { model: 'prd/m', harness: 'pi', thinking: undefined });
    }
  });

  it('a role override wins, field by field', () => {
    const r = resolveRoleRuntime('consolidation', { consolidationModel: 'c/m', consolidationThinking: 'off' },
      { model: 'prd/m', harness: 'pi' });
    assert.deepEqual(r, { model: 'c/m', harness: 'pi', thinking: 'off' });
  });

  it('bad harness or thinking values fail fast, naming the role', () => {
    assert.throws(() => resolveRoleRuntime('judge', { judgeHarness: 'nope' }, { harness: 'pi' }), /Judge.*Unknown harness/);
    assert.throws(() => resolveRoleRuntime('consolidation', { consolidationThinking: 'extreme' }, { harness: 'pi' }),
      /Consolidation-Thinking.*extreme/);
  });

  it('pi gets thinkingLevel only when a thinking level is set', () => {
    assert.equal(piRunnerThinkingExpr(undefined), '');
    assert.equal(piRunnerThinkingExpr('low'), 'thinkingLevel: "low",');
  });
});

let tmp;
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });

function project(prd) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-roles-'));
  fs.writeFileSync(path.join(tmp, 'prd.md'), prd, 'utf8');
  const git = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore', windowsHide: true });
  git('init'); git('config', 'user.email', 't@l'); git('config', 'user.name', 'roles');
  git('add', '-A'); git('commit', '-m', 'seed');
}

async function run(prdText, calls, over = {}) {
  project(prdText);
  const realExit = process.exit;
  let code = null;
  process.exit = ((c) => { code = c; throw new Error(`__exit:${c}`); });
  try {
    await runRalphLoop({
      agent: {
        name: 'fake', isAvailable: async () => true,
        execute: async (opts) => {
          calls.push(opts);
          if (opts.toolMode === 'read-only') return { output: 'CRITERION 1: YES - ok\nVERDICT: PASS', exitCode: 0, durationMs: 1 };
          fs.writeFileSync(path.join(tmp, 'essay.md'), 'x', 'utf8');
          const p = path.join(tmp, 'prd.md');
          fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('- [ ] essay.md', '- [x] essay.md'), 'utf8');
          return { output: 'done', exitCode: 0, durationMs: 1 };
        },
      },
      prdPath: path.join(tmp, 'prd.md'),
      promptPath: path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md'),
      progressPath: path.join(tmp, 'progress.md'),
      maxIterations: 1, timeoutMs: 5000, delayMs: 0,
      completionSignal: '<promise>COMPLETE</promise>',
      dryRun: false, verbose: false, verifyEdits: false, stuckThreshold: 3,
      modelSpec: 'cli/model',
      ...over,
    });
  } catch (err) {
    if (!/^__exit:/.test(err.message)) throw err;
  } finally {
    process.exit = realExit;
  }
  return code;
}

const STORY_PINS_ITS_OWN_MODEL = (defaults) => [
  '# PRD', '', '## Defaults', ...defaults, '',
  '### US-001: Essay [Priority: 1]', 'Model: cheap/story-model', 'Review: llm-judge', '- [ ] essay.md exists', '',
  '### US-002: Later [Priority: 2]', '- [ ] later', '',
].join('\n');

describe('the judge runs on the PRD runtime by default', () => {
  it('not on the model a story pinned for itself', async () => {
    const calls = [];
    await run(STORY_PINS_ITS_OWN_MODEL(['Model: prd/model']), calls);
    const worker = calls.find((c) => c.toolMode !== 'read-only');
    const judge = calls.find((c) => c.toolMode === 'read-only');
    assert.equal(worker.modelSpec, 'cheap/story-model');
    assert.equal(judge.modelSpec, 'prd/model');
    assert.equal(judge.thinking, undefined, 'no thinking level unless one is configured');
  });

  it('Judge-Model and Judge-Thinking override it', async () => {
    const calls = [];
    await run(STORY_PINS_ITS_OWN_MODEL(['Model: prd/model', 'Judge-Model: other/model', 'Judge-Thinking: high']), calls);
    const judge = calls.find((c) => c.toolMode === 'read-only');
    assert.equal(judge.modelSpec, 'other/model');
    assert.equal(judge.thinking, 'high');
  });

  it('an invalid role value stops the loop before iteration 1', async () => {
    const calls = [];
    const code = await run(STORY_PINS_ITS_OWN_MODEL(['Judge-Thinking: extreme']), calls);
    assert.equal(code, 1);
    assert.equal(calls.length, 0);
  });
});
