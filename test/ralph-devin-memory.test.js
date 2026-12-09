/**
 * `--devin` memory (2026-09-27): the full story of a loop, kept on disk and
 * navigable by later fresh-context iterations, never loaded wholesale.
 *
 * Four things, each tested where it is wired, not only where it is written:
 *   1. every iteration's output is saved as a transcript under `.ralph-memory/`
 *      with a one-line INDEX entry, and the memory folder is invisible to git
 *      (goal mode counts ANY working-tree change as progress);
 *   2. the RUNNER appends its own `### Runner record` to progress.md on every
 *      iteration, a timed-out one included, so a missing agent handoff no longer
 *      leaves the next iteration blind;
 *   3. the prompt carries a `{{DEVIN_BLOCK}}`: the index tail, the search rule and
 *      the fixed handoff fields with a `Look up:` pointer line;
 *   4. goal mode replaces its "merge overlapping lines" nudge (a whole-file
 *      rewrite by the agent) with PRD mode's one-lesson-at-a-time shortening.
 * Off by default: a loop without the flag gets a byte-identical prompt.
 */

import { describe, it, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync, spawnSync } from 'child_process';
import { runRalphLoop, isRunnerArtifact } from '../scripts/ralph/ralph.ts';
import { runGoalLoop, initGoalLoop } from '../scripts/ralph/goal-loop.ts';
import {
  DEVIN_DIR, ensureDevinMemory, recordIteration, devinPromptBlock,
} from '../scripts/ralph/devin-memory.ts';

const RALPH_DIR = path.join(import.meta.dirname, '..', 'scripts', 'ralph');
const PRD_PROMPT = path.join(RALPH_DIR, 'PROMPT.md');
const GOAL_PROMPT = path.join(RALPH_DIR, 'GOAL-PROMPT.md');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore', windowsHide: true });
const gitStatus = (cwd) => execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', windowsHide: true });

function gitRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  git(dir, 'init'); git(dir, 'config', 'user.email', 't@l'); git(dir, 'config', 'user.name', 'devin');
  return dir;
}

// ---------------------------------------------------------------------------
// The module on its own
// ---------------------------------------------------------------------------

describe('devin-memory module', () => {
  let dir;
  beforeEach(() => { dir = gitRepo('devin-mod-'); git(dir, 'commit', '--allow-empty', '-m', 'seed'); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('hides the memory folder from git, once', () => {
    ensureDevinMemory(dir);
    ensureDevinMemory(dir);
    fs.writeFileSync(path.join(dir, DEVIN_DIR, 'iterations', 'x.md'), 'x');
    assert.equal(gitStatus(dir).trim(), '', 'a transcript made the tree dirty -- goal mode would never see a stall');
    const exclude = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8');
    assert.equal(exclude.split('\n').filter((l) => l.trim() === `${DEVIN_DIR}/`).length, 1);
  });

  it('writes a transcript and one index line, numbered across runs', () => {
    ensureDevinMemory(dir);
    const a = recordIteration(dir, {
      iteration: 1, label: 'US-001: Write spec', exitCode: 0, durationMs: 65000,
      outcome: 'story complete', changedFiles: ['spec.md', 'src/a.ts'], output: 'AGENT SAID HELLO',
    });
    // A second RUN restarts the loop's own counter at 1; the file must not be overwritten.
    const b = recordIteration(dir, {
      iteration: 1, label: 'US-002: Next', exitCode: 0, durationMs: 1000,
      outcome: 'no progress', changedFiles: [], output: 'SECOND',
    });
    assert.notEqual(a.transcript, b.transcript);
    assert.match(fs.readFileSync(path.join(dir, a.transcript), 'utf8'), /AGENT SAID HELLO/);
    const index = fs.readFileSync(path.join(dir, DEVIN_DIR, 'INDEX.md'), 'utf8').trim().split('\n');
    assert.equal(index.length, 2);
    assert.match(index[0], /US-001: Write spec/);
    assert.match(index[0], /spec\.md/);
    assert.ok(index[0].includes(a.transcript), 'the index must say where the transcript is');
  });

  it('says TIMED OUT for exit 124, in the index and in the runner record', () => {
    ensureDevinMemory(dir);
    const r = recordIteration(dir, {
      iteration: 3, label: 'goal', exitCode: 124, durationMs: 3600000,
      outcome: 'not done', changedFiles: null, output: 'partial work\n[RALPH] Iteration timed out.',
    });
    assert.match(r.runnerRecord, /^### Runner record \(iteration 3\)/m);
    assert.match(r.runnerRecord, /timed out/i);
    assert.match(fs.readFileSync(path.join(dir, DEVIN_DIR, 'INDEX.md'), 'utf8'), /timed out/i);
  });

  it('prompt block carries the index TAIL, the search rule and the Look up field', () => {
    ensureDevinMemory(dir);
    for (let i = 1; i <= 30; i++) {
      recordIteration(dir, { iteration: i, label: `L${i}x`, exitCode: 0, durationMs: 1, outcome: 'o', changedFiles: [], output: '' });
    }
    const block = devinPromptBlock(dir);
    assert.match(block, /L30x/);
    assert.doesNotMatch(block, /L1x/, 'the whole index was injected; it must be a bounded tail');
    assert.match(block, /Look up:/);
    assert.match(block, new RegExp(DEVIN_DIR.replace('.', '\\.')));
  });

  it('counts memory files as runner artifacts', () => {
    assert.equal(isRunnerArtifact(`${DEVIN_DIR}/iterations/0001.md`), true);
    assert.equal(isRunnerArtifact(`${DEVIN_DIR}/INDEX.md`), true);
  });
});

// ---------------------------------------------------------------------------
// PRD mode wiring (real runRalphLoop, fake agent, real git)
// ---------------------------------------------------------------------------

const PRD = [
  '# PRD: Probe', '',
  '### US-001: Write the spec [Priority: 1]', '- [ ] produce spec.md', '',
  '### US-002: Later [Priority: 2]', '- [ ] something else', '',
].join('\n');

function prdConfig(tmp, execute, over = {}) {
  return {
    agent: { name: 'fake', isAvailable: async () => true, execute },
    prdPath: path.join(tmp, 'prd.md'), promptPath: PRD_PROMPT, progressPath: path.join(tmp, 'progress.md'),
    maxIterations: 2, timeoutMs: 10000, delayMs: 0, completionSignal: '<promise>COMPLETE</promise>',
    dryRun: false, verbose: false, verifyEdits: false, stuckThreshold: 3, ...over,
  };
}

async function runTrapped(cfg) {
  const realExit = process.exit;
  process.exit = ((code) => { throw new Error(`__exit:${code}`); });
  try {
    await runRalphLoop(cfg);
    return null;
  } catch (err) {
    const m = /^__exit:(\d+)/.exec(err.message);
    if (!m) throw err;
    return Number(m[1]);
  } finally { process.exit = realExit; }
}

describe('PRD mode with --devin', () => {
  let tmp;
  beforeEach(() => {
    tmp = gitRepo('devin-prd-');
    fs.writeFileSync(path.join(tmp, 'prd.md'), PRD, 'utf8');
    git(tmp, 'add', '-A'); git(tmp, 'commit', '-m', 'seed');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('records each iteration and shows iteration 1 to iteration 2', async () => {
    const prompts = [];
    let n = 0;
    await runTrapped(prdConfig(tmp, async (o) => {
      if (o.toolMode === 'read-only') return { output: '', exitCode: 0, durationMs: 1 };
      prompts.push(o.prompt);
      fs.writeFileSync(path.join(tmp, `note-${++n}.md`), 'x');
      return { output: `TRANSCRIPT-MARK-${n}`, exitCode: 0, durationMs: 5 };
    }, { devin: true }));

    const index = fs.readFileSync(path.join(tmp, DEVIN_DIR, 'INDEX.md'), 'utf8');
    assert.equal(index.trim().split('\n').length, 2);
    const progress = fs.readFileSync(path.join(tmp, 'progress.md'), 'utf8');
    assert.match(progress, /### Runner record \(iteration 1\)/);
    assert.match(progress, /### Runner record \(iteration 2\)/);
    assert.match(prompts[1], /## Full history/);
    assert.match(prompts[1], /US-001/, 'iteration 2 was not shown the index line of iteration 1');
    const transcripts = fs.readdirSync(path.join(tmp, DEVIN_DIR, 'iterations'));
    assert.ok(transcripts.some((f) => fs.readFileSync(path.join(tmp, DEVIN_DIR, 'iterations', f), 'utf8').includes('TRANSCRIPT-MARK-1')));
  });

  it('writes a runner record for a timed-out iteration', async () => {
    await runTrapped(prdConfig(tmp, async (o) => {
      if (o.toolMode === 'read-only') return { output: '', exitCode: 0, durationMs: 1 };
      return { output: 'half done\n[RALPH] Iteration timed out.', exitCode: 124, durationMs: 10000 };
    }, { devin: true, maxIterations: 1 }));
    const progress = fs.readFileSync(path.join(tmp, 'progress.md'), 'utf8');
    assert.match(progress, /### Runner record \(iteration 1\)[\s\S]*timed out/i);
  });

  it('memory files do not make an idle iteration productive', async () => {
    await runTrapped(prdConfig(tmp, async () => ({ output: 'I looked around.', exitCode: 0, durationMs: 1 }), { devin: true, maxIterations: 3 }));
    const st = JSON.parse(fs.readFileSync(path.join(tmp, 'ralph-state.json'), 'utf8'));
    assert.equal(st['US-001']?.failures, 3, 'an idle agent was rescued by the runner\'s own memory files');
  });

  it('without the flag: no memory folder and no block in the prompt', async () => {
    const prompts = [];
    await runTrapped(prdConfig(tmp, async (o) => {
      prompts.push(o.prompt);
      return { output: 'x', exitCode: 0, durationMs: 1 };
    }, { maxIterations: 1 }));
    assert.equal(fs.existsSync(path.join(tmp, DEVIN_DIR)), false);
    assert.doesNotMatch(prompts[0], /Full history|DEVIN_BLOCK/);
    assert.doesNotMatch(fs.readFileSync(path.join(tmp, 'progress.md'), 'utf8'), /Runner record/);
  });

  it('appends the memory section to a custom template that has no {{DEVIN_BLOCK}}', async () => {
    // Workflow branches run on their OWN generated templates, and the ones already
    // on disk predate the placeholder; with memory on by default a refusal here
    // would stop every existing workflow at its next start.
    const custom = path.join(tmp, 'custom-prompt.md');
    fs.writeFileSync(custom, 'Do {{NEXT_STORY}}\n{{PRD}}\n');
    const prompts = [];
    await runTrapped(prdConfig(tmp, async (o) => {
      if (o.toolMode !== 'read-only') prompts.push(o.prompt);
      return { output: '', exitCode: 0, durationMs: 1 };
    }, { devin: true, promptPath: custom, maxIterations: 1 }));
    assert.match(prompts[0], /^Do US-001/);
    assert.match(prompts[0], /## Full history[\s\S]*Look up:[\s\S]*$/, 'no memory section in the prompt');
    assert.ok(prompts[0].indexOf('## Full history') > prompts[0].indexOf('# PRD: Probe'), 'the memory section is not after the template');
  });
});

// ---------------------------------------------------------------------------
// Goal mode wiring
// ---------------------------------------------------------------------------

function goalDeps(over = {}) {
  return {
    spawnAndCapture: async () => ({ output: '', exitCode: 0, durationMs: 1 }),
    ensureGitRepo: () => {}, gitCheckpoint: () => {},
    initProgressFile: (p) => { if (!fs.existsSync(p)) fs.writeFileSync(p, '# Progress\n'); },
    printBanner: () => {},
    assembleGuardrails: (layers) => layers.filter(([, c]) => c).map(([h, c]) => `## ${h}\n${c}`).join('\n\n'),
    buildVerifyEditsBlock: () => '',
    readTrimmed: (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } },
    sleep: async () => {}, GIT_TIMEOUT_MS: 1000, PROJECT_ROOT: process.cwd(),
    ...over,
  };
}

function goalConfig(dir, agent, over = {}) {
  return {
    agent, goalPath: path.join(dir, 'goal.md'), promptPath: GOAL_PROMPT, progressPath: path.join(dir, 'progress.md'),
    maxIterations: 2, timeoutMs: 10000, delayMs: 0, stuckThreshold: 5,
    judge: false, dryRun: false, verbose: false, verifyEdits: false, ...over,
  };
}

const OVER_BUDGET_GUARDRAILS = '# Rules\nauthored\n\n## Lessons (loop-managed)\n\n' +
  Array.from({ length: 70 }, (_, i) => `- lesson number ${i} ${'x'.repeat(80)} (iter ${i})`).join('\n') + '\n';

describe('goal mode with --devin', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-goal-'));
    fs.writeFileSync(path.join(dir, 'goal.md'), '## Goal\nG\n\n## Success Criteria\n- c\n');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('records iterations and shows the index to the next one', async () => {
    const shorten = [];
    initGoalLoop(goalDeps({
      shortenLessons: async () => { shorten.push(1); return false; },
      renderGuardrailsForPrompt: (c) => c, ensureLessonsHeading: () => false,
    }));
    const prompts = [];
    let n = 0;
    const agent = {
      name: 'fake', isAvailable: async () => true,
      execute: async (o) => { prompts.push(o.prompt); return { output: `GOAL-MARK-${++n}`, exitCode: 0, durationMs: 3 }; },
    };
    await runGoalLoop(goalConfig(dir, agent, { devin: true }));
    const index = fs.readFileSync(path.join(dir, DEVIN_DIR, 'INDEX.md'), 'utf8');
    assert.equal(index.trim().split('\n').length, 2);
    assert.match(fs.readFileSync(path.join(dir, 'progress.md'), 'utf8'), /### Runner record \(iteration 1\)/);
    assert.match(prompts[1], /## Full history/);
    assert.equal(shorten.length, 2, 'goal mode did not run lesson shortening each iteration');
  });

  it('drops the whole-file "merge lines" nudge in favour of per-lesson shortening', async () => {
    fs.writeFileSync(path.join(dir, 'guardrails.md'), OVER_BUDGET_GUARDRAILS);
    initGoalLoop(goalDeps({
      shortenLessons: async () => false, renderGuardrailsForPrompt: (c) => c, ensureLessonsHeading: () => false,
    }));
    const prompts = [];
    const agent = { name: 'fake', isAvailable: async () => true, execute: async (o) => { prompts.push(o.prompt); return { output: '', exitCode: 0, durationMs: 1 }; } };
    await runGoalLoop(goalConfig(dir, agent, { devin: true, maxIterations: 1 }));
    assert.doesNotMatch(prompts[0], /merge duplicate or overlapping lines/);
  });

  it('without the flag the nudge and the old behaviour stay', async () => {
    fs.writeFileSync(path.join(dir, 'guardrails.md'), OVER_BUDGET_GUARDRAILS);
    initGoalLoop(goalDeps());
    const prompts = [];
    const agent = { name: 'fake', isAvailable: async () => true, execute: async (o) => { prompts.push(o.prompt); return { output: '', exitCode: 0, durationMs: 1 }; } };
    await runGoalLoop(goalConfig(dir, agent, { maxIterations: 1 }));
    assert.match(prompts[0], /merge duplicate or overlapping lines/);
    assert.doesNotMatch(prompts[0], /Full history/);
    assert.equal(fs.existsSync(path.join(dir, DEVIN_DIR)), false);
  });

  it('appends the memory section to a custom goal template without the placeholder', async () => {
    const custom = path.join(dir, 'custom-goal-prompt.md');
    fs.writeFileSync(custom, 'Goal: {{GOAL}}\n');
    initGoalLoop(goalDeps({ shortenLessons: async () => false, renderGuardrailsForPrompt: (c) => c, ensureLessonsHeading: () => false }));
    const prompts = [];
    const agent = { name: 'fake', isAvailable: async () => true, execute: async (o) => { prompts.push(o.prompt); return { output: '', exitCode: 0, durationMs: 1 }; } };
    await runGoalLoop(goalConfig(dir, agent, { devin: true, maxIterations: 1, promptPath: custom }));
    assert.match(prompts[0], /^Goal: G\n[\s\S]*## Full history/);
  });

  it('fails fast when the lesson helpers were not injected', async () => {
    initGoalLoop(goalDeps());
    const agent = { name: 'fake', isAvailable: async () => true, execute: async () => ({ output: '', exitCode: 0, durationMs: 1 }) };
    await assert.rejects(runGoalLoop(goalConfig(dir, agent, { devin: true, maxIterations: 1 })), /devin/i);
  });
});

// ---------------------------------------------------------------------------
// CLI: memory is the DEFAULT for PRD and goal; --classic is the old behaviour
// ---------------------------------------------------------------------------

function ralphCli(args) {
  return spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(RALPH_DIR, 'ralph.ts'), ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 });
}

describe('CLI default', () => {
  let tmp;
  beforeEach(() => {
    tmp = gitRepo('devin-cli-');
    fs.writeFileSync(path.join(tmp, 'prd.md'), PRD, 'utf8');
    fs.writeFileSync(path.join(tmp, 'goal.md'), '## Goal\nG\n\n## Success Criteria\n- c\n', 'utf8');
    git(tmp, 'add', '-A'); git(tmp, 'commit', '-m', 'seed');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const agentArgs = ['--agent', 'generic', '--generic-cmd', 'node', '--dry-run'];

  it('PRD and goal prompts carry the memory section with no flag at all', () => {
    for (const mode of [['--prd', 'prd.md'], ['--goal', 'goal.md']]) {
      const r = ralphCli([mode[0], path.join(tmp, mode[1]), ...agentArgs]);
      assert.equal(r.status, 0, `${mode[0]} dry run exited ${r.status}: ${r.stderr.slice(-400)}`);
      assert.match(r.stdout, /## Full history/, `${mode[0]}: memory is not the default`);
    }
  });

  it('--classic gives the old prompt', () => {
    for (const mode of [['--prd', 'prd.md'], ['--goal', 'goal.md']]) {
      const r = ralphCli([mode[0], path.join(tmp, mode[1]), ...agentArgs, '--classic']);
      assert.equal(r.status, 0, `${mode[0]} --classic exited ${r.status}: ${r.stderr.slice(-400)}`);
      assert.doesNotMatch(r.stdout, /Full history|DEVIN_BLOCK/, `${mode[0]}: --classic still carries memory`);
    }
  });

  it('--devin and --classic together are refused', () => {
    const r = ralphCli(['--prd', path.join(tmp, 'prd.md'), ...agentArgs, '--devin', '--classic']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--classic/);
  });
});

test('--devin is refused in evolve, gan and workspace mode', () => {
  for (const mode of ['--evolve', '--gan', '--workspace']) {
    const r = spawnSync(process.execPath, ['--import', 'tsx/esm', path.join(RALPH_DIR, 'ralph.ts'), mode, 'nope.md', '--devin'],
      { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 1, `${mode} --devin exited ${r.status}`);
    assert.match(r.stderr, /--devin/, `${mode}: no message naming the flag`);
  }
});

// ---------------------------------------------------------------------------
// Dashboard: a loop started from the dashboard can opt in too
// ---------------------------------------------------------------------------

test('dashboard passes --classic only for a PRD/goal loop that turned memory off', async () => {
  const { classicFlagFor } = await import('../scripts/dashboard/server/lib/ralph-loop-service.js');
  assert.deepEqual(classicFlagFor({ mode: 'prd', devin: false }), ['--classic']);
  assert.deepEqual(classicFlagFor({ mode: 'goal', devin: false }), ['--classic']);
  // Absent or true: ralph's own default (memory on) applies.
  assert.deepEqual(classicFlagFor({ mode: 'prd' }), []);
  assert.deepEqual(classicFlagFor({ mode: 'goal', devin: true }), []);
  // These modes are always classic; nothing to say.
  assert.deepEqual(classicFlagFor({ mode: 'evolve', devin: false }), []);
  assert.deepEqual(classicFlagFor({ mode: 'gan', devin: false }), []);
});

test('dashboard stores devin at creation for PRD/goal, refuses devin:true for other modes, and lets PUT change it', async () => {
  const { RalphLoopService } = await import('../scripts/dashboard/server/lib/ralph-loop-service.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-svc-'));
  try {
    const svc = new RalphLoopService(path.join(root, 'CONFIG'), root);
    const prd = svc.createLoop({ name: 'p', directory: path.join(root, 'p'), prdContent: PRD, devin: true });
    assert.equal(prd.devin, true);
    const goal = svc.createLoop({ name: 'g', mode: 'goal', directory: path.join(root, 'g'),
      goalContent: '## Goal\nG\n\n## Success Criteria\n- c\n', devin: true });
    assert.equal(goal.devin, true);
    assert.throws(() => svc.createLoop({ name: 'e', mode: 'evolve', directory: path.join(root, 'e'),
      evolveContent: '## Goal\nG\n\n## Verification\necho {}\n', devin: true }), /devin/);
    const plain = svc.createLoop({ name: 'q', directory: path.join(root, 'q'), prdContent: PRD });
    assert.equal(plain.devin, undefined, 'absent means the default (memory on)');
    assert.equal(svc.updateLoop(plain.id, { devin: false }).devin, false);
    const classic = svc.createLoop({ name: 'c', directory: path.join(root, 'c'), prdContent: PRD, devin: false });
    assert.equal(classic.devin, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('startLoop really puts classicFlagFor into the argv it spawns', () => {
  // startLoop spawns a real process, so the argv is pinned at the source: a pure
  // helper nobody calls is the "control with nothing behind it" this repo keeps
  // finding (root AGENTS.md, Standing lessons).
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'dashboard', 'server', 'lib', 'ralph-loop-service.js'), 'utf8');
  const argv = /const spawnArgs = \[([\s\S]*?)\];/.exec(src);
  assert.ok(argv, 'spawnArgs literal not found');
  assert.match(argv[1], /\.\.\.classicFlagFor\(config\)/);
});

// ---------------------------------------------------------------------------
// Fixes from the first real run (Ornith 1.5 9B, 2026-09-27)
// ---------------------------------------------------------------------------

test('a pi trace becomes a READABLE transcript, and the raw trace is not kept', async () => {
  const { renderPiTrace } = await import('../scripts/ralph/devin-memory.ts');
  const dir = gitRepo('devin-trace-');
  try {
    const trace = path.join(dir, 'trace.jsonl');
    const ev = [
      { type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'THE WHOLE PROMPT' }] } },
      { type: 'message_update', delta: 'x'.repeat(5000) },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'WHY-I-CHOSE-UNITTEST' }, { type: 'text', text: 'Writing calc.py now.' }] } },
      { type: 'tool_execution_start', toolName: 'write', args: { path: 'calc.py', content: 'def add' } },
      { type: 'tool_execution_end', toolName: 'write', result: { content: [{ type: 'text', text: 'Successfully wrote 32 bytes' }] } },
    ];
    fs.writeFileSync(trace, ev.map((e) => JSON.stringify(e)).join('\n') + '\n{"type":"cut off mid-wri');
    const md = renderPiTrace(trace);
    assert.match(md, /WHY-I-CHOSE-UNITTEST/);
    assert.match(md, /Writing calc\.py now\./);
    assert.match(md, /write[\s\S]*calc\.py/);
    assert.match(md, /Successfully wrote 32 bytes/);
    assert.doesNotMatch(md, /THE WHOLE PROMPT/, 'the prompt is already known; repeating it bloats every transcript');
    assert.ok(md.length < 2000, `rendered ${md.length} chars; streaming deltas leaked in`);

    ensureDevinMemory(dir);
    const r = recordIteration(dir, { iteration: 1, label: 'x', exitCode: 0, durationMs: 1, outcome: 'o', changedFiles: [], output: 'FINAL', traceFile: trace });
    const saved = fs.readFileSync(path.join(dir, r.transcript), 'utf8');
    assert.match(saved, /Successfully wrote 32 bytes/);
    assert.match(saved, /FINAL/);
    assert.deepEqual(fs.readdirSync(path.join(dir, DEVIN_DIR, 'iterations')).filter((f) => f.endsWith('.jsonl')), [],
      'the raw trace was copied (8 MB per iteration measured)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

describe('PRD memory, second round', () => {
  let tmp;
  beforeEach(() => {
    tmp = gitRepo('devin-prd2-');
    fs.writeFileSync(path.join(tmp, 'prd.md'), PRD, 'utf8');
    git(tmp, 'add', '-A'); git(tmp, 'commit', '-m', 'seed');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('the runner record lists files the agent COMMITTED itself', async () => {
    // Measured: Ornith committed its own work, and the record said "files: __pycache__/, trace.jsonl".
    await runTrapped(prdConfig(tmp, async (o) => {
      if (o.toolMode === 'read-only') return { output: '', exitCode: 0, durationMs: 1 };
      fs.writeFileSync(path.join(tmp, 'calc.py'), 'def add(a, b): return a + b\n');
      git(tmp, 'add', 'calc.py'); git(tmp, 'commit', '-m', 'agent commit');
      return { output: 'done', exitCode: 0, durationMs: 1 };
    }, { devin: true, maxIterations: 1 }));
    const record = /### Runner record \(iteration 1\)[\s\S]*?Full transcript/.exec(fs.readFileSync(path.join(tmp, 'progress.md'), 'utf8'))[0];
    assert.match(record, /calc\.py/, `committed file missing from: ${record}`);
    assert.doesNotMatch(record, /trace\.jsonl/, 'runner artifacts are noise in the record');
  });

  it('with memory on the template\'s own handoff format carries the new fields; classic keeps Did/Next', async () => {
    const seen = {};
    for (const devin of [true, false]) {
      await runTrapped(prdConfig(tmp, async (o) => {
        if (o.toolMode !== 'read-only') seen[devin] = seen[devin] || o.prompt;
        return { output: '', exitCode: 0, durationMs: 1 };
      }, { devin, maxIterations: 1 }));
    }
    const on = seen[true];
    const fmt = on.slice(on.indexOf('## Progress File Format'), on.indexOf('## Full history'));
    assert.match(fmt, /- Look up:/, 'the format the agent copies still shows only Did/Next (measured: Ornith copied it)');
    assert.match(fmt, /- Open problems:/);
    assert.match(seen[false], /- Did: \[one line on what this iteration completed\]\n- Next: \[the single most important thing/);
    assert.doesNotMatch(seen[false], /Look up:|\{\{/);
  });
});

test('goal memory: the handoff shape gains a Look up line; classic does not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-goal2-'));
  try {
    fs.writeFileSync(path.join(dir, 'goal.md'), '## Goal\nG\n\n## Success Criteria\n- c\n');
    const seen = {};
    for (const devin of [true, false]) {
      initGoalLoop(goalDeps({ shortenLessons: async () => false, renderGuardrailsForPrompt: (c) => c, ensureLessonsHeading: () => false }));
      const agent = { name: 'fake', isAvailable: async () => true, execute: async (o) => { seen[devin] = seen[devin] || o.prompt; return { output: '', exitCode: 0, durationMs: 1 }; } };
      fs.rmSync(path.join(dir, 'goal-state.json'), { force: true });
      await runGoalLoop(goalConfig(dir, agent, { devin, maxIterations: 1 }));
    }
    assert.match(seen[true], /- Next step: the single exact next action\n\s+- Look up:/);
    assert.doesNotMatch(seen[false], /Look up:|\{\{/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
