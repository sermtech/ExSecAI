/**
 * The Ralph skill and examples must not TEACH the directive-checkbox trap.
 * Spec: docs/plans/2026-09-24-ralph-directive-checkbox-trap.md (Design 5).
 *
 * recipes.md once carried 23 lines that, copied into a PRD, either deadlock a
 * story (`- [ ] Review: llm-judge -- ...`) or silently disable the judge
 * (`Review: llm-judge "question"`). The engine now rejects both at start-up;
 * this keeps the docs from teaching them again. Lines that ARE the warning
 * (they say never / NEVER) are exempt.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

const ROOT = path.join(import.meta.dirname, '..');
const DIRS = [
  path.join(ROOT, '.pi', 'skills', 'exsecai-ralph'),
  path.join(ROOT, 'scripts', 'ralph', 'examples'),
];

const CHECKBOX_DIRECTIVE = /-\s+\[[ xX]\]\s+(Review|Model|Harness|Critic):/;
const TRAILING_REVIEW = /Review:\s*llm-judge`?\s+(--|"|\u201C|-\s)/;

function markdownFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return markdownFiles(p);
    return e.name.endsWith('.md') ? [p] : [];
  });
}

export function offendingLines(text) {
  return text.replace(/\r\n|\r/g, '\n').split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => !/\bnever\b/i.test(line))
    .filter(({ line }) => CHECKBOX_DIRECTIVE.test(line) || TRAILING_REVIEW.test(line));
}

describe('skill docs do not teach the directive-checkbox trap', () => {
  it('the detector catches both shapes and exempts the warnings', () => {
    const planted = [
      '- Example: `- [ ] Review: llm-judge -- exclusion reasons stated`',
      '`Review: llm-judge` "does the core move REQUIRE the skill?" (hard gate)',
      '2. **NEVER write `Review: llm-judge` as a checkbox** like `- [ ] Review: llm-judge`',
      'Review: llm-judge',
      '- [ ] the hook creates a curiosity gap',
    ].join('\n');
    assert.deepEqual(offendingLines(planted).map((o) => o.n), [1, 2]);
  });

  it('no skill or example file carries either shape', () => {
    const hits = DIRS.flatMap(markdownFiles).flatMap((file) =>
      offendingLines(fs.readFileSync(file, 'utf8')).map(({ n, line }) =>
        `${path.relative(ROOT, file)}:${n}: ${line.trim().slice(0, 100)}`));
    assert.deepEqual(hits, [], `docs teach the trap:\n${hits.join('\n')}`);
  });
});
