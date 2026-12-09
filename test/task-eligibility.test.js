/**
 * Snapshot test: captures the file-side eligibility decisions for recurring tasks
 * (supervisor flow) and the canFireTask decisions for scheduled tasks (scheduler
 * flow) so the Phase 3 extraction can be verified as a behavior-preserving
 * refactor. Each fixture spells out the inputs and the expected decision.
 *
 * If you change behavior, update both the implementation and the fixtures here.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../scripts/core/task-eligibility.js');
const {
  shouldRunRecurring, canFireScheduled,
  rearmRecurringContent, isBatchEligiblePending, recoveredStuckContent,
} = mod;

// All fixtures use this clock so the snapshot stays deterministic.
const NOW = new Date('2026-05-15T12:00:00Z');

function mkTask(fields) {
  return Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n';
}

// ----- shouldRunRecurring (supervisor flow) -----
describe('shouldRunRecurring', () => {
  it('rejects task with no Schedule', () => {
    const r = shouldRunRecurring(mkTask({ Status: 'Completed' }), NOW);
    assert.equal(r.eligible, false);
    assert.match(r.reason, /no schedule/i);
  });

  it('rejects when status is Pending (only Completed/Failed re-open)', () => {
    const r = shouldRunRecurring(mkTask({ Status: 'Pending', Schedule: 'every 1 hour' }), NOW);
    assert.equal(r.eligible, false);
  });

  it('rejects when status is In Progress', () => {
    const r = shouldRunRecurring(mkTask({ Status: 'In Progress', Schedule: 'every 1 hour' }), NOW);
    assert.equal(r.eligible, false);
  });

  it('rejects when status is Paused', () => {
    const r = shouldRunRecurring(mkTask({ Status: 'Paused', Schedule: 'every 1 hour' }), NOW);
    assert.equal(r.eligible, false);
  });

  it('eligible when Completed with no Last Run', () => {
    const r = shouldRunRecurring(mkTask({ Status: 'Completed', Schedule: 'every 1 hour' }), NOW);
    assert.equal(r.eligible, true);
  });

  it('never re-arms a gated task, due or not: only the scheduler runs a Gate', () => {
    const gated = { Status: 'Completed', Schedule: 'every 1 hour', Gate: 'watch.mjs' };
    for (const extra of [{}, { 'Last Run': '2026-05-01T00:00:00Z' }]) {
      const r = shouldRunRecurring(mkTask({ ...gated, ...extra }), NOW);
      assert.equal(r.eligible, false);
      assert.match(r.reason, /gated/);
    }
    assert.equal(shouldRunRecurring(mkTask({ Status: 'Failed', Schedule: 'every 1 hour', Gate: 'builtin:agent-deadlines' }), NOW).eligible, false);
  });

  it('reads Gate from the header only: the word in the body does not make a task gated', () => {
    const body = 'Status: Completed\nSchedule: every 1 hour\n\n# Report\n\nSteps:\nGate: check the numbers before sending\n';
    assert.equal(shouldRunRecurring(body, NOW).eligible, true);
    const header = '# Report\nStatus: Completed\nSchedule: every 1 hour\nGate: watch.mjs\n\nbody\n';
    assert.match(shouldRunRecurring(header, NOW).reason, /gated/);
  });

  it('eligible when Failed with no Last Run', () => {
    const r = shouldRunRecurring(mkTask({ Status: 'Failed', Schedule: 'every 1 hour' }), NOW);
    assert.equal(r.eligible, true);
  });

  it('rejects when the next slot after Last Run has not arrived', () => {
    // "every 1 hour" fires ON THE HOUR (cron 0 */1): Last Run 11:30 -> next slot 12:00.
    // At 11:59 it is not due; at 12:00 it is (the slot rule, not "60 min elapsed").
    const lastRun = new Date(NOW.getTime() - 30 * 60 * 1000).toISOString(); // 11:30Z
    const r = shouldRunRecurring(
      mkTask({ Status: 'Completed', Schedule: 'every 1 hour', 'Last Run': lastRun }),
      new Date(NOW.getTime() - 60 * 1000), // 11:59Z
    );
    assert.equal(r.eligible, false);
    assert.match(r.reason, /not due: next slot after Last Run/);
  });

  it('eligible when interval has elapsed', () => {
    const lastRun = new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(); // 2 hours ago
    const r = shouldRunRecurring(
      mkTask({ Status: 'Completed', Schedule: 'every 1 hour', 'Last Run': lastRun }),
      NOW,
    );
    assert.equal(r.eligible, true);
  });

  it('rejects unrecognized schedule format', () => {
    const r = shouldRunRecurring(
      mkTask({ Status: 'Completed', Schedule: 'nonsense pattern' }),
      NOW,
    );
    assert.equal(r.eligible, false);
    assert.match(r.reason, /unrecognized schedule|no interval/i);
  });

  it('rejects when outside Active Hours', () => {
    // NOW is 12:00 UTC; set local Active Hours window outside that
    // Active Hours uses local time. Set a narrow window the current clock
    // can't be in.
    const r = shouldRunRecurring(
      mkTask({
        Status: 'Completed',
        Schedule: 'every 1 hour',
        'Active Hours': '03:00-04:00',
      }),
      new Date('2026-05-15T12:00:00Z'),
    );
    // Active Hours is LOCAL time, so 12:00 UTC can fall anywhere in the local
    // day; only "does not throw" holds for it. The local-noon clock below
    // gives the exact assertion (the helper now honours the passed clock).
    assert.ok(typeof r.eligible === 'boolean');
    const local = shouldRunRecurring(
      mkTask({ Status: 'Completed', Schedule: 'every 1 hour', 'Active Hours': '03:00-04:00' }),
      new Date(2026, 4, 15, 12, 0, 0),
    );
    assert.equal(local.eligible, false);
    assert.equal(local.reason, 'outside Active Hours');
  });
});

// ----- canFireScheduled (scheduler flow) -----
describe('canFireScheduled', () => {
  it('a WEEKDAY RRULE fires on Monday AND Tuesday after a Sunday run (was refused for 168 h)', () => {
    const schedule = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=0';
    const content = (lastRun) => mkTask({ Status: 'Completed', 'Last Run': lastRun, Schedule: schedule });
    const sunday = new Date(2026, 10, 1, 9, 42).toISOString();
    assert.equal(canFireScheduled({ taskContent: content(sunday), schedule, now: new Date(2026, 10, 2, 7, 0) }).canFire, true, 'Monday');
    const monday = new Date(2026, 10, 2, 7, 0, 1).toISOString();
    assert.equal(canFireScheduled({ taskContent: content(monday), schedule, now: new Date(2026, 10, 3, 7, 0) }).canFire, true, 'Tuesday');
    const r = canFireScheduled({ taskContent: content(monday), schedule, now: new Date(2026, 10, 2, 7, 0, 30) });
    assert.equal(r.canFire, false, 'a second tick for Monday 07:00 is refused');
    assert.match(r.reason, /already ran|next slot/i);
  });

  it('rejects when job is already running (in-memory)', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending' }),
      schedule: 'every 1 hour',
      job: { isRunning: true },
      now: NOW,
    });
    assert.equal(r.canFire, false);
    assert.match(r.reason, /already running/i);
  });

  it('rejects when status is In Progress', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'In Progress' }),
      schedule: 'every 1 hour',
      now: NOW,
    });
    assert.equal(r.canFire, false);
    assert.match(r.reason, /in progress/i);
  });

  it('allows fire when Status is Pending and no Last Run', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending' }),
      schedule: 'every 1 hour',
      now: NOW,
    });
    assert.equal(r.canFire, true);
  });

  it('rejects daily schedule that already fired today', () => {
    const today = NOW.toISOString().slice(0, 10);
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending', 'Last Run': `${today}T03:00:00Z` }),
      schedule: 'daily 09:00',
      now: NOW,
    });
    assert.equal(r.canFire, false);
    assert.match(r.reason, /Not due: this slot already ran/);
  });

  it('allows daily schedule that fired yesterday', () => {
    const lastRun = new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending', 'Last Run': lastRun }),
      schedule: 'daily 09:00',
      now: NOW,
    });
    assert.equal(r.canFire, true);
  });

  // Commit 78771ed7 removed the blanket 30-min in-memory idempotency window
  // because it silently capped every sub-30-min schedule (e.g. "every 5 Minutes"
  // ran once per 30 min). The double-fire cases it defended are covered by the
  // job.isRunning guard, the file "In Progress" check, the daily/weekly
  // calendar-day check, and the RRULE per-interval check. So a recent
  // job.lastFired alone must NOT block a fire for an interval schedule.
  it('allows a sub-window fire when job.lastFired is recent (no blanket idempotency window)', () => {
    const lastFiredRecent = new Date(NOW.getTime() - 5 * 60 * 1000).toISOString(); // 5 min
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending' }),
      schedule: 'every 1 hour',
      job: { isRunning: false, lastFired: lastFiredRecent },
      now: NOW,
    });
    assert.equal(r.canFire, true);
    assert.match(r.reason, /^OK$/);
  });

  // Active Hours / Active Days are LOCAL wall-clock, so these fixtures build
  // the clock in local time (noon) rather than from the UTC NOW above.
  const LOCAL_NOON = new Date(2026, 4, 15, 12, 0, 0);
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const TODAY = DAY[LOCAL_NOON.getDay()];
  const OTHER_DAY = DAY[(LOCAL_NOON.getDay() + 1) % 7];

  it('rejects outside Active Hours', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending', 'Active Hours': '03:00-04:00' }),
      schedule: 'every 1 hour',
      now: LOCAL_NOON,
    });
    assert.equal(r.canFire, false);
    assert.equal(r.reason, 'outside Active Hours');
  });

  it('allows inside Active Hours', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending', 'Active Hours': '07:00-20:00' }),
      schedule: 'every 1 hour',
      now: LOCAL_NOON,
    });
    assert.equal(r.canFire, true);
  });

  it('rejects outside Active Days', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending', 'Active Days': OTHER_DAY }),
      schedule: 'every 1 hour',
      now: LOCAL_NOON,
    });
    assert.equal(r.canFire, false);
    assert.equal(r.reason, 'outside Active Days');
  });

  it('allows on an Active Day', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending', 'Active Days': `${OTHER_DAY}, ${TODAY}` }),
      schedule: 'every 1 hour',
      now: LOCAL_NOON,
    });
    assert.equal(r.canFire, true);
  });

  it('rejects while a Gate is running for the job', () => {
    const r = canFireScheduled({
      taskContent: mkTask({ Status: 'Pending' }),
      schedule: 'every 1 hour',
      job: { isRunning: false, gating: true },
      now: NOW,
    });
    assert.equal(r.canFire, false);
    assert.match(r.reason, /gate is already running/i);
  });
});

// ----- Phase 2 (Journal removal): batch selection + re-arm -----
//
// Journal mode is gone, so a due recurring task is no longer delegated to a
// longrun. The bare supervisor sweep re-arms it and runs it as an ordinary
// task. These two pure helpers are the whole of that decision; supervisor.js
// only does the file I/O around them.

describe('isBatchEligiblePending', () => {
  it('includes a plain Pending task', () => {
    assert.equal(isBatchEligiblePending(mkTask({ Status: 'Pending' })), true);
  });

  it('includes a Pending task that has a Schedule (was excluded under journal mode)', () => {
    assert.equal(
      isBatchEligiblePending(mkTask({ Status: 'Pending', Schedule: 'daily 09:00' })),
      true,
    );
  });

  it('excludes a task that is not Pending', () => {
    assert.equal(isBatchEligiblePending(mkTask({ Status: 'Completed' })), false);
  });

  it('excludes a prompt-type task even when Pending', () => {
    assert.equal(
      isBatchEligiblePending(mkTask({ Status: 'Pending', Type: 'prompt' })),
      false,
    );
  });

  it('ignores Journal and Always Open (no longer meaningful)', () => {
    const content = mkTask({
      Status: 'Pending', Schedule: 'daily 09:00', Journal: 'true', 'Always Open': 'true',
    });
    assert.equal(isBatchEligiblePending(content), true);
  });
});

describe('rearmRecurringContent', () => {
  const NOW_ISO = '2026-05-15T12:00:00.000Z';

  it('flips Status to Pending', () => {
    const out = rearmRecurringContent(mkTask({ Status: 'Completed', Schedule: 'daily 09:00' }), NOW_ISO);
    assert.match(out, /^Status: Pending$/m);
    assert.doesNotMatch(out, /^Status: Completed$/m);
  });

  it('stamps Last Run so the same sweep cannot re-arm it again', () => {
    const out = rearmRecurringContent(
      mkTask({ Status: 'Failed', Schedule: 'daily 09:00', 'Last Run': '2026-05-14T09:00:00.000Z' }),
      NOW_ISO,
    );
    assert.match(out, new RegExp(`^Last Run: ${NOW_ISO}$`, 'm'));
    // and the re-armed content is no longer eligible on the same clock
    const { eligible } = shouldRunRecurring(out, new Date(NOW_ISO));
    assert.equal(eligible, false);
  });

  it('adds Last Run when the task never ran', () => {
    const out = rearmRecurringContent(mkTask({ Status: 'Completed', Schedule: 'daily 09:00' }), NOW_ISO);
    assert.match(out, new RegExp(`^Last Run: ${NOW_ISO}$`, 'm'));
  });

  it('leaves the rest of the file untouched', () => {
    const content = mkTask({ Status: 'Completed', Schedule: 'daily 09:00', Priority: 'High' })
      + '\n# Body heading\n\nsome prose\n';
    const out = rearmRecurringContent(content, NOW_ISO);
    assert.match(out, /^Priority: High$/m);
    assert.match(out, /# Body heading/);
    assert.match(out, /some prose/);
  });

  it('produces content that batch selection then accepts', () => {
    const out = rearmRecurringContent(mkTask({ Status: 'Completed', Schedule: 'daily 09:00' }), NOW_ISO);
    assert.equal(isBatchEligiblePending(out), true);
  });
});

// ----- recoveredStuckContent (an In Progress task whose supervisor is gone) -----
describe('recoveredStuckContent', () => {
  const NOW_ISO = NOW.toISOString();
  it('an ordinary task goes back to Pending, to be retried', () => {
    const out = recoveredStuckContent(mkTask({ Status: 'In Progress', Agent: 'x' }), NOW_ISO);
    assert.match(out, /^Status: Pending$/m);
  });
  it('an agent wake-up is never re-pended: Failed, with the reason, its Last Run kept; no sweep runs it', () => {
    const wake = '# Wake a\nStatus: In Progress\nLast Run: 2026-05-15T11:00:00.000Z\nAgent: a\nAgent Wake: a\nSchedule: daily 07:00\n\nbody\nFailure Reason: an older one\n';
    const out = recoveredStuckContent(wake, NOW_ISO);
    assert.match(out, /^Status: Failed$/m);
    assert.match(out, /^Last Run: 2026-05-15T11:00:00\.000Z$/m);
    assert.equal(out.match(/^Failure Reason:.*$/gm).length, 1);
    assert.match(out, /^Failure Reason: .*died/m);
    assert.equal(isBatchEligiblePending(out), false);
    assert.equal(shouldRunRecurring(out, new Date('2026-05-15T11:30:00.000Z')).eligible, false);
  });
  it('a wake-up with no Last Run gets one, so it is not due at once', () => {
    const out = recoveredStuckContent('# Wake a\nStatus: In Progress\nAgent Wake: a\nSchedule: daily 07:00\n\nbody\n', NOW_ISO);
    assert.match(out, new RegExp('^Last Run: ' + NOW_ISO.replace(/\./g, '\\.') + '$', 'm'));
    assert.equal(shouldRunRecurring(out, NOW).eligible, false);
  });
  it('a dead Run now is Cancelled', () => {
    const out = recoveredStuckContent('# Run a now\nStatus: In Progress\nAgent Wake: a\nWake Kind: manual\nQueued At: 2026-05-15T11:00:00.000Z\n\nbody\n', NOW_ISO);
    assert.match(out, /^Status: Cancelled$/m);
    assert.match(out, /^Failure Reason: Run now did not run: /m);
  });
});
