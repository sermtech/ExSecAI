/**
 * PRD-mode cross-iteration memory (2026-08-06, spike).
 *
 * Pure unit tests for buildProgressMemory. The design goal is: short runs are
 * byte-identical to today (verbatim), long runs are bounded but never lose the
 * curated `## Codebase Patterns` section or the latest `### Handoff`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildProgressMemory, extractLatestHandoff, extractHeadingBlock } from '../scripts/ralph/progress-memory.ts';

const line = (s, n) => (s + '\n').repeat(n);

describe('buildProgressMemory', () => {
  it('returns short content VERBATIM (the common case, zero regression)', () => {
    const content = '# Progress Log\n\n## Iteration 1\nDid a thing.\n';
    assert.equal(buildProgressMemory(content, { cap: 4000 }), content);
  });

  it('bounds a long log to roughly the cap plus the preserved blocks', () => {
    const content = line('old filler line that should eventually be dropped', 500);
    const out = buildProgressMemory(content, { cap: 2000 });
    assert.ok(out.length < content.length, 'output was not bounded');
    // The most recent lines survive; the very first does not.
    assert.ok(out.includes('truncated'), 'no truncation marker');
  });

  it('keeps the newest content and drops the oldest', () => {
    const content =
      'OLDEST_MARKER first line\n' + line('mid', 400) + 'NEWEST_MARKER last line\n';
    const out = buildProgressMemory(content, { cap: 1500 });
    assert.ok(out.includes('NEWEST_MARKER'), 'newest content was dropped');
    assert.ok(!out.includes('OLDEST_MARKER'), 'oldest content was NOT dropped');
  });

  it('PRESERVES the ## Codebase Patterns section even when it is far from the tail', () => {
    const content =
      '# Progress Log\n\n## Codebase Patterns\n- routes live in src/routes\n- tests use test/helpers\n\n' +
      line('## Iteration filler with lots of text to push patterns out of the tail window', 400) +
      '## Iteration 999\nlatest work\n';
    const out = buildProgressMemory(content, { cap: 1500 });
    assert.ok(out.includes('routes live in src/routes'), 'Codebase Patterns was lost');
    assert.ok(out.includes('latest work'), 'recent tail was lost');
  });

  it('surfaces the latest ### Handoff when the log is long', () => {
    const content =
      line('filler', 400) +
      '### Handoff (iteration 40)\n- Did: wired the parser\n- Next: add the failing test\n';
    const out = buildProgressMemory(content, { cap: 1500 });
    assert.ok(out.includes('Next: add the failing test'), 'handoff Next line lost');
  });

  it('does not duplicate a block that already rides in the tail', () => {
    const content =
      '## Codebase Patterns\n- one pattern\n' + line('filler', 30);
    // content is just over a small cap; patterns sits near the top but the file
    // is small enough that it may fall inside the tail window -> must not double.
    const out = buildProgressMemory(content, { cap: 200 });
    const occurrences = out.split('one pattern').length - 1;
    assert.ok(occurrences <= 1, `Codebase Patterns duplicated ${occurrences} times`);
  });
});

describe('extractLatestHandoff', () => {
  it('returns null when there is no handoff', () => {
    assert.equal(extractLatestHandoff('## Iteration 1\nno handoff here'), null);
  });

  it('takes the LAST handoff and caps it, preserving the Next line', () => {
    const big = 'x'.repeat(3000);
    const content =
      '### Handoff (iteration 1)\n- Next step: old\n\n' +
      `### Handoff (iteration 2)\n${big}\n- Next step: the important next step\n`;
    const h = extractLatestHandoff(content);
    assert.ok(h);
    assert.equal(h.iteration, 2, 'iteration field not parsed from the heading');
    assert.ok(h.block.length <= 2100, 'handoff not capped');
    assert.ok(h.block.includes('the important next step'), 'Next line dropped by the cap');
    assert.ok(!h.block.includes('- Next step: old'), 'took the wrong (first) handoff');
  });

  it('ignores a handoff heading inside a code fence', () => {
    const content = '```\n### Handoff (iteration 9)\nfenced, not real\n```\n## Iteration 1\nreal work';
    assert.equal(extractLatestHandoff(content), null);
  });
});

describe('extractHeadingBlock', () => {
  it('slices from the heading to the next heading', () => {
    const content = '## A\nalpha\n## B\nbeta\n';
    assert.equal(extractHeadingBlock(content, /^##\s+A\b/).block, '## A\nalpha');
  });
});
