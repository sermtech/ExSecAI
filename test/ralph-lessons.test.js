/**
 * guardrails.md lessons on any model (2026-09-24).
 * Spec: docs/plans/2026-09-24-ralph-small-model-support.md
 *
 * Replaces the whole-file consolidation, which small models could not do (one
 * spent its whole output on thinking; a local 9B ran 39 minutes without an
 * answer). Now:
 * - the AUTHORED part of guardrails.md (above a `## Lessons...` heading) is never
 *   rewritten and always injected verbatim;
 * - long lessons are shortened a few at a time, each item verified, originals
 *   archived, failures left as they were;
 * - the prompt carries the newest lessons that fit a budget, plus a count line.
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import {
  splitGuardrails, renderGuardrailsForPrompt, LESSONS_PROMPT_BUDGET_CHARS, LESSON_MAX_CHARS, runRalphLoop,
} from '../scripts/ralph/ralph.ts';

const AUTHORED = '# Guardrails\n\n## RULE ZERO\n\nTick the boxes.\n\n';
const long = (n) => `- Do NOT repeat mistake ${n}. ${'Background story that explains it at length. '.repeat(6)}(iter ${n})`;

describe('splitGuardrails (pure)', () => {
  it('splits authored text from lesson items under a Lessons heading, any casing', () => {
    for (const heading of ['## Lessons (loop-managed)', '## LESSONS ADDED BY ITERATIONS']) {
      const s = splitGuardrails(`${AUTHORED}${heading}\n\n- a (iter 1)\n- b wraps\n  onto two lines (iter 2)\n`);
      assert.equal(s.authoredEnd, AUTHORED.length);
      assert.deepEqual(s.items.map((i) => i.text), ['a (iter 1)', 'b wraps onto two lines (iter 2)']);
    }
  });

  it('a file with no ## headings is all lessons; headings but no Lessons heading has none', () => {
    assert.equal(splitGuardrails('- a\n- b\n').items.length, 2);
    assert.equal(splitGuardrails('- a\n- b\n').authoredEnd, 0);
    const noLessons = splitGuardrails(`${AUTHORED}- a bullet in an authored section\n`);
    assert.equal(noLessons.items.length, 0);
    assert.equal(noLessons.hasLessonsHeading, false);
  });
});

describe('renderGuardrailsForPrompt (pure)', () => {
  it('is verbatim while the lessons fit the budget', () => {
    const g = `${AUTHORED}## Lessons (loop-managed)\n\n- a (iter 1)\n`;
    assert.equal(renderGuardrailsForPrompt(g), g);
  });

  it('over budget: authored text verbatim, the NEWEST lessons that fit, and a count line', () => {
    const items = Array.from({ length: 80 }, (_, k) => `- lesson ${k} ${'x'.repeat(180)} (iter ${k})`);
    const g = `${AUTHORED}## Lessons (loop-managed)\n\n${items.join('\n')}\n`;
    const out = renderGuardrailsForPrompt(g);
    assert.ok(out.startsWith(AUTHORED), 'authored text changed');
    assert.match(out, /lesson 79 /);
    assert.doesNotMatch(out, /lesson 0 /);
    assert.match(out, /\d+ older lessons are in guardrails\.md/);
    assert.ok(out.length - AUTHORED.length <= LESSONS_PROMPT_BUDGET_CHARS + 200);
    assert.ok(out.indexOf('lesson 78 ') < out.indexOf('lesson 79 '), 'original order not kept');
  });
});

let tmp;
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });

const PRD = '# PRD\n\n### US-001: Write [Priority: 1]\n- [ ] out.md exists\n\n### US-002: Later [Priority: 2]\n- [ ] later\n';

function project(guardrails, prd = PRD) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ralph-lessons-'));
  fs.writeFileSync(path.join(tmp, 'prd.md'), prd, 'utf8');
  if (guardrails !== undefined) fs.writeFileSync(path.join(tmp, 'guardrails.md'), guardrails);
  const git = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore', windowsHide: true });
  git('init'); git('config', 'user.email', 't@l'); git('config', 'user.name', 'lessons');
  git('add', '-A'); git('commit', '-m', 'seed');
}

const isShorten = (o) => o.toolMode === 'read-only' && /Shorten each numbered lesson/.test(o.prompt);

/** reply(prompt) answers the shortening call; the worker ticks US-001 unless idle. */
function agent(reply, calls, { idle = false } = {}) {
  return async (opts) => {
    calls.push(opts);
    if (isShorten(opts)) {
      if (reply instanceof Error) throw reply;
      return { output: typeof reply === 'function' ? reply(opts.prompt) : reply, exitCode: 0, durationMs: 1 };
    }
    if (!idle) {
      fs.writeFileSync(path.join(tmp, 'out.md'), 'done', 'utf8');
      const p = path.join(tmp, 'prd.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('- [ ] out.md', '- [x] out.md'), 'utf8');
    }
    return { output: 'worked', exitCode: 0, durationMs: 1 };
  };
}

async function run(execute, over = {}) {
  const realExit = process.exit;
  process.exit = ((c) => { throw new Error(`__exit:${c}`); });
  try {
    await runRalphLoop({
      agent: { name: 'fake', isAvailable: async () => true, execute },
      prdPath: path.join(tmp, 'prd.md'),
      promptPath: path.join(import.meta.dirname, '..', 'scripts', 'ralph', 'PROMPT.md'),
      progressPath: path.join(tmp, 'progress.md'),
      maxIterations: 1, timeoutMs: 5000, delayMs: 0,
      completionSignal: '<promise>COMPLETE</promise>',
      dryRun: false, verbose: false, verifyEdits: false, stuckThreshold: 3,
      ...over,
    });
  } catch (err) {
    if (!/^__exit:/.test(err.message)) throw err;
  } finally {
    process.exit = realExit;
  }
}

const read = (f) => fs.readFileSync(path.join(tmp, f), 'utf8');
const GUARD = `${AUTHORED}## Lessons (loop-managed)\n\n${long(1)}\n- already short (iter 2)\n${long(3)}\n`;
const GOOD = '1: Do NOT repeat mistake 3. (iter 3)\n2: Do NOT repeat mistake 1. (iter 1)\n';

describe('lessons are shortened a few at a time, verified, and never lost', () => {
  it('long lessons shortened before the story; authored text and short lessons untouched', async () => {
    project(GUARD);
    const calls = [];
    await run(agent(GOOD, calls));
    const g = read('guardrails.md');
    assert.ok(g.startsWith(AUTHORED), 'authored text was rewritten');
    assert.match(g, /^- Do NOT repeat mistake 1\. \(iter 1\)$/m);
    assert.match(g, /^- Do NOT repeat mistake 3\. \(iter 3\)$/m);
    assert.match(g, /^- already short \(iter 2\)$/m);
    assert.ok(read('guardrails-archive.md').includes('Background story'), 'originals not archived');
    assert.match(read('progress.md'), /Lessons shortened/);
    const s = calls.findIndex(isShorten);
    const w = calls.findIndex((c) => c.toolMode !== 'read-only');
    assert.ok(s >= 0 && w > s, 'shortening must run before the story');
    assert.doesNotMatch(calls[w].prompt, /Background story/, 'the story saw the long versions');
  });

  it('newest lessons are shortened first, and the prompt numbers only the long ones', async () => {
    project(GUARD);
    const calls = [];
    await run(agent(GOOD, calls));
    const p = calls.find(isShorten).prompt;
    assert.ok(p.indexOf('mistake 3') < p.indexOf('mistake 1'), 'newest-first order');
    assert.doesNotMatch(p, /already short/);
  });

  it('an item that comes back missing, longer, or without its (iter N) tag keeps its original', async () => {
    project(GUARD);
    await run(agent('1: Do NOT repeat mistake 3.\n', []));
    const g = read('guardrails.md');
    assert.ok(g.includes(long(1).slice(2)), 'missing item was changed');
    assert.ok(g.includes(long(3).slice(2)), 'tag-dropping item was accepted');
  });

  for (const [label, reply] of [['adapter error', new Error('boom')], ['garbage', 'I cannot do this.']]) {
    it(`${label}: guardrails.md byte-identical and the story still runs`, async () => {
      project(GUARD);
      const before = fs.readFileSync(path.join(tmp, 'guardrails.md'));
      const calls = [];
      await run(agent(reply, calls));
      assert.ok(fs.readFileSync(path.join(tmp, 'guardrails.md')).equals(before));
      assert.ok(calls.some((c) => c.toolMode !== 'read-only'));
    });
  }

  it('a lesson that failed is not retried within the run', async () => {
    project(GUARD);
    const calls = [];
    await run(agent('nothing useful', calls, { idle: true }), { maxIterations: 3 });
    assert.equal(calls.filter(isShorten).length, 1);
  });

  it('the loop\'s own edit does not count as the story\'s work', async () => {
    project(GUARD);
    await run(agent(GOOD, [], { idle: true }));
    assert.equal(JSON.parse(read('ralph-state.json'))['US-001']?.failures, 1);
  });

  it('uses the Consolidation role runtime', async () => {
    project(GUARD, PRD.replace('# PRD\n', '# PRD\n\n## Defaults\nModel: prd/m\nConsolidation-Model: small/m\nConsolidation-Thinking: low\n'));
    const calls = [];
    await run(agent(GOOD, calls));
    const s = calls.find(isShorten);
    assert.equal(s.modelSpec, 'small/m');
    assert.equal(s.thinking, 'low');
  });

  it('CRLF files stay CRLF', async () => {
    project(GUARD.replace(/\n/g, '\r\n'));
    await run(agent(GOOD, []));
    const raw = read('guardrails.md');
    assert.ok(raw.includes('\r\n') && !/[^\r]\n/.test(raw), 'line endings changed');
  });

  it('no long lessons: no call; a missing Lessons heading is added once, after the authored text', async () => {
    project(`${AUTHORED}- an authored bullet\n`);
    const calls = [];
    await run(agent(GOOD, calls));
    assert.equal(calls.filter(isShorten).length, 0);
    const g = read('guardrails.md');
    assert.ok(g.startsWith(`${AUTHORED}- an authored bullet\n`));
    assert.equal((g.match(/^## Lessons/gim) || []).length, 1);
  });

  it('the story prompt carries the bounded lessons, not the whole file', async () => {
    const items = Array.from({ length: 80 }, (_, k) => `- lesson ${k} ${'y'.repeat(150)} (iter ${k})`).join('\n');
    project(`${AUTHORED}## Lessons (loop-managed)\n\n${items}\n`);
    const calls = [];
    await run(agent(GOOD, calls));
    const worker = calls.find((c) => c.toolMode !== 'read-only');
    assert.match(worker.prompt, /RULE ZERO/);
    assert.match(worker.prompt, /lesson 79 /);
    assert.doesNotMatch(worker.prompt, /lesson 0 /);
    assert.match(worker.prompt, /older lessons are in guardrails\.md/);
  });

  it(`the target length is ${LESSON_MAX_CHARS} characters and is stated in the prompt`, async () => {
    project(GUARD);
    const calls = [];
    await run(agent(GOOD, calls));
    assert.match(calls.find(isShorten).prompt, new RegExp(`at most ${LESSON_MAX_CHARS} characters`));
  });
});
