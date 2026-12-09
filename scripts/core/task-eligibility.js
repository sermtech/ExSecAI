/**
 * Task eligibility decisions, extracted from two call sites that previously
 * implemented overlapping (but not identical) checks inline:
 *
 *   - supervisor.js:135-187 -- "should this Completed/Failed recurring task be
 *     reset to Pending and picked up again?"
 *   - dashboard/server/lib/scheduler.js:22-80 -- "should this scheduled task
 *     fire on this cron tick?"
 *
 * The two flows ask different questions, so this module exposes two named
 * functions. Pure functions: take inputs + a clock, return { eligible|canFire,
 * reason }. No I/O, no global state -- callers do file reads / process state.
 * BOTH decide "is it due" by ONE rule, `schedule-parser.js#isScheduleDue` (the first
 * slot after Last Run has arrived), which replaced an elapsed-interval guess here and a
 * UTC-day + RRULE-interval guess in canFireScheduled (2026-11-03: a weekday RRULE read
 * as 168 h, so weekday prompts ran once a week).
 */

import { parseTaskField, parseHeaderField, updateFieldInContent } from './parse-task.js';
import { deadWakeContent } from './agent-wake.js';
import {
  nextSlotAfter,
  isScheduleDue,
  isWithinActiveHours,
  isOnActiveDay,
} from './schedule-parser.js';

/**
 * Supervisor flow: a Completed or Failed recurring task is eligible to be
 * reset to Pending and picked up again. Mirrors the inline logic at
 * supervisor.js:135-161 before this extraction.
 *
 * @param {string} taskContent  raw task .md content
 * @param {Date} [now=new Date()]
 * @returns {{ eligible: boolean, reason: string }}
 */
export function shouldRunRecurring(taskContent, now = new Date()) {
  const schedule = parseTaskField(taskContent, 'Schedule');
  if (!schedule) return { eligible: false, reason: 'no schedule' };

  const status = parseTaskField(taskContent, 'Status');
  // Paused tasks are surfaced as their own reason for clarity in logs.
  if (status === 'Paused') return { eligible: false, reason: 'Paused' };
  if (status !== 'Completed' && status !== 'Failed') {
    return { eligible: false, reason: `status: ${status || 'unset'}` };
  }

  // A `Gate:` script decides whether a slot fires, and only the dashboard scheduler runs
  // gates (scheduler.js#gateAndFire). Re-arming here would run the task at every due slot
  // without asking its gate: for an agent's deadline wake-up, a paid run a day.
  // Header only: the word "Gate:" at the start of a line in the task's body is not a gate.
  if (parseHeaderField(taskContent, 'Gate')) {
    return { eligible: false, reason: 'gated: only the scheduler runs its Gate' };
  }

  if (!nextSlotAfter(schedule, now)) {
    return { eligible: false, reason: `unrecognized schedule: ${schedule}` };
  }

  const lastRun = parseTaskField(taskContent, 'Last Run');
  if (!isScheduleDue(schedule, lastRun, now)) {
    return { eligible: false, reason: `not due: next slot after Last Run ${lastRun} is ${nextSlotAfter(schedule, new Date(lastRun)).toISOString()}` };
  }

  if (!isWithinActiveHours(parseTaskField(taskContent, 'Active Hours'), now)) {
    return { eligible: false, reason: 'outside Active Hours' };
  }
  if (!isOnActiveDay(parseTaskField(taskContent, 'Active Days'), now)) {
    return { eligible: false, reason: 'outside Active Days' };
  }

  return { eligible: true, reason: 'OK' };
}

/**
 * Batch flow: is this task one the bare `node scripts/supervisor.js` sweep
 * should pick up and run?
 *
 * A `Schedule:` field used to disqualify a task here, because recurring tasks
 * were delegated to a longrun instead (journal mode). Journal mode is gone, so
 * a recurring task in Pending is now an ordinary pending task. `Journal:` and
 * `Always Open:` are no longer read anywhere.
 *
 * @param {string} taskContent  raw task .md content
 * @returns {boolean}
 */
export function isBatchEligiblePending(taskContent) {
  if (parseTaskField(taskContent, 'Status') !== 'Pending') return false;
  if (parseTaskField(taskContent, 'Type') === 'prompt') return false;
  return true;
}

/**
 * Re-arm a due recurring task: flip it back to Pending and stamp `Last Run`
 * so the same sweep (and the next one, until the interval elapses again)
 * cannot pick it up twice. The caller writes the result to disk.
 *
 * `Last Run` is stamped at re-arm time rather than at completion because that
 * is what `shouldRunRecurring` measures the interval from, and it is what the
 * scheduler already does (scheduler.js sets Status + Last Run in one write).
 *
 * @param {string} taskContent  raw task .md content
 * @param {string} nowIso       ISO timestamp to stamp
 * @returns {string} updated content
 */
export function rearmRecurringContent(taskContent, nowIso) {
  let out = updateFieldInContent(taskContent, 'Status', 'Pending');
  out = updateFieldInContent(out, 'Last Run', nowIso);
  return out;
}

/**
 * Scheduler flow: should this scheduled task fire on this cron tick? Combines
 * in-memory job state (job.isRunning, job.lastFired) with file state
 * (Status, Last Run). Mirrors the inline logic at scheduler.js:22-80 before
 * this extraction.
 *
 * @param {object} args
 * @param {string|null} args.taskContent  raw task .md content (null skips file checks)
 * @param {string} args.schedule          schedule string (e.g. "daily 09:00")
 * @param {object|null} [args.job=null]   in-memory job state { isRunning, gating, lastFired }
 * @param {Date} [args.now=new Date()]
 * @returns {{ canFire: boolean, reason: string }}
 */
export function canFireScheduled({ taskContent, schedule, job = null, now = new Date() }) {
  if (job && job.isRunning) {
    return { canFire: false, reason: 'Task is already running' };
  }
  // A `Gate:` script is running for this task; the fire that started it owns
  // the decision until it settles.
  if (job && job.gating) {
    return { canFire: false, reason: 'Gate is already running' };
  }

  if (taskContent != null) {
    const currentStatus = parseTaskField(taskContent, 'Status');
    if (currentStatus === 'In Progress') {
      return { canFire: false, reason: 'Task is In Progress' };
    }

    // Same window rules as the batch sweep (shouldRunRecurring), so a task
    // fires inside its Active Hours / Active Days whichever path runs it.
    if (!isWithinActiveHours(parseTaskField(taskContent, 'Active Hours'), now)) {
      return { canFire: false, reason: 'outside Active Hours' };
    }
    if (!isOnActiveDay(parseTaskField(taskContent, 'Active Days'), now)) {
      return { canFire: false, reason: 'outside Active Days' };
    }

    // One rule (isScheduleDue): this slot already ran when the first slot after Last
    // Run is still ahead. Each slot fires once, whatever the schedule grammar.
    const lastRun = parseTaskField(taskContent, 'Last Run');
    if (!isScheduleDue(schedule, lastRun, now)) {
      return { canFire: false, reason: `Not due: this slot already ran (Last Run: ${lastRun}; next slot ${nextSlotAfter(schedule, new Date(lastRun)).toISOString()})` };
    }
  }

  // No blanket in-memory idempotency window: job.isRunning, file "In Progress" and
  // the one due rule cover the double-fire cases. See commit 78771ed7 for why the
  // previous 30-min window had to go (it capped every sub-30-min schedule).
  return { canFire: true, reason: 'OK' };
}

/**
 * THE rule for a task found `In Progress` with no live lock (its supervisor died), used by the
 * supervisor's recovery and the dashboard's: an ordinary task goes back to `Pending` to be
 * retried; an agent wake-up never does (agent-wake.js#deadWakeContent).
 * @param {string} taskContent @param {string} nowIso
 * @returns {string} the content to write
 */
export function recoveredStuckContent(taskContent, nowIso) {
  if (parseHeaderField(taskContent, 'Agent Wake')) {
    return deadWakeContent(taskContent, nowIso, 'the supervisor running it died (no live lock)');
  }
  return updateFieldInContent(taskContent, 'Status', 'Pending');
}
