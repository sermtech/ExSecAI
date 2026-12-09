import { test } from 'node:test';
import assert from 'node:assert';
import { Cron } from 'croner';
import {
  parseScheduleString,
  scheduleToCron,
  scheduleToInterval,
  computeNextRun,
  isFrequentSchedule,
} from '../scripts/core/schedule-parser.js';

/**
 * THE STRINGS PEOPLE ACTUALLY WROTE.
 *
 * A task whose `Schedule:` the parser cannot read is not rejected anywhere the
 * author can see -- it is registered `broken` in the scheduler's job map and
 * otherwise sits in the list looking scheduled. Measured across both task roots
 * on 2026-08-20: 8 tasks in the live DATA_ROOT (6 in the repo) had a schedule
 * string outside the grammar, some last run in March. Every one of them is a
 * plain English period that a person would expect to work.
 *
 * The corpus below is those eight, verbatim from disk, and it is the acceptance
 * criterion: the grammar exists to read what people write, so the test is
 * their strings, not invented ones.
 *
 * Two rules this file also pins, because a permissive parser is a worse failure
 * than a strict one:
 *   - every string must produce a cron expression croner can actually build
 *     (a naive "quarterly = every 91 days" yields `0 0 * /91 * *`, which is not a
 *     legal day-of-month field and would fail at registration instead of at
 *     parse time);
 *   - nonsense must still return null.
 */

/** Verbatim from D:\ExSecAI-Data\TASKS on 2026-08-20. */
const CORPUS = [
  { schedule: 'daily', task: 'GENERAL/daily-reading-reminder.md' },
  { schedule: 'every 2 days', task: 'GENERAL/account-login-check.md' },
  { schedule: 'quarterly', task: 'GENERAL/quarterly-research-review.md' },
  { schedule: 'daily', task: 'Personal/hook-mastery-practice-exercises---all-formulas.md' },
  { schedule: 'weekly', task: 'Personal/weekly-content-reminders.md' },
  { schedule: 'Weekly Monday 9AM', task: 'PROMPTS/prompt-find-roster-spreadsheet-copy.md' },
  { schedule: 'weekly on Friday at 9AM', task: 'PROMPTS/prompt-find-roster-spreadsheet.md' },
  { schedule: 'Weekly Thursday at 9AM', task: 'PROMPTS/prompt-weekly-lesson-prep.md' },
];

test('every schedule string found on disk now parses', () => {
  for (const { schedule, task } of CORPUS) {
    assert.notStrictEqual(
      parseScheduleString(schedule), null,
      `"${schedule}" (${task}) must parse`,
    );
  }
});

test('every schedule string found on disk yields a cron croner can build', () => {
  for (const { schedule, task } of CORPUS) {
    const expr = scheduleToCron(schedule);
    assert.ok(expr, `"${schedule}" (${task}) must produce a cron expression`);
    const next = new Cron(expr).nextRun();
    assert.ok(next instanceof Date, `"${schedule}" -> "${expr}" must have a next run`);
  }
});

test('every schedule string found on disk yields a firing interval', () => {
  // shouldRunRecurring measures `lastRun + interval`; without one, a recurring
  // task is never re-armed no matter how the cron reads.
  for (const { schedule, task } of CORPUS) {
    const ms = scheduleToInterval(schedule);
    assert.ok(ms > 0, `"${schedule}" (${task}) must have a positive interval`);
  }
});

// --- the bare period words -------------------------------------------------
// A bare word names a PERIOD and not a time of day. Midnight is the start of
// the period, which is the only reading that invents nothing; "daily" is not
// evidence that the author wanted 9am.

test('a bare period word is the start of that period, not an invented hour', () => {
  assert.deepStrictEqual(parseScheduleString('daily'), { type: 'daily', hours: 0, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('weekly'), { type: 'weekly', day: 1, hours: 0, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('monthly'), { type: 'interval_months', interval: 1 });
  assert.deepStrictEqual(parseScheduleString('quarterly'), { type: 'interval_months', interval: 3 });
});

test('bare period words are case- and space-insensitive', () => {
  assert.deepStrictEqual(parseScheduleString('  Daily '), { type: 'daily', hours: 0, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('WEEKLY'), { type: 'weekly', day: 1, hours: 0, minutes: 0 });
});

// --- filler words and a bare hour ------------------------------------------
// "on", "at", and an hour with no minutes are how people write times. The old
// grammar required `daily HH:MM` and `weekly DAY HH:MM` exactly, so all three
// PROMPTS tasks failed on punctuation rather than on meaning.

test('weekly accepts "on", "at" and a bare 12-hour time', () => {
  const friday9 = { type: 'weekly', day: 5, hours: 9, minutes: 0 };
  assert.deepStrictEqual(parseScheduleString('weekly on Friday at 9AM'), friday9);
  assert.deepStrictEqual(parseScheduleString('Weekly Friday 9AM'), friday9);
  assert.deepStrictEqual(parseScheduleString('weekly friday at 9:00'), friday9);
  assert.deepStrictEqual(parseScheduleString('Weekly Monday 9AM'), { type: 'weekly', day: 1, hours: 9, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('Weekly Thursday at 9AM'), { type: 'weekly', day: 4, hours: 9, minutes: 0 });
});

test('daily accepts "at" and a bare 12-hour time', () => {
  assert.deepStrictEqual(parseScheduleString('daily at 9AM'), { type: 'daily', hours: 9, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('daily 9PM'), { type: 'daily', hours: 21, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('daily at 12AM'), { type: 'daily', hours: 0, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('daily at 12PM'), { type: 'daily', hours: 12, minutes: 0 });
});

test('every N days is a day interval, not N*24 hours', () => {
  // The distinction is load-bearing: `every 48 hours` would have to become the
  // cron `0 * /48 * * *`, and 48 is not a legal hour field.
  assert.deepStrictEqual(parseScheduleString('every 2 days'), { type: 'interval_days', interval: 2 });
  assert.deepStrictEqual(parseScheduleString('every 1 day'), { type: 'interval_days', interval: 1 });
  assert.strictEqual(scheduleToInterval('every 2 days'), 2 * 24 * 60 * 60 * 1000);
});

// --- the old grammar is untouched ------------------------------------------

test('every form the old grammar read still reads the same', () => {
  assert.deepStrictEqual(parseScheduleString('daily 09:00'), { type: 'daily', hours: 9, minutes: 0 });
  assert.deepStrictEqual(parseScheduleString('daily 09:30 PM'), { type: 'daily', hours: 21, minutes: 30 });
  assert.deepStrictEqual(parseScheduleString('every 6 hours'), { type: 'interval_hours', interval: 6 });
  assert.deepStrictEqual(parseScheduleString('every 30 minutes'), { type: 'interval_minutes', interval: 30 });
  assert.deepStrictEqual(parseScheduleString('weekly monday 09:00'), { type: 'weekly', day: 1, hours: 9, minutes: 0 });
  assert.strictEqual(scheduleToCron('daily 09:00'), '0 9 * * *');
  assert.strictEqual(scheduleToCron('weekly monday 09:00'), '0 9 * * 1');
});

// --- still strict ----------------------------------------------------------

test('nonsense is still null -- the grammar got wider, not permissive', () => {
  for (const s of [
    'sometimes', 'every blue moon', 'weekly Blurgday 9AM', 'daily-ish',
    'every days', 'weekly on', 'quarterlyish', 'bidaily', '', null, undefined,
  ]) {
    assert.strictEqual(parseScheduleString(s), null, `"${s}" must not parse`);
  }
});

// --- catch-up class --------------------------------------------------------

test('the new forms are INFREQUENT, so scheduler catch-up still defaults on', () => {
  // checkCatchUp defaults `shouldCatchUp` to `!isFrequentSchedule`. A daily or
  // longer period must keep catching up on a missed slot; only minute/hour
  // schedules opt out.
  for (const s of ['daily', 'weekly', 'monthly', 'quarterly', 'every 2 days', 'Weekly Thursday at 9AM']) {
    assert.strictEqual(isFrequentSchedule(s), false, `"${s}" must not count as frequent`);
  }
  assert.strictEqual(isFrequentSchedule('every 30 minutes'), true);
});

// --- next run --------------------------------------------------------------

test('the new interval forms report a real next run, past or not', () => {
  // Same rule as every other interval type: PURE in (schedule, lastRun), and an
  // overdue answer stays in the past rather than sliding to now + interval.
  assert.strictEqual(
    computeNextRun('every 2 days', '2026-03-11T01:35:26.634Z'),
    '2026-03-13T01:35:26.634Z',
  );
  assert.strictEqual(
    computeNextRun('quarterly', '2026-03-11T01:35:26.634Z'),
    '2026-06-11T01:35:26.634Z',
  );
  assert.strictEqual(
    computeNextRun('monthly', '2026-03-11T01:35:26.634Z'),
    '2026-04-11T01:35:26.634Z',
  );
});

test('a bare daily or weekly reports the next WALL CLOCK slot', () => {
  const daily = new Date(computeNextRun('daily'));
  assert.strictEqual(daily.getHours(), 0);
  assert.strictEqual(daily.getMinutes(), 0);
  assert.ok(daily.getTime() > Date.now(), 'a calendar slot is always ahead');

  const weekly = new Date(computeNextRun('weekly'));
  assert.strictEqual(weekly.getDay(), 1, 'a bare weekly lands on Monday');
  assert.strictEqual(weekly.getHours(), 0);
});
