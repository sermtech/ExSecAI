import { test } from 'node:test';
import assert from 'node:assert';

/**
 * RRULE BYHOUR / BYMINUTE MEAN LOCAL WALL-CLOCK TIME.
 *
 * The `rrule` library treats every Date as UTC, so handing it real instants
 * made `BYHOUR=9` fire at 09:00Z (05:00 EDT) while the plain grammar
 * (`daily 9:00 AM`) fired at 09:00 local. These tests pin the process time zone
 * (set BEFORE any Date use; node re-reads TZ on assignment) and assert the real
 * instants the adapter returns.
 */
process.env.TZ = 'America/New_York';

const { computeNextRunRRule, getOccurrencesInRange } = await import('../scripts/core/rrule-adapter.js');

const iso = (s) => new Date(s);
const next = (rule, afterIso) => computeNextRunRRule(rule, iso(afterIso));
const range = (rule, a, b) => getOccurrencesInRange(rule, iso(a), iso(b)).map(d => d.toISOString());

const WEEKDAYS9 = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0';

test('the harness really runs in America/New_York', () => {
  assert.strictEqual(new Date('2026-07-01T12:00:00Z').getHours(), 8);
  assert.strictEqual(new Date('2026-01-05T12:00:00Z').getHours(), 7);
});

test('weekly BYHOUR=9 fires at 09:00 local on an EDT date (13:00Z)', () => {
  assert.strictEqual(next(WEEKDAYS9, '2026-07-01T12:00:00Z'), '2026-07-01T13:00:00.000Z');
});

test('weekly BYHOUR=9 fires at 09:00 local on an EST date (14:00Z)', () => {
  assert.strictEqual(next(WEEKDAYS9, '2026-01-05T12:00:00Z'), '2026-01-05T14:00:00.000Z');
});

test('an after already past today\'s time goes to the next allowed day', () => {
  // Wed 10:00 EDT -> Thu 09:00 EDT
  assert.strictEqual(next(WEEKDAYS9, '2026-07-01T14:00:00Z'), '2026-07-02T13:00:00.000Z');
  // Fri 10:00 EDT -> Mon 09:00 EDT (weekend skipped)
  assert.strictEqual(next(WEEKDAYS9, '2026-07-03T14:00:00Z'), '2026-07-06T13:00:00.000Z');
});

test('an after exactly on the occurrence is exclusive', () => {
  assert.strictEqual(next(WEEKDAYS9, '2026-07-01T13:00:00.000Z'), '2026-07-02T13:00:00.000Z');
});

test('late evening local that is already tomorrow in UTC still gets the right local day', () => {
  // Wed 2026-07-01 21:00 EDT = Thu 01:00Z. Next weekday 09:00 local is Thu 09:00 EDT.
  assert.strictEqual(next(WEEKDAYS9, '2026-07-02T01:00:00Z'), '2026-07-02T13:00:00.000Z');
});

test('monthly BYDAY=1TU BYHOUR=9 is the first Tuesday at 09:00 local', () => {
  const r = 'RRULE:FREQ=MONTHLY;BYDAY=1TU;BYHOUR=9;BYMINUTE=0';
  assert.strictEqual(next(r, '2026-07-01T00:00:00Z'), '2026-07-07T13:00:00.000Z');
  assert.strictEqual(next(r, '2026-07-07T15:00:00Z'), '2026-08-04T13:00:00.000Z');
  // Nov 3 is after fall-back: EST, 14:00Z
  assert.strictEqual(next(r, '2026-10-06T14:00:00Z'), '2026-11-03T14:00:00.000Z');
});

test('BYDAY=2SA,4SA in a month that starts on Saturday (Aug 2026) skips the 1st', () => {
  const r = 'RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=9;BYMINUTE=0';
  assert.strictEqual(new Date('2026-08-01T12:00:00Z').getDay(), 6);
  assert.deepStrictEqual(range(r, '2026-08-01T00:00:00Z', '2026-08-31T23:59:59Z'), [
    '2026-08-08T13:00:00.000Z',
    '2026-08-22T13:00:00.000Z',
  ]);
  assert.strictEqual(next(r, '2026-08-01T00:00:00Z'), '2026-08-08T13:00:00.000Z');
});

test('range bounds are real instants: a 09:00 local slot is excluded by a range that ends before it', () => {
  assert.deepStrictEqual(range(WEEKDAYS9, '2026-07-01T00:00:00Z', '2026-07-01T12:59:59Z'), []);
  assert.deepStrictEqual(range(WEEKDAYS9, '2026-07-01T00:00:00Z', '2026-07-01T13:00:00Z'), ['2026-07-01T13:00:00.000Z']);
});

test('DST spring-forward: 02:30 does not exist on 2026-03-08 and fires at 03:30 EDT (the plain grammar does the same)', () => {
  const r = 'RRULE:FREQ=DAILY;BYHOUR=2;BYMINUTE=30';
  // Sat Mar 7 08:00 EST -> Sun Mar 8 "02:30" -> 03:30 EDT = 07:30Z
  assert.strictEqual(next(r, '2026-03-07T13:00:00Z'), '2026-03-08T07:30:00.000Z');
  // the local day after is a normal 02:30 EDT = 06:30Z
  assert.strictEqual(next(r, '2026-03-08T07:30:00Z'), '2026-03-09T06:30:00.000Z');
  // 03:10 EDT on the gap day: the shifted slot (03:30) is still ahead, not skipped
  assert.strictEqual(next(r, '2026-03-08T07:10:00Z'), '2026-03-08T07:30:00.000Z');
  // and it is what setHours gives for the plain grammar
  const plain = new Date(2026, 2, 8, 2, 30, 0, 0);
  assert.strictEqual(plain.toISOString(), '2026-03-08T07:30:00.000Z');
});

test('DST fall-back: 01:30 occurs twice on 2026-11-01 and fires once, at the first', () => {
  const r = 'RRULE:FREQ=DAILY;BYHOUR=1;BYMINUTE=30';
  assert.strictEqual(next(r, '2026-10-31T12:00:00Z'), '2026-11-01T05:30:00.000Z'); // 01:30 EDT
  // just after the first firing the next slot is tomorrow (01:30 EST = 06:30Z), not the repeat
  assert.strictEqual(next(r, '2026-11-01T05:30:00Z'), '2026-11-02T06:30:00.000Z');
  // 01:10 EST (second pass through the hour): today's instant is already in the past
  assert.strictEqual(next(r, '2026-11-01T06:10:00Z'), '2026-11-02T06:30:00.000Z');
  assert.deepStrictEqual(range(r, '2026-10-31T12:00:00Z', '2026-11-02T12:00:00Z'), [
    '2026-11-01T05:30:00.000Z',
    '2026-11-02T06:30:00.000Z',
  ]);
});

test('HOURLY and MINUTELY intervals are elapsed time, unaffected by DST', () => {
  const every2h = 'RRULE:FREQ=HOURLY;INTERVAL=2';
  let t = iso('2026-03-08T04:00:00Z'); // 23:00 EST Sat, crosses spring-forward
  const gaps = [];
  for (let i = 0; i < 4; i++) {
    const n = new Date(computeNextRunRRule(every2h, t));
    gaps.push((n - t) / 3600000);
    t = n;
  }
  assert.deepStrictEqual(gaps, [2, 2, 2, 2]);

  t = iso('2026-11-01T04:00:00Z'); // crosses fall-back
  const gaps2 = [];
  for (let i = 0; i < 4; i++) {
    const n = new Date(computeNextRunRRule(every2h, t));
    gaps2.push((n - t) / 3600000);
    t = n;
  }
  assert.deepStrictEqual(gaps2, [2, 2, 2, 2]);

  const after = iso('2026-07-01T12:00:00Z');
  assert.strictEqual(computeNextRunRRule('RRULE:FREQ=MINUTELY;INTERVAL=15', after), '2026-07-01T12:15:00.000Z');
});

test('BYHOUR is local in a half-hour zone too (Asia/Kolkata 09:00 = 03:30Z)', () => {
  process.env.TZ = 'Asia/Kolkata';
  try {
    assert.strictEqual(next('RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0', '2026-07-01T00:00:00Z'), '2026-07-01T03:30:00.000Z');
  } finally {
    process.env.TZ = 'America/New_York';
  }
});

test('BYHOUR without BYMINUTE fires on the hour, not at the minute the rule happened to be parsed', () => {
  assert.strictEqual(next('RRULE:FREQ=DAILY;BYHOUR=9', '2026-07-01T00:00:00Z'), '2026-07-01T13:00:00.000Z');
});

test('DTSTART in a Schedule RRULE is refused (its zone would be ambiguous)', () => {
  assert.throws(() => next('RRULE:FREQ=DAILY;BYHOUR=9\nDTSTART:20260101T000000Z', '2026-07-01T00:00:00Z'), /DTSTART/);
});
