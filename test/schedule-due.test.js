/**
 * ONE rule for "is this schedule due" (2026-11-03): a schedule is due when the first
 * slot AFTER its Last Run has arrived -- `nextSlotAfter(schedule, lastRun) <= now` --
 * computed by the engine the scheduler fires with (croner for a cron-convertible
 * schedule, the RRULE timer for the rest). It replaced three guesses that disagreed:
 * the scheduler's UTC "already ran today" + RRULE "interval" (a weekday RRULE read as
 * 168 h, so a weekday prompt ran at most once a week), the startup catch-up's and the
 * batch sweep's `scheduleToInterval` elapsed checks.
 *
 * Times are built from LOCAL wall-clock parts, because schedules are local time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSlotAfter, isScheduleDue } from '../scripts/core/schedule-parser.js';

/** A local wall-clock instant: 2026-11-<day> <hh>:<mm>. Nov 2 2026 is a Monday. */
const at = (day, hh, mm = 0, month = 10) => new Date(2026, month, day, hh, mm, 0, 0);
const WEEKDAYS_7 = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=0';

test('a WEEKDAY schedule is due every weekday, not once a week (the reported bug)', () => {
  const sundayRun = at(1, 9, 42);
  assert.equal(isScheduleDue(WEEKDAYS_7, sundayRun.toISOString(), at(2, 7, 0)), true, 'Monday 07:00');
  const mondayRun = at(2, 7, 0, 10);
  assert.equal(isScheduleDue(WEEKDAYS_7, new Date(mondayRun.getTime() + 500).toISOString(), at(3, 7, 0)), true, 'Tuesday 07:00');
  assert.equal(isScheduleDue(WEEKDAYS_7, at(6, 7, 0).toISOString(), at(7, 7, 0)), false, 'not Saturday');
  assert.equal(isScheduleDue(WEEKDAYS_7, at(6, 7, 0).toISOString(), at(9, 7, 0)), true, 'Monday after the weekend');
});

test('a slot fires ONCE: a second tick for the same slot is refused', () => {
  const firedAt = new Date(at(3, 7, 0).getTime() + 300); // Last Run stamped just after the slot
  assert.equal(isScheduleDue('daily 07:00', firedAt.toISOString(), at(3, 7, 0)), false);
  assert.equal(isScheduleDue('daily 07:00', firedAt.toISOString(), at(3, 12, 0)), false, 'still the same day');
  assert.equal(isScheduleDue('daily 07:00', firedAt.toISOString(), at(4, 7, 0)), true, 'next day');
});

test('an EVENING daily is decided in local time, not by the UTC date', () => {
  // 21:00 New York is 02:00 UTC the next day: the old UTC-date check compared the wrong days.
  const ran = new Date(at(3, 21, 0).getTime() + 200);
  assert.equal(isScheduleDue('daily 9:00 PM', ran.toISOString(), at(3, 23, 30)), false, 'same evening');
  assert.equal(isScheduleDue('daily 9:00 PM', ran.toISOString(), at(4, 21, 0)), true, 'next evening');
});

test('a missed slot is due (catch-up): the first slot after Last Run is in the past', () => {
  assert.equal(isScheduleDue('Weekly Thursday at 9AM', at(29, 9, 2, 9).toISOString(), at(5, 15, 0)), true, 'Thursday Nov 5 09:00 passed while down');
  assert.equal(isScheduleDue('Weekly Thursday at 9AM', at(29, 9, 2, 9).toISOString(), at(5, 8, 0)), false, 'before Thursday 09:00');
});

test('interval schedules keep their slots: every 15 minutes, every 5 hours', () => {
  assert.equal(isScheduleDue('every 15 minutes', at(3, 10, 1).toISOString(), at(3, 10, 14)), false);
  assert.equal(isScheduleDue('every 15 minutes', at(3, 10, 1).toISOString(), at(3, 10, 15)), true);
  assert.equal(isScheduleDue('every 5 hours', at(3, 10, 0, 10).toISOString(), at(3, 14, 59)), false);
  assert.equal(isScheduleDue('every 5 hours', at(3, 10, 0, 10).toISOString(), at(3, 15, 0)), true);
});

test('never run = due; an unrecognized schedule THROWS naming it (never silently "not due")', () => {
  assert.equal(isScheduleDue(WEEKDAYS_7, null, at(3, 7, 0)), true);
  assert.throws(() => isScheduleDue('Weekly 8AM Thursday', at(1, 9).toISOString(), at(5, 9)), /Unrecognized schedule format: "Weekly 8AM Thursday"/);
});

test('nextSlotAfter crosses the DST change in local wall-clock time', () => {
  // US DST ends Sunday Nov 1 2026 at 02:00: a 07:00 daily stays at 07:00 local on both sides.
  const before = at(31, 7, 30, 9); // Oct 31 07:30
  const slot = nextSlotAfter('daily 07:00', before);
  assert.equal(slot.getDate(), 1);
  assert.equal(slot.getHours(), 7);
  assert.equal(slot.getMinutes(), 0);
});

test('assertSchedule: every documented format is accepted; a bad one is a 400 naming it and the formats', async () => {
  const { assertSchedule, SCHEDULE_FORMAT_EXAMPLES } = await import('../scripts/core/schedule-parser.js');
  for (const s of SCHEDULE_FORMAT_EXAMPLES) assert.equal(assertSchedule(` ${s} `), s);
  for (const bad of ['Weekly 8AM Thursday', '', '   ', null, 'sometimes']) {
    assert.throws(() => assertSchedule(bad), (e) => e.status === 400 && /Unrecognized schedule format/.test(e.message) && /daily 07:00/.test(e.message));
  }
});
