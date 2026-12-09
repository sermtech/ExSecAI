import { test } from 'node:test';
import assert from 'node:assert';
import {
  parseTaskField,
  updateFieldInContent,
  removeFieldFromContent,
} from '../scripts/core/parse-task.js';

/**
 * AN EMPTY FIELD MUST NOT EAT THE NEXT LINE.
 *
 * `parseTaskField` matched `^Key:\s*(.+)$` with the `m` flag. `\s` includes
 * the newline, so when a field was written with no value the pattern skipped
 * over the line break and captured the FOLLOWING line's text instead.
 *
 * Found in live data: SELF/memory-reflection.md contains
 *
 *     Last Run:
 *     Priority: Low
 *
 * and `GET /api/schedule` duly reported `lastRun: "Priority: Low"` for it. An
 * empty value is common in task files -- it is how a recurring task that has
 * never run is written -- so this reaches any field, not just Last Run. A
 * blank `Status:` would take the next line the same way, and lastRun feeds the
 * next-run arithmetic, so the damage is not limited to a funny-looking string.
 *
 * The fix is to keep the match on ONE line: `[ \t]*` instead of `\s*`.
 */

test('an empty field is null, not the line beneath it', () => {
  const content = [
    '# Task: Memory Reflection',
    'Status: Pending',
    'Last Run:',
    'Priority: Low',
    'Agent: SELF',
  ].join('\n');

  assert.strictEqual(parseTaskField(content, 'Last Run'), null);
  // and the neighbours are still read correctly
  assert.strictEqual(parseTaskField(content, 'Priority'), 'Low');
  assert.strictEqual(parseTaskField(content, 'Status'), 'Pending');
});

test('a field with only spaces or tabs is also null', () => {
  const content = 'Status: Pending\nLast Run:   \t \nPriority: High';
  assert.strictEqual(parseTaskField(content, 'Last Run'), null);
  assert.strictEqual(parseTaskField(content, 'Priority'), 'High');
});

test('an empty field at end of file does not throw or wander', () => {
  assert.strictEqual(parseTaskField('Status: Pending\nLast Run:', 'Last Run'), null);
});

test('ordinary values are unchanged', () => {
  const content = 'Status: Pending\nLast Run: 2026-03-11T01:35:26.634Z\nPriority: Low';
  assert.strictEqual(parseTaskField(content, 'Last Run'), '2026-03-11T01:35:26.634Z');
  assert.strictEqual(parseTaskField(content, 'Status'), 'Pending');
});

/**
 * THE WRITERS HAD THE SAME BUG, AND THEIRS DESTROYED DATA.
 *
 * `parseTaskField` only misread a value. `updateFieldInContent` REWRITES the
 * file: with `\s*` crossing the newline, stamping an empty field consumed the
 * line beneath it and the replacement dropped that line entirely.
 *
 * This was live. SELF/memory-reflection.md contains exactly
 *
 *     Last Run:
 *     Priority: Low
 *
 * and four production paths stamp Last Run through this function on every
 * recurring fire -- scheduler.js:156 and :263, task-eligibility.js:103
 * (rearmRecurringContent) and task-fire.js:36. The next fire would have taken
 * `Priority: Low` with it, silently.
 */

test('stamping an EMPTY field does not eat the line below it', () => {
  const before = [
    '# Task: Memory Reflection',
    'Status: Pending',
    'Last Run:',
    'Priority: Low',
    'Agent: SELF',
  ].join('\n');

  const after = updateFieldInContent(before, 'Last Run', '2026-08-20T12:00:00Z');

  assert.match(after, /^Last Run: 2026-08-20T12:00:00Z$/m);
  assert.match(after, /^Priority: Low$/m, 'the next line must survive');
  assert.match(after, /^Agent: SELF$/m);
  assert.strictEqual(after.split('\n').length, before.split('\n').length);
});

test('stamping a populated field still replaces just that value', () => {
  const before = 'Status: Pending\nLast Run: 2026-01-01T00:00:00Z\nPriority: Low';
  const after = updateFieldInContent(before, 'Last Run', '2026-08-20T12:00:00Z');
  assert.strictEqual(after, 'Status: Pending\nLast Run: 2026-08-20T12:00:00Z\nPriority: Low');
});

test('removing an EMPTY field does not take the next line with it', () => {
  const before = 'Status: Pending\nSchedule:\nPriority: Low\n';
  const after = removeFieldFromContent(before, 'Schedule');
  assert.match(after, /^Priority: Low$/m, 'the next line must survive');
  assert.doesNotMatch(after, /^Schedule:/m);
});

test('removing a populated field removes exactly that line', () => {
  const before = 'Status: Pending\nSchedule: daily 07:00\nPriority: Low\n';
  const after = removeFieldFromContent(before, 'Schedule');
  assert.strictEqual(after, 'Status: Pending\nPriority: Low\n');
});

test('values keep their internal spacing and colons', () => {
  // Schedules and models both carry colons and slashes; the capture must not
  // stop at the first one.
  const content = 'Schedule: weekly Sun 04:00\nModel: openrouter/anthropic/claude-3.5-haiku';
  assert.strictEqual(parseTaskField(content, 'Schedule'), 'weekly Sun 04:00');
  assert.strictEqual(parseTaskField(content, 'Model'), 'openrouter/anthropic/claude-3.5-haiku');
});
