/**
 * The Wave 3 template additions: the `email`, `addMinutes`, `addHours`,
 * `addDays`, `slice`, `pluck` and `truncate` filters, and the `account` root.
 *
 * Dates are exercised on the two DST days of 2026 in New York (spring forward
 * 2026-03-08, fall back 2026-11-01) because elapsed-time and calendar-day
 * arithmetic only differ there.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RESERVED_ROOTS, TemplateError, referencesIn, resolveTemplate, type TemplateScope } from '../src/nodes/template.ts';

const NY = 'America/New_York';

const scope = (over: Partial<TemplateScope> = {}): TemplateScope => ({
  trigger: {},
  nodes: {
    from: '"Doe, John" <John.Doe@Example.COM>',
    rows: [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }],
    prose: 'abcdefghij',
    start: '2026-09-18T14:00:00',
  },
  now: new Date('2026-06-15T16:45:30Z'),
  timeZone: NY,
  ...over,
});

const r = (text: string, s: TemplateScope = scope()): unknown => resolveTemplate(text, s);

function refused(text: string, s: TemplateScope = scope()): string {
  try {
    resolveTemplate(text, s);
  } catch (e) {
    assert.ok(e instanceof TemplateError, `expected TemplateError, got ${String(e)}`);
    return e.message;
  }
  assert.fail(`expected ${text} to be refused`);
}

// ---- email -----------------------------------------------------------------

test('email: takes the address out of a From header, lower-cased, whatever the display name holds', () => {
  assert.equal(r('{{ from | email }}'), 'john.doe@example.com');
  assert.equal(r('{{ trigger.x | email }}', scope({ trigger: { x: 'Linda <ll@example.net>' } })), 'll@example.net');
});

test('email: an already bare address passes through (trimmed)', () => {
  assert.equal(r('{{ trigger.x | email }}', scope({ trigger: { x: '  paul@example.org ' } })), 'paul@example.org');
});

test('email: no address is a refusal that quotes the input', () => {
  for (const bad of ['Linda Jones', '', 'a@b, c@d', '<>', 'x <not-an-address>']) {
    assert.match(refused('{{ trigger.x | email }}', scope({ trigger: { x: bad } })), /email/, `input ${JSON.stringify(bad)}`);
  }
  assert.match(refused('{{ trigger.x | email }}', scope({ trigger: { x: 5 } })), /needs a string/);
});

// ---- date arithmetic -------------------------------------------------------

test('addMinutes: wall time in the zone plus minutes, ISO with the offset', () => {
  assert.equal(r('{{ start | addMinutes "60" }}'), '2026-09-18T15:00:00-04:00');
  assert.equal(r('{{ start | addMinutes "-30" }}'), '2026-09-18T13:30:00-04:00');
});

test('addHours and addMinutes are ELAPSED time: across spring-forward 00:30 + 3h is 04:30, not 03:30', () => {
  const s = scope({ nodes: { t: '2026-03-08T00:30:00' } });
  assert.equal(r('{{ t | addHours "3" }}', s), '2026-03-08T04:30:00-04:00');
  assert.equal(r('{{ t | addMinutes "180" }}', s), '2026-03-08T04:30:00-04:00');
});

test('addMinutes across fall-back: 00:30 EDT + 120 min is 01:30 EST', () => {
  assert.equal(r('{{ t | addMinutes "120" }}', scope({ nodes: { t: '2026-11-01T00:30:00' } })), '2026-11-01T01:30:00-05:00');
});

test('addDays on a datetime keeps the wall clock across a DST change (noon stays noon)', () => {
  const s = scope({ nodes: { t: '2026-03-07T12:00:00' } });
  assert.equal(r('{{ t | addDays "1" }}', s), '2026-03-08T12:00:00-04:00');
  assert.equal(r('{{ t | addDays "-1" }}', scope({ nodes: { t: '2026-03-09T12:00:00-04:00' } })), '2026-03-08T12:00:00-04:00');
});

test('addDays on a nonexistent wall time lands after the gap instead of failing', () => {
  assert.equal(r('{{ t | addDays "1" }}', scope({ nodes: { t: '2026-03-07T02:30:00' } })), '2026-03-08T03:30:00-04:00');
});

test('addDays on a date-only string is calendar arithmetic and stays a date', () => {
  assert.equal(r('{{ d | addDays "1" }}', scope({ nodes: { d: '2026-03-07' } })), '2026-03-08');
  assert.equal(r('{{ d | addDays "30" }}', scope({ nodes: { d: '2026-12-15' } })), '2027-01-14');
  assert.equal(r('{{ d | addDays "-1" }}', scope({ nodes: { d: '2028-03-01' } })), '2028-02-29');
});

test('an input that carries an offset is an instant: it is converted into the zone before the wall clock is used', () => {
  // 17:00Z is 13:00 in New York (EDT); a day later it is still 13:00 there.
  assert.equal(r('{{ t | addDays "1" }}', scope({ nodes: { t: '2026-09-18T17:00:00Z' } })), '2026-09-19T13:00:00-04:00');
});

test('date arithmetic refuses: a non-whole amount, hours on a date-only value, and unreadable input', () => {
  assert.match(refused('{{ start | addMinutes "1.5" }}'), /whole number/);
  assert.match(refused('{{ start | addHours "x" }}'), /whole number/);
  assert.match(refused('{{ d | addHours "2" }}', scope({ nodes: { d: '2026-03-07' } })), /no time of day/);
  assert.match(refused('{{ d | addMinutes "2" }}', scope({ nodes: { d: '2026-03-07' } })), /no time of day/);
  assert.match(refused('{{ t | addDays "1" }}', scope({ nodes: { t: 'next tuesday' } })), /cannot read/);
  assert.match(refused('{{ t | addDays "1" }}', scope({ nodes: { t: 4 } })), /needs an ISO/);
});

test('add* output feeds `date` unchanged: the pair yields a wall-clock string with seconds', () => {
  assert.equal(r('{{ start | addMinutes "90" | date "yyyy-MM-ddTHH:mm:ss" }}'), '2026-09-18T15:30:00');
});

// ---- slice / pluck / truncate ---------------------------------------------

test('slice: arrays and strings, with negative indexes', () => {
  assert.deepEqual(r('{{ rows | slice "1,3" }}'), [{ id: 'b', n: 2 }, { id: 'c', n: 3 }]);
  assert.deepEqual(r('{{ rows | slice "-1,3" }}'), [{ id: 'c', n: 3 }]);
  assert.equal(r('{{ prose | slice "2,5" }}'), 'cde');
  assert.equal(r('{{ prose | slice "0,-7" }}'), 'abc');
});

test('slice: a malformed range or a number is refused', () => {
  assert.match(refused('{{ rows | slice "1" }}'), /"a,b"/);
  assert.match(refused('{{ rows | slice "x,2" }}'), /"a,b"/);
  assert.match(refused('{{ rows | slice "1,2,3" }}'), /"a,b"/);
  assert.match(refused('{{ trigger.n | slice "0,1" }}', scope({ trigger: { n: 5 } })), /array or a string/);
});

test('pluck: one field from every object', () => {
  assert.deepEqual(r('{{ rows | pluck "id" }}'), ['a', 'b', 'c']);
  assert.equal(r('{{ rows | pluck "id" | join ", " }}'), 'a, b, c');
  assert.deepEqual(r('{{ rows | slice "0,0" | pluck "id" }}'), []);
});

test('pluck: a missing field in ANY element, or an element that is not an object, throws naming the field', () => {
  const s = scope({ nodes: { rows: [{ id: 'a' }, { name: 'b' }] } });
  assert.match(refused('{{ rows | pluck "id" }}', s), /field "id"/);
  assert.match(refused('{{ rows | pluck "id" }}', scope({ nodes: { rows: ['x'] } })), /field "id"/);
  assert.match(refused('{{ prose | pluck "id" }}'), /an array/);
});

test('truncate: cuts to N characters and appends ... only when it cut', () => {
  assert.equal(r('{{ prose | truncate "4" }}'), 'abcd...');
  assert.equal(r('{{ prose | truncate "10" }}'), 'abcdefghij');
  assert.equal(r('{{ prose | truncate "50" }}'), 'abcdefghij');
  assert.equal(r('{{ prose | truncate "0" }}'), '...');
});

test('truncate: never splits a surrogate pair, and refuses a non-string or a bad length', () => {
  assert.equal(r('{{ trigger.x | truncate "1" }}', scope({ trigger: { x: '\u{1F600}ab' } })), '...');
  assert.match(refused('{{ trigger.x | truncate "2" }}', scope({ trigger: { x: [1] } })), /a string/);
  assert.match(refused('{{ prose | truncate "-1" }}'), /whole number/);
  assert.match(refused('{{ prose | truncate "many" }}'), /whole number/);
});

test('every new filter takes exactly one quoted argument (email takes none)', () => {
  assert.match(refused('{{ prose | truncate }}'), /takes 1 quoted argument/);
  assert.match(refused('{{ from | email "x" }}'), /takes 0 quoted argument/);
  assert.match(refused('{{ start | addDays }}'), /takes 1 quoted argument/);
});

// ---- account ---------------------------------------------------------------

test('account: reads the task account, alone or inside text', () => {
  const s = scope({ account: 'me@example.org' });
  assert.equal(r('{{ account }}', s), 'me@example.org');
  assert.equal(r('mail in {{ account }}.', s), 'mail in me@example.org.');
});

test('account: a task with no Automation Account fails the reference by name, and so does a missing scope entry', () => {
  assert.match(refused('{{ account }}', scope({ account: null })), /account/);
  assert.match(refused('{{ account }}', scope()), /account/);
});

test('account takes no path, is listed as a reserved root and is seen by the load-time scan', () => {
  assert.ok(RESERVED_ROOTS.includes('account'));
  assert.match(refused('{{ account.name }}', scope({ account: 'x' })), /takes no path/);
  assert.deepEqual(referencesIn('{{ account }}').map((x) => x.root), ['account']);
});
