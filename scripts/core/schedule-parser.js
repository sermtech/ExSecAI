/**
 * Unified schedule parser for human-readable schedule strings.
 *
 * Supported formats:
 *   "daily"                       -> once a day, at midnight
 *   "daily [at] H[:MM] [AM|PM]"   -> once a day, at that time
 *   "weekly"                      -> once a week, Monday midnight
 *   "weekly [on] DAY [at] H[:MM] [AM|PM]" -> once a week on DAY
 *   "monthly" / "quarterly"       -> once every 1 / 3 months
 *   "every N minutes|hours|days"  -> a plain interval
 *   "RRULE:..."                   -> RFC 5545 (delegated to rrule-adapter)
 *
 * WIDENED 2026-08-20, and this is why. A `Schedule:` the parser cannot read is
 * not rejected anywhere its author can see: the scheduler files it as a `broken`
 * job and it otherwise sits in the list looking scheduled. Eight tasks in the
 * live root were in that state, two last run in March, and every one of them had
 * written a plain English period -- "daily", "quarterly", "Weekly Thursday at
 * 9AM". They failed on punctuation and filler words, never on meaning. The
 * corpus is pinned verbatim in test/schedule-grammar.test.js.
 *
 * A BARE PERIOD WORD IS THE START OF ITS PERIOD, not a guessed hour. "daily"
 * means midnight because midnight is the reading that invents nothing -- the
 * author said how often, not when, and picking 9am for them would be putting
 * words in their mouth that later fire on their account.
 *
 * MONTHS ARE NOT DAYS. "quarterly" is `0 0 1 * /3 *` (the 1st of every third
 * month) and NOT an interval of 91 days, because a day-of-month cron field
 * cannot hold 91 and the job would fail at registration rather than at parse.
 * `scheduleToInterval` still approximates a month as 30 days -- that value only
 * feeds `shouldRunRecurring`'s "has the period elapsed" threshold, which does
 * not need calendar precision, and the cron is what decides when it fires.
 */

import { Cron } from 'croner';
import {
  isRRuleSchedule,
  rruleToCron,
  computeNextRunRRule,
  rruleToInterval,
  isFrequentRRule,
} from './rrule-adapter.js';

const DAY_NAMES = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

/** Bare period words. Daily and weekly reuse the CALENDAR types so they behave
 *  exactly like a `daily 00:00` a person could have typed themselves. */
const BARE_PERIODS = {
  daily: { type: 'daily', hours: 0, minutes: 0 },
  weekly: { type: 'weekly', day: 1, hours: 0, minutes: 0 },
  monthly: { type: 'interval_months', interval: 1 },
  quarterly: { type: 'interval_months', interval: 3 },
};

/** A clock time as written: hour, optional minutes, optional AM/PM. Shared by
 *  the daily and weekly branches -- they disagreed about what a time looks like
 *  until 2026-08-20, which is most of why the PROMPTS tasks never fired. */
function toTime(hourStr, minuteStr, ampm) {
  let hours = parseInt(hourStr, 10);
  const minutes = minuteStr ? parseInt(minuteStr, 10) : 0;
  if (ampm) {
    const upper = ampm.toUpperCase();
    if (upper === 'PM' && hours !== 12) hours += 12;
    if (upper === 'AM' && hours === 12) hours = 0;
  }
  return { hours, minutes };
}

/**
 * Parse a schedule string into a structured object.
 * Returns null if the format is not recognized.
 *
 * @param {string} schedule
 * @returns {{ type: string, hours?: number, minutes?: number, interval?: number, day?: number, rrule?: any } | null}
 */
export function parseScheduleString(schedule) {
  if (!schedule) return null;
  const s = schedule.trim();

  // RRULE format -- return a typed object so callers know to delegate
  if (isRRuleSchedule(s)) {
    return { type: 'rrule', rrule: s };
  }

  // "daily" / "weekly" / "monthly" / "quarterly" -- a period with no time
  const bare = BARE_PERIODS[s.toLowerCase()];
  if (bare) return { ...bare };

  // "daily [at] H[:MM] [AM/PM]"
  const dailyMatch = s.match(/^daily(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (dailyMatch) {
    return { type: 'daily', ...toTime(dailyMatch[1], dailyMatch[2], dailyMatch[3]) };
  }

  // "every N hours"
  const hoursMatch = s.match(/^every\s+(\d+)\s+hours?$/i);
  if (hoursMatch) {
    return { type: 'interval_hours', interval: parseInt(hoursMatch[1], 10) };
  }

  // "every N minutes"
  const minsMatch = s.match(/^every\s+(\d+)\s+minutes?$/i);
  if (minsMatch) {
    return { type: 'interval_minutes', interval: parseInt(minsMatch[1], 10) };
  }

  // "every N days"
  const daysMatch = s.match(/^every\s+(\d+)\s+days?$/i);
  if (daysMatch) {
    return { type: 'interval_days', interval: parseInt(daysMatch[1], 10) };
  }

  // "weekly [on] DAY [at] H[:MM] [AM/PM]"
  const weeklyMatch = s.match(/^weekly(?:\s+on)?\s+(\w+)(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (weeklyMatch) {
    const day = DAY_NAMES[weeklyMatch[1].toLowerCase()];
    if (day === undefined) return null;
    return { type: 'weekly', day, ...toTime(weeklyMatch[2], weeklyMatch[3], weeklyMatch[4]) };
  }

  return null;
}

/**
 * Convert a schedule string to a cron expression.
 * Returns null if the format is not recognized.
 *
 * @param {string} schedule
 * @returns {string | null}
 */
export function scheduleToCron(schedule) {
  if (isRRuleSchedule(schedule)) return rruleToCron(schedule);

  const parsed = parseScheduleString(schedule);
  if (!parsed) return null;

  switch (parsed.type) {
    case 'daily':
      return `${parsed.minutes} ${parsed.hours} * * *`;
    case 'interval_hours':
      return `0 */${parsed.interval} * * *`;
    case 'interval_minutes':
      return `*/${parsed.interval} * * * *`;
    // A step in the day-of-month field, so it stays a legal cron. Above 31 there
    // is no expression to write: null lands the job in the scheduler's `broken`
    // state with its string shown, which is the honest answer.
    case 'interval_days':
      return parsed.interval <= 31 ? `0 0 */${parsed.interval} * *` : null;
    case 'interval_months':
      return parsed.interval <= 12 ? `0 0 1 */${parsed.interval} *` : null;
    case 'weekly':
      return `${parsed.minutes} ${parsed.hours} * * ${parsed.day}`;
    default:
      return null;
  }
}

/**
 * The first scheduled slot strictly AFTER `after`, computed by the engine the scheduler
 * fires the schedule with (scheduler.js#registerTask): croner for a cron-convertible
 * schedule (local time, the same expression), the RRULE timer (`computeNextRunRRule`,
 * local wall clock) for an RRULE croner cannot express. Null when unrecognized.
 * @param {string} schedule
 * @param {Date} after
 * @returns {Date | null}
 */
export function nextSlotAfter(schedule, after) {
  const cron = scheduleToCron(schedule);
  if (cron) return new Cron(cron, { paused: true }).nextRuns(1, after)[0] ?? null;
  if (isRRuleSchedule(schedule)) {
    const next = computeNextRunRRule(schedule, after);
    return next ? new Date(next) : null;
  }
  return null;
}

/** Formats a schedule may take, for the refusal message. */
export const SCHEDULE_FORMAT_EXAMPLES = Object.freeze([
  'daily 07:00', 'daily 9:00 AM', 'weekly Thursday 9:00', 'weekly on Friday at 9AM',
  'every 15 minutes', 'every 5 hours', 'every 2 days',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=0',
]);

/**
 * Refuse a schedule the scheduler cannot run, at the moment it is SAVED -- the same
 * resolution the scheduler registers with (nextSlotAfter), so there is no second
 * grammar. Throws an Error with `.status = 400` naming the bad value and the accepted
 * formats; returns the trimmed schedule otherwise.
 * @param {string} schedule
 * @returns {string}
 */
export function assertSchedule(schedule) {
  const s = typeof schedule === 'string' ? schedule.trim() : '';
  if (s && nextSlotAfter(s, new Date())) return s;
  const err = new Error(`Unrecognized schedule format: ${JSON.stringify(schedule)}. Use one of: ${SCHEDULE_FORMAT_EXAMPLES.join(' | ')}`);
  err.status = 400;
  throw err;
}

/** A tick may land a hair before its slot; within this, the slot counts as arrived. */
export const DUE_GRACE_MS = 2000;

/**
 * THE rule for "is this schedule due" (2026-11-03), shared by the scheduler's fire
 * check, its startup catch-up and the supervisor's batch sweep: due when the first slot
 * after `lastRun` has arrived. So each slot fires once, a second tick for the same slot
 * is refused, and a slot missed while down is due. Never run = due, and so is a Last Run
 * that is not a date (it threw once: one such file stopped the whole sweep and kept its task
 * Failed for good; the run it gets writes a real Last Run). An unrecognized schedule THROWS:
 * "not due" would hide it forever.
 * @param {string} schedule
 * @param {string | null | undefined} lastRun ISO
 * @param {Date} [now]
 * @returns {boolean}
 */
export function isScheduleDue(schedule, lastRun, now = new Date()) {
  if (!lastRun || Number.isNaN(Date.parse(lastRun))) return true;
  const slot = nextSlotAfter(schedule, new Date(lastRun));
  if (!slot) throw new Error(`Unrecognized schedule format: "${schedule}"`);
  return slot.getTime() <= now.getTime() + DUE_GRACE_MS;
}

/**
 * Convert a schedule string to an interval in milliseconds.
 * Returns null if the format is not recognized.
 *
 * @param {string} schedule
 * @returns {number | null}
 */
export function scheduleToInterval(schedule) {
  if (isRRuleSchedule(schedule)) return rruleToInterval(schedule);

  const parsed = parseScheduleString(schedule);
  if (!parsed) return null;

  switch (parsed.type) {
    case 'daily':
      return 24 * 60 * 60 * 1000;
    case 'interval_hours':
      return parsed.interval * 60 * 60 * 1000;
    case 'interval_minutes':
      return parsed.interval * 60 * 1000;
    case 'interval_days':
      return parsed.interval * 24 * 60 * 60 * 1000;
    // A month approximated as 30 days. This value only feeds the "has the period
    // elapsed since Last Run" threshold in shouldRunRecurring; the cron above is
    // what picks the firing moment, and it is exact.
    case 'interval_months':
      return parsed.interval * 30 * 24 * 60 * 60 * 1000;
    case 'weekly':
      return 7 * 24 * 60 * 60 * 1000;
    default:
      return null;
  }
}

/**
 * Compute the next run time for a schedule, given an optional last-run timestamp.
 * Returns an ISO string, or undefined if the format is not recognized.
 *
 * PURE IN (schedule, lastRun). Calling it twice must give the same answer, and
 * THE ANSWER MAY BE IN THE PAST -- an overdue task is a real state, not an
 * error to be smoothed over. Interval schedules used to clamp an overdue result
 * up to `now + interval`, which made the value move every time it was read and
 * made the client's "Overdue" branch unreachable for every `every N minutes`
 * task: a permanently green light over something that had not run since March.
 *
 * The threshold here is the one `task-eligibility.js#shouldRunRecurring` fires
 * on -- `lastRun + interval` -- and that threshold does not slide forward once
 * passed, so neither may this.
 *
 * Daily and weekly are CALENDAR schedules and deliberately ignore `lastRun`:
 * their next occurrence is a wall-clock slot, matching the calendar-day
 * idempotency `canFireScheduled` applies to them.
 *
 * @param {string} schedule
 * @param {string} [lastRun] - ISO timestamp of last run
 * @returns {string | undefined}
 */
export function computeNextRun(schedule, lastRun) {
  if (isRRuleSchedule(schedule)) {
    const after = lastRun ? new Date(lastRun) : new Date();
    return computeNextRunRRule(schedule, after);
  }

  const parsed = parseScheduleString(schedule);
  if (!parsed) return undefined;

  const now = new Date();
  const base = lastRun ? new Date(lastRun) : now;

  switch (parsed.type) {
    case 'daily': {
      const next = new Date(now);
      next.setHours(parsed.hours, parsed.minutes, 0, 0);
      if (next <= now) next.setDate(next.getDate() + 1);
      return next.toISOString();
    }
    case 'interval_hours':
    case 'interval_minutes':
    case 'interval_days': {
      // No clamp: when `base` is a real lastRun the answer is when the task was
      // DUE, past or not. With no lastRun, `base` is already `now`.
      return new Date(base.getTime() + scheduleToInterval(schedule)).toISOString();
    }
    // Calendar arithmetic, not 30-day steps: a quarterly task last run on the
    // 11th is next due on the 11th, and Date handles the month lengths.
    case 'interval_months': {
      const next = new Date(base);
      next.setMonth(next.getMonth() + parsed.interval);
      return next.toISOString();
    }
    case 'weekly': {
      // Find next occurrence of the target day
      const next = new Date(now);
      next.setHours(parsed.hours, parsed.minutes, 0, 0);
      const daysUntil = (parsed.day - now.getDay() + 7) % 7;
      if (daysUntil === 0 && next <= now) {
        next.setDate(next.getDate() + 7);
      } else {
        next.setDate(next.getDate() + daysUntil);
      }
      return next.toISOString();
    }
    default:
      return undefined;
  }
}

/**
 * Check if the current hour falls within an "Active Hours" range (e.g. "07:00-20:00").
 * Returns true if no activeHoursStr is provided (always active).
 *
 * @param {string | null} activeHoursStr - e.g. "07:00-20:00"
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
export function isWithinActiveHours(activeHoursStr, now = new Date()) {
  if (!activeHoursStr) return true;
  const [startStr, endStr] = activeHoursStr.split('-').map(s => s.trim());
  const hour = now.getHours();
  const startHour = parseInt(startStr.split(':')[0], 10);
  const endHour = parseInt(endStr.split(':')[0], 10);
  return hour >= startHour && hour < endHour;
}

/**
 * Check if today matches an "Active Days" string (e.g. "Mon, Tue, Wed, Thu, Fri").
 * Returns true if no activeDaysStr is provided (always active).
 *
 * @param {string | null} activeDaysStr - comma-separated short day names
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
export function isOnActiveDay(activeDaysStr, now = new Date()) {
  if (!activeDaysStr) return true;
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = dayNames[now.getDay()];
  const days = activeDaysStr.split(',').map(d => d.trim());
  return days.includes(today);
}

/**
 * Check if a schedule is "frequent" (minutes/hours) vs "infrequent" (daily/weekly).
 *
 * @param {string} schedule
 * @returns {boolean}
 */
export function isFrequentSchedule(schedule) {
  if (isRRuleSchedule(schedule)) return isFrequentRRule(schedule);

  const parsed = parseScheduleString(schedule);
  if (!parsed) return false;
  return parsed.type === 'interval_hours' || parsed.type === 'interval_minutes';
}
