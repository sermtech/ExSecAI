import { test } from 'node:test';
import assert from 'node:assert';
import { computeNextRun } from '../scripts/core/schedule-parser.js';

/**
 * WHEN WILL THIS TASK NEXT RUN? The endpoint that answers it must not invent
 * the answer.
 *
 * `GET /api/schedule` reports `nextRun` for every scheduled task, and for an
 * OVERDUE interval task it used to discard the real answer and return
 * `now + interval` instead. Measured on the live dashboard 2026-08-20: the
 * paused `SELF/heartbeat.md`, whose last run was 2026-03-11, reported a
 * nextRun eight seconds later on a call made eight seconds later. Every
 * interval task in the same response shared one millisecond suffix, which is
 * the signature of a single `Date.now()` taken at request time.
 *
 * Two things follow, and both are worse than a wrong number. The value moves
 * whenever you look at it, so nothing downstream can compare or cache it. And
 * because the clamp guaranteed `next > now`, the client's "Overdue" branch
 * (`format.ts#timeUntil`) became unreachable for every `every N minutes|hours`
 * task -- a permanently green light over a task that has not run since March.
 *
 * The firing rule this must agree with is `shouldRunRecurring`
 * (`scripts/core/task-eligibility.js`): a recurring task is due once
 * `lastRun + interval` has passed. That threshold does not slide forward, so
 * neither may the reported next run.
 */

const HOUR = 60 * 60 * 1000;

test('an overdue interval task reports its REAL next run, not now + interval', () => {
  // Last ran five months ago on an hourly schedule: it was due an hour later,
  // and it is now long overdue. That is the answer.
  const lastRun = '2026-03-11T01:35:26.634Z';
  assert.strictEqual(
    computeNextRun('every 60 minutes', lastRun),
    '2026-03-11T02:35:26.634Z',
  );
});

test('the answer does not move with the wall clock', async () => {
  // The defect as it was observed: two calls, two different answers. A pure
  // function of (schedule, lastRun) cannot do that.
  const lastRun = '2026-03-11T01:35:26.634Z';
  const first = computeNextRun('every 4 hours', lastRun);
  await new Promise((r) => setTimeout(r, 40));
  const second = computeNextRun('every 4 hours', lastRun);
  assert.strictEqual(first, second);
});

test('a next run in the PAST is a legitimate answer', () => {
  // Guards against reinstating the clamp on the grounds that a next run
  // "should not be in the past". Overdue is a real state and the UI has a
  // branch for it that this function is responsible for making reachable.
  const lastRun = new Date(Date.now() - 10 * HOUR).toISOString();
  const next = computeNextRun('every 1 hours', lastRun);
  assert.ok(
    new Date(next).getTime() < Date.now(),
    `expected an overdue timestamp, got ${next}`,
  );
});

test('a task that has never run is due one interval from now', () => {
  // No lastRun means no history to measure from, so `now` is the only base
  // available and the answer is genuinely in the future.
  const before = Date.now();
  const next = new Date(computeNextRun('every 30 minutes', undefined)).getTime();
  assert.ok(next >= before + 30 * 60 * 1000, 'should be at least one interval out');
  assert.ok(next <= Date.now() + 30 * 60 * 1000, 'should be at most one interval out');
});

test('daily and weekly still report the next WALL CLOCK slot', () => {
  // These are calendar schedules, not intervals: their next occurrence is a
  // clock time, and `canFireScheduled` gates them by calendar day rather than
  // by elapsed interval. A long-past lastRun must not drag them backwards.
  const longAgo = '2026-01-01T00:00:00.000Z';
  const daily = new Date(computeNextRun('daily 09:00', longAgo)).getTime();
  assert.ok(daily > Date.now(), 'daily should be the next upcoming 09:00');

  const weekly = new Date(computeNextRun('weekly Sun 04:00', longAgo)).getTime();
  assert.ok(weekly > Date.now(), 'weekly should be the next upcoming Sunday');
});
