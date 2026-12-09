/**
 * Condition evaluation (`if` and `filter` share it). Pure: the scope is a plain
 * object, so every operator is tested against values that differ in SHAPE (raw
 * numbers, numeric strings, arrays, missing keys, US and ISO dates), not just in
 * value -- fixtures that share a shape count as one test.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CONDITION_OPS,
  conditionProblems,
  evaluateConditions,
  type Condition,
} from '../src/nodes/conditions.ts';
import type { TemplateScope } from '../src/nodes/template.ts';

const NY = 'America/New_York';

function scope(over: Partial<TemplateScope> = {}): TemplateScope {
  return {
    trigger: { n: 5, s: 'Hello World', list: ['a', 'b'], empty: [], blank: '', flag: true, off: false, date: '2026-06-15' },
    nodes: { m: { born: '1980-06-17', us: '06/16/2004', count: '7' } },
    // 2026-06-15 is a Monday, 20:30 in New York (00:30 UTC the next day): the
    // instant is already the 16th in UTC, which is the day-boundary trap.
    now: new Date('2026-06-16T00:30:00.000Z'),
    timeZone: NY,
    ...over,
  };
}

const one = (c: Condition, s = scope()): boolean => evaluateConditions('and', [c], s);

test('exists / notExists / isEmpty / isNotEmpty tolerate missing values, and only those', () => {
  assert.equal(one({ left: '{{ trigger.nope }}', op: 'exists' }), false);
  assert.equal(one({ left: '{{ trigger.nope }}', op: 'notExists' }), true);
  assert.equal(one({ left: '{{ trigger.n }}', op: 'exists' }), true);
  assert.equal(one({ left: '{{ trigger.nope }}', op: 'isEmpty' }), true);
  assert.equal(one({ left: '{{ trigger.empty }}', op: 'isEmpty' }), true);
  assert.equal(one({ left: '{{ trigger.blank }}', op: 'isEmpty' }), true);
  assert.equal(one({ left: '{{ trigger.list }}', op: 'isNotEmpty' }), true);
  assert.equal(one({ left: '{{ trigger.nope }}', op: 'isNotEmpty' }), false);
  // a missing reference under any other operator is a refusal, not `false`
  assert.throws(() => one({ left: '{{ trigger.nope }}', op: 'equals', right: 'x' }), /trigger\.nope/);
});

test('equals compares across string/number/boolean forms, notEquals negates', () => {
  assert.equal(one({ left: '{{ trigger.n }}', op: 'equals', right: '5' }), true);
  assert.equal(one({ left: '{{ trigger.n }}', op: 'equals', right: 5 }), true);
  assert.equal(one({ left: '{{ trigger.flag }}', op: 'equals', right: 'true' }), true);
  assert.equal(one({ left: '{{ trigger.s }}', op: 'equals', right: 'hello world' }), false, 'case sensitive');
  assert.equal(one({ left: '{{ trigger.list }}', op: 'equals', right: ['a', 'b'] }), true);
  assert.equal(one({ left: '{{ trigger.n }}', op: 'notEquals', right: 6 }), true);
});

test('text operators: contains, notContains, startsWith, endsWith, matches', () => {
  assert.equal(one({ left: '{{ trigger.s }}', op: 'contains', right: 'lo Wo' }), true);
  assert.equal(one({ left: '{{ trigger.list }}', op: 'contains', right: 'b' }), true, 'array membership');
  assert.equal(one({ left: '{{ trigger.list }}', op: 'notContains', right: 'z' }), true);
  assert.equal(one({ left: '{{ trigger.s }}', op: 'startsWith', right: 'Hello' }), true);
  assert.equal(one({ left: '{{ trigger.s }}', op: 'endsWith', right: 'World' }), true);
  assert.equal(one({ left: '{{ trigger.s }}', op: 'endsWith', right: 'Hello' }), false);
  assert.equal(one({ left: '{{ trigger.s }}', op: 'matches', right: '^H\\w+ W' }), true);
  assert.equal(one({ left: '{{ trigger.s }}', op: 'matches', right: '^\\d+$' }), false);
  assert.throws(() => one({ left: '{{ trigger.n }}', op: 'startsWith', right: '5' }), /startsWith.*string/);
  assert.throws(() => one({ left: '{{ trigger.s }}', op: 'matches', right: '(' }), /regular expression/);
});

test('number operators accept raw numbers and numeric strings, refuse the rest', () => {
  assert.equal(one({ left: '{{ trigger.n }}', op: 'gt', right: 4 }), true);
  assert.equal(one({ left: '{{ trigger.n }}', op: 'gte', right: 5 }), true);
  assert.equal(one({ left: '{{ trigger.n }}', op: 'lt', right: 5 }), false);
  assert.equal(one({ left: '{{ trigger.n }}', op: 'lte', right: '5' }), true);
  assert.equal(one({ left: '{{ m.count }}', op: 'gt', right: '6' }), true, 'both numeric strings');
  assert.throws(() => one({ left: '{{ trigger.s }}', op: 'gt', right: 1 }), /gt.*number.*Hello World/);
});

test('isTrue / isFalse need an actual boolean', () => {
  assert.equal(one({ left: '{{ trigger.flag }}', op: 'isTrue' }), true);
  assert.equal(one({ left: '{{ trigger.off }}', op: 'isFalse' }), true);
  assert.equal(one({ left: '{{ trigger.off }}', op: 'isTrue' }), false);
  assert.throws(() => one({ left: '{{ trigger.s }}', op: 'isTrue' }), /isTrue.*boolean/);
});

test('isToday / isTomorrow judge the calendar day in the scope time zone, not UTC', () => {
  // now = 2026-06-15 20:30 New York, but already 06-16 in UTC
  assert.equal(one({ left: '2026-06-15', op: 'isToday' }), true);
  assert.equal(one({ left: '2026-06-16', op: 'isToday' }), false);
  assert.equal(one({ left: '2026-06-16', op: 'isTomorrow' }), true);
  assert.equal(one({ left: '06/16/2026', op: 'isTomorrow' }), true, 'US format');
  assert.equal(one({ left: '2026-06-16T02:00:00Z', op: 'isToday' }), true, 'an instant is converted into the zone');
  assert.equal(one({ left: '2026-06-15T23:00:00', op: 'isToday' }), true, 'offset-less is wall time');
  const eom = scope({ now: new Date('2026-12-31T15:00:00Z') });
  assert.equal(one({ left: '2027-01-01', op: 'isTomorrow' }, eom), true);
});

test('withinNextDays counts today through today+N, never the past', () => {
  assert.equal(one({ left: '2026-06-15', op: 'withinNextDays', right: 0 }), true);
  assert.equal(one({ left: '2026-06-18', op: 'withinNextDays', right: 3 }), true);
  assert.equal(one({ left: '2026-06-19', op: 'withinNextDays', right: 3 }), false);
  assert.equal(one({ left: '2026-06-14', op: 'withinNextDays', right: 3 }), false);
  assert.equal(one({ left: '{{ trigger.date }}', op: 'withinNextDays', right: '2' }), true, 'numeric string N');
  assert.throws(() => one({ left: '2026-06-15', op: 'withinNextDays', right: 'soon' }), /withinNextDays.*whole number/);
});

test('anniversaryWithinDays ignores the year, wraps the year end, and moves Feb 29 to Feb 28', () => {
  assert.equal(one({ left: '{{ m.born }}', op: 'anniversaryWithinDays', right: 2 }), true, '06-17 is 2 days off');
  assert.equal(one({ left: '{{ m.born }}', op: 'anniversaryWithinDays', right: 1 }), false);
  assert.equal(one({ left: '{{ m.us }}', op: 'anniversaryWithinDays', right: 1 }), true, '06/16/2004, US format');
  assert.equal(one({ left: '2000-06-15', op: 'anniversaryWithinDays', right: 0 }), true, 'today itself');
  assert.equal(one({ left: '2000-06-14', op: 'anniversaryWithinDays', right: 30 }), false, 'just passed: next is a year away');
  const dec = scope({ now: new Date('2026-12-30T15:00:00Z') });
  assert.equal(one({ left: '1990-01-02', op: 'anniversaryWithinDays', right: 3 }, dec), true, 'wraps into next year');
  const feb = scope({ now: new Date('2027-02-27T15:00:00Z') }); // 2027 is not a leap year
  assert.equal(one({ left: '2000-02-29', op: 'anniversaryWithinDays', right: 1 }, feb), true, 'Feb 29 counts as Feb 28');
  const leap = scope({ now: new Date('2028-02-27T15:00:00Z') });
  assert.equal(one({ left: '2000-02-29', op: 'anniversaryWithinDays', right: 2 }, leap), true, 'Feb 29 is real in 2028, two days off');
  assert.equal(one({ left: '2000-02-29', op: 'anniversaryWithinDays', right: 1 }, leap), false);
});

test('nthWeekdayOfMonth: the 2nd and 4th Saturday', () => {
  // June 2026: Saturdays are 6, 13, 20, 27
  const at = (d: string) => one({ left: d, op: 'nthWeekdayOfMonth', right: [2, 4] });
  assert.equal(at('2026-06-13'), true);
  assert.equal(at('2026-06-27'), true);
  assert.equal(at('2026-06-06'), false);
  assert.equal(at('2026-06-20'), false);
  assert.equal(at('2026-07-11'), true, 'a month that starts on a Wednesday: the 2nd Saturday is the 11th');
  assert.equal(at('2026-08-08'), true, 'a month starting on Saturday (Aug 1): the 2nd Saturday is the 8th');
  assert.equal(at('2026-08-01'), false, 'the 1st Saturday');
  assert.equal(one({ left: '{{ trigger.date }}', op: 'nthWeekdayOfMonth', right: [3] }), true, '2026-06-15 is the 3rd Monday');
});

test('an unreadable date names the value', () => {
  assert.throws(() => one({ left: 'next tuesday', op: 'isToday' }), /"next tuesday".*date/);
  assert.throws(() => one({ left: '13/45/2026', op: 'isToday' }), /"13\/45\/2026"/);
  assert.throws(() => one({ left: 42, op: 'isToday' }), /42/);
});

test('combinators: and needs all, or needs one, and every condition is evaluated', () => {
  const t: Condition = { left: '{{ trigger.flag }}', op: 'isTrue' };
  const f: Condition = { left: '{{ trigger.off }}', op: 'isTrue' };
  assert.equal(evaluateConditions('and', [t, f], scope()), false);
  assert.equal(evaluateConditions('and', [t, t], scope()), true);
  assert.equal(evaluateConditions('or', [f, t], scope()), true);
  assert.equal(evaluateConditions('or', [f, f], scope()), false);
  // no short-circuit: a broken second condition still surfaces when the first would decide
  const broken: Condition = { left: '{{ trigger.nope }}', op: 'equals', right: 1 };
  assert.throws(() => evaluateConditions('or', [t, broken], scope()), /trigger\.nope/);
});

test('conditionProblems: shape, unknown op, right present or absent, literal operand types', () => {
  assert.deepEqual(conditionProblems([{ left: 'x', op: 'equals', right: 'x' }], 'cfg'), []);
  assert.match(conditionProblems('nope', 'cfg')[0]!, /cfg.*array/);
  assert.match(conditionProblems([], 'cfg')[0]!, /cfg.*at least one/);
  assert.match(conditionProblems([{ left: 'x', op: 'sortaEquals', right: 1 }], 'cfg').join('|'), /cfg\[0\].*unknown operator "sortaEquals".*equals/);
  assert.match(conditionProblems([{ left: 'x', op: 'exists', right: 1 }], 'cfg').join('|'), /cfg\[0\].*exists takes no right/);
  assert.match(conditionProblems([{ left: 'x', op: 'equals' }], 'cfg').join('|'), /cfg\[0\].*equals needs a right/);
  assert.match(conditionProblems([{ op: 'exists' }], 'cfg').join('|'), /cfg\[0\].*left/);
  assert.match(conditionProblems([{ left: 'x', op: 'exists', extra: 1 }], 'cfg').join('|'), /cfg\[0\].*extra/);
  assert.match(conditionProblems([{ left: 'x', op: 'withinNextDays', right: -1 }], 'cfg').join('|'), /whole number/);
  assert.match(conditionProblems([{ left: 'x', op: 'nthWeekdayOfMonth', right: [0, 9] }], 'cfg').join('|'), /1 to 5/);
  assert.match(conditionProblems([{ left: 'x', op: 'matches', right: '(' }], 'cfg').join('|'), /regular expression/);
  // a templated right is only knowable at run time, so it is not judged here
  assert.deepEqual(conditionProblems([{ left: 'x', op: 'withinNextDays', right: '{{ trigger.n }}' }], 'cfg'), []);
  assert.deepEqual(conditionProblems([{ left: 'x', op: 'matches', right: '{{ trigger.n }}' }], 'cfg'), []);
});

test('the operator table lists all 22 operators of the contract', () => {
  assert.deepEqual(Object.keys(CONDITION_OPS).sort(), [
    'anniversaryWithinDays', 'contains', 'endsWith', 'equals', 'exists', 'gt', 'gte', 'isEmpty', 'isFalse',
    'isNotEmpty', 'isToday', 'isTomorrow', 'isTrue', 'lt', 'lte', 'matches', 'notContains', 'notEquals',
    'notExists', 'nthWeekdayOfMonth', 'startsWith', 'withinNextDays',
  ]);
});

test('date operators read a BLANK value (empty, whitespace, null) as "no date" -> false, so an optional date column can be tested', () => {
  const s = scope({ trigger: { blank: '', spaces: '  \t', nothing: null, date: '2026-06-15' }, nodes: {} });
  const ops: Condition[] = [
    { left: '{{ trigger.blank }}', op: 'isToday' },
    { left: '{{ trigger.spaces }}', op: 'isTomorrow' },
    { left: '{{ trigger.nothing }}', op: 'withinNextDays', right: 30 },
    { left: '{{ trigger.blank }}', op: 'anniversaryWithinDays', right: 400 },
    { left: '{{ trigger.spaces }}', op: 'nthWeekdayOfMonth', right: [1, 2, 3, 4, 5] },
    { left: '', op: 'anniversaryWithinDays', right: 0 },
  ];
  for (const c of ops) assert.equal(one(c, s), false, `${c.op} on a blank`);
  // A blank next to a real date in an "or" no longer throws, and the real date still decides.
  const born = (v: string): Condition => ({ left: v, op: 'anniversaryWithinDays', right: 0 });
  assert.equal(evaluateConditions('or', [born(''), born('1990-06-15')], s), true);
  assert.equal(evaluateConditions('or', [born(''), born('1990-06-14')], s), false);
});

test('a NON-blank value that is not a date, and a MISSING reference, still throw by name', () => {
  const s = scope();
  assert.throws(() => one({ left: 'soon', op: 'anniversaryWithinDays', right: 0 }, s), /"soon".*date/);
  assert.throws(() => one({ left: '{{ trigger.nope }}', op: 'isToday' }, s), /nope/);
  assert.throws(() => one({ left: 7, op: 'anniversaryWithinDays', right: 0 }, s), /7/);
});

test('conditions are still ALL evaluated (no short-circuit): a broken reference cannot hide behind a decided "or"', () => {
  assert.throws(() => evaluateConditions('or', [
    { left: '{{ trigger.n }}', op: 'exists' },
    { left: '{{ trigger.nope }}', op: 'isToday' },
  ], scope()), /nope/);
});

test('conditionProblems: an EMPTY left side is refused by name, and so is an empty value operand', () => {
  const blank = conditionProblems([{ left: '', op: 'exists' }], 'cfg').join('|');
  assert.match(blank, /cfg\[0\].*left.*empty/);
  assert.match(conditionProblems([{ left: '   ', op: 'equals', right: 'x' }], 'cfg').join('|'), /cfg\[0\].*left.*empty/);
  assert.match(conditionProblems([{ left: '{{ a }}', op: 'equals', right: '' }], 'cfg').join('|'), /cfg\[0\].*right.*empty/);
  assert.match(conditionProblems([{ left: '{{ a }}', op: 'contains', right: '  ' }], 'cfg').join('|'), /cfg\[0\].*right.*empty/);
  assert.match(conditionProblems([{ left: '{{ a }}', op: 'matches', right: '' }], 'cfg').join('|'), /cfg\[0\].*right.*empty/);
  // a real condition, a numeric zero and a boolean left are not "empty"
  assert.deepEqual(conditionProblems([{ left: '{{ a }}', op: 'exists' }], 'cfg'), []);
  assert.deepEqual(conditionProblems([{ left: 0, op: 'equals', right: 0 }], 'cfg'), []);
  assert.deepEqual(conditionProblems([{ left: false, op: 'isFalse' }], 'cfg'), []);
});
