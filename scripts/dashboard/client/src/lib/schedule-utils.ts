/**
 * Client-side schedule helpers: the grammar check the editors run before a
 * save, the calendar's occurrences, the list's frequency groups, and the RRULE
 * editor's build/parse/preview.
 *
 * SCHEDULE TIMES ARE LOCAL WALL-CLOCK TIME (root AGENTS.md). The `rrule`
 * library reads every Date as UTC, so every calendar computation here runs on
 * FLOATING dates -- a Date whose UTC fields carry the local wall-clock fields --
 * and converts back with the local Date constructor. Handing rrule real
 * instants drew "daily 7:00 AM" at 3:00am in New York (TASKS-06, LIBA-06).
 *
 * MIRRORS, ON PURPOSE. `parseScheduleText` mirrors
 * `scripts/core/schedule-parser.js#parseScheduleString`, and the floating
 * helpers mirror `scripts/core/rrule-adapter.js` (buildRule, toFloating,
 * fromFloating). The browser cannot import those modules: rrule-adapter does
 * `import rrulePkg from 'rrule'`, a default export the rrule ESM build does not
 * have. `schedule-utils.test.ts` drives both copies with one corpus (its DRIFT
 * block), so a change made to one and not the other fails there.
 */

import { RRule } from 'rrule';
import type { ByWeekday, Options, Weekday } from 'rrule';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function toArray<T>(v: T | T[]): T[] {
  return Array.isArray(v) ? v : [v];
}

function weekdayNum(d: ByWeekday): number {
  return typeof d === 'number' ? d : (d as Weekday).weekday;
}

export function isRRuleSchedule(schedule: string): boolean {
  return schedule.trimStart().startsWith('RRULE:');
}

// -- the scheduler's plain grammar (mirror of core/schedule-parser.js) -------

/** What `parseScheduleString` returns. */
export type ParsedSchedule =
  | { type: 'daily'; hours: number; minutes: number }
  | { type: 'weekly'; day: number; hours: number; minutes: number }
  | { type: 'interval_minutes' | 'interval_hours' | 'interval_days' | 'interval_months'; interval: number }
  | { type: 'rrule'; rrule: string };

const GRAMMAR_DAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};

const BARE_PERIODS: Record<string, ParsedSchedule> = {
  daily: { type: 'daily', hours: 0, minutes: 0 },
  weekly: { type: 'weekly', day: 1, hours: 0, minutes: 0 },
  monthly: { type: 'interval_months', interval: 1 },
  quarterly: { type: 'interval_months', interval: 3 },
};

function toTime(hourStr: string, minuteStr: string | undefined, ampm: string | undefined) {
  let hours = parseInt(hourStr, 10);
  const minutes = minuteStr ? parseInt(minuteStr, 10) : 0;
  if (ampm) {
    const upper = ampm.toUpperCase();
    if (upper === 'PM' && hours !== 12) hours += 12;
    if (upper === 'AM' && hours === 12) hours = 0;
  }
  return { hours, minutes };
}

/** The scheduler's reading of a `Schedule:` string, or null when it cannot read it. */
export function parseScheduleText(schedule: string): ParsedSchedule | null {
  if (!schedule) return null;
  const s = schedule.trim();
  if (isRRuleSchedule(s)) return { type: 'rrule', rrule: s };

  const bare = BARE_PERIODS[s.toLowerCase()];
  if (bare) return { ...bare };

  const daily = s.match(/^daily(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (daily) return { type: 'daily', ...toTime(daily[1], daily[2], daily[3]) };

  const hours = s.match(/^every\s+(\d+)\s+hours?$/i);
  if (hours) return { type: 'interval_hours', interval: parseInt(hours[1], 10) };

  const mins = s.match(/^every\s+(\d+)\s+minutes?$/i);
  if (mins) return { type: 'interval_minutes', interval: parseInt(mins[1], 10) };

  const days = s.match(/^every\s+(\d+)\s+days?$/i);
  if (days) return { type: 'interval_days', interval: parseInt(days[1], 10) };

  const weekly = s.match(/^weekly(?:\s+on)?\s+(\w+)(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (weekly) {
    const day = GRAMMAR_DAYS[weekly[1].toLowerCase()];
    if (day === undefined) return null;
    return { type: 'weekly', day, ...toTime(weekly[2], weekly[3], weekly[4]) };
  }
  return null;
}

/** rrule's options for an RRULE schedule. THROWS with the reason the scheduler could not run it. */
function parseRRuleOptions(rruleString: string): Partial<Options> {
  const opts = RRule.parseString(rruleString.trim());
  if (opts.dtstart) {
    throw new Error('DTSTART is not supported in a Schedule RRULE (times are local wall-clock)');
  }
  if (opts.freq == null || RRule.FREQUENCIES[opts.freq] === undefined) {
    throw new Error('an RRULE schedule needs a FREQ (for example FREQ=WEEKLY)');
  }
  return opts;
}

/**
 * Why the scheduler would file this `Schedule:` value as broken, or null when
 * it reads it. The editors run this BEFORE saving: an unreadable schedule used
 * to save with a success toast and then vanish from the calendar it was edited
 * on (TASKS-04). The unreadable case uses the scheduler's own sentence
 * (`server/lib/scheduler.js`, shown in the List as "Broken schedule").
 */
export function scheduleProblem(schedule: string): string | null {
  const s = schedule.trim();
  if (!s) return 'The schedule is empty.';
  if (/[\r\n]/.test(s)) return 'A schedule is one line.';
  if (isRRuleSchedule(s)) {
    try { parseRRuleOptions(s); } catch (err) {
      return `Unrecognized schedule format: ${err instanceof Error ? err.message : String(err)}`;
    }
    return null;
  }
  return parseScheduleText(s) ? null : `Unrecognized schedule format: "${s}"`;
}

export type ScheduleGroup = 'Every Few Minutes' | 'Hourly' | 'Daily' | 'Weekly' | 'Monthly' | 'Other';

/**
 * The List view's frequency group, read from the schedule's FIELDS. It was a
 * substring test, so an RRULE's `BYMINUTE=0` filed a weekday task under
 * "Every few minutes" (TASKS-22).
 */
export function scheduleGroup(schedule: string): ScheduleGroup {
  const parsed = parseScheduleText(schedule);
  if (!parsed) return 'Other';
  if (parsed.type === 'rrule') {
    let freq: number | undefined;
    try { freq = parseRRuleOptions(parsed.rrule).freq; } catch { return 'Other'; }
    if (freq === RRule.MINUTELY) return 'Every Few Minutes';
    if (freq === RRule.HOURLY) return 'Hourly';
    if (freq === RRule.DAILY) return 'Daily';
    if (freq === RRule.WEEKLY) return 'Weekly';
    if (freq === RRule.MONTHLY) return 'Monthly';
    return 'Other';
  }
  switch (parsed.type) {
    case 'interval_minutes': return 'Every Few Minutes';
    case 'interval_hours': return 'Hourly';
    case 'daily':
    case 'interval_days': return 'Daily';
    case 'weekly': return 'Weekly';
    case 'interval_months': return 'Monthly';
  }
}

// -- floating dates (mirror of core/rrule-adapter.js) ------------------------

const MS_DAY = 24 * 60 * 60 * 1000;
const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Real instant -> floating date carrying the local wall-clock fields. */
function toFloating(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
}

/** Floating date -> the real instant at that local wall-clock time. */
function fromFloating(f: Date): Date {
  return new Date(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate(), f.getUTCHours(), f.getUTCMinutes(), f.getUTCSeconds());
}

/** MINUTELY/HOURLY without BYHOUR: "every N minutes/hours", counted in real elapsed time. */
function isElapsedRule(opts: Partial<Options>): boolean {
  return (opts.freq === RRule.MINUTELY || opts.freq === RRule.HOURLY) && opts.byhour == null;
}

/**
 * The CALENDAR rule (fixed wall-clock slots) a schedule describes, or null for
 * an elapsed-time schedule ("every 2 hours", "every 2 days", "quarterly", an
 * RRULE at MINUTELY/HOURLY without BYHOUR) and for one that does not parse.
 * Elapsed schedules count from the task's LAST RUN, which only the server
 * knows, so its `nextRun` is the one true slot to draw.
 */
function calendarRuleOptions(schedule: string): Partial<Options> | null {
  const parsed = parseScheduleText(schedule);
  if (!parsed) return null;
  if (parsed.type === 'daily') {
    return { freq: RRule.DAILY, byhour: parsed.hours, byminute: parsed.minutes };
  }
  if (parsed.type === 'weekly') {
    return RRule.parseString(`RRULE:FREQ=WEEKLY;BYDAY=${RRULE_DAYS[parsed.day]};BYHOUR=${parsed.hours};BYMINUTE=${parsed.minutes}`);
  }
  if (parsed.type !== 'rrule') return null;
  let opts: Partial<Options>;
  try { opts = parseRRuleOptions(parsed.rrule); } catch { return null; }
  return isElapsedRule(opts) ? null : opts;
}

/** The rule anchored at local midnight of `anchor`'s day, in floating form (as the server builds it). */
function floatingRule(opts: Partial<Options>, anchor: Date): RRule {
  const f = toFloating(anchor);
  const dtstart = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()));
  const until = opts.until ? toFloating(opts.until) : opts.until;
  return new RRule({ ...opts, dtstart, until });
}

/**
 * Every wall-clock slot of `schedule` between `start` and `end` (real instants,
 * inclusive). An elapsed-time or unreadable schedule yields none: the caller
 * draws the server's `nextRun` for the first and the List flags the second.
 */
export function generateOccurrences(schedule: string, start: Date, end: Date): Date[] {
  const opts = calendarRuleOptions(schedule);
  if (!opts) return [];
  const rule = floatingRule(opts, start);
  const upper = new Date(toFloating(end).getTime() + MS_DAY);
  const seen = new Set<number>();
  const out: Date[] = [];
  for (const f of rule.between(rule.options.dtstart, upper, true)) {
    const instant = fromFloating(f);
    const t = instant.getTime();
    if (t < start.getTime() || t > end.getTime() || seen.has(t)) continue;
    seen.add(t);
    out.push(instant);
  }
  return out;
}

function formatTime(hour: number, minute: number): string {
  const h = hour % 12 || 12;
  const ampm = hour >= 12 ? 'PM' : 'AM';
  const m = String(minute).padStart(2, '0');
  return `${h}:${m} ${ampm}`;
}

/**
 * Generate a human-readable summary for an RRULE string. A mirror of
 * scripts/core/rrule-adapter.js#rruleToHumanLabel, pinned to it by the label
 * DRIFT block in schedule-utils.test.ts.
 */
export function rruleToHumanLabel(rruleString: string): string {
  const rule = RRule.fromString(rruleString.trim());
  const opts = rule.origOptions;
  const freq = opts.freq;
  const interval = opts.interval || 1;
  const hour = opts.byhour != null ? (Array.isArray(opts.byhour) ? opts.byhour[0] : opts.byhour) : null;
  const minute = opts.byminute != null ? (Array.isArray(opts.byminute) ? opts.byminute[0] : opts.byminute) : 0;
  const timeStr = hour != null ? formatTime(hour, minute) : '';

  if (freq === RRule.MINUTELY) return interval === 1 ? 'Every minute' : `Every ${interval} minutes`;
  if (freq === RRule.HOURLY) return interval === 1 ? 'Every hour' : `Every ${interval} hours`;

  if (freq === RRule.DAILY) {
    const base = interval === 1 ? 'Daily' : `Every ${interval} days`;
    return timeStr ? `${base} at ${timeStr}` : base;
  }

  if (freq === RRule.WEEKLY) {
    const byDay = opts.byweekday;
    // Monday-Friday reads "Weekdays", all seven "Daily" (HOME-09), when every week.
    if (byDay && interval === 1) {
      const set = new Set(toArray(byDay).map(weekdayNum));
      const plain = set.size === 7 ? 'Daily'
        : set.size === 5 && [0, 1, 2, 3, 4].every(d => set.has(d)) ? 'Weekdays' : null;
      if (plain) return timeStr ? `${plain} at ${timeStr}` : plain;
    }
    let dayStr = '';
    if (byDay) {
      const days = toArray(byDay);
      if (days.length > 0) {
        const names = days.map(d => DAY_NAMES[(weekdayNum(d) + 1) % 7]);
        dayStr = ` on ${names.join(', ')}`;
      }
    }
    const base = interval === 1 ? 'Weekly' : `Every ${interval} weeks`;
    return timeStr ? `${base}${dayStr} at ${timeStr}` : `${base}${dayStr}`;
  }

  if (freq === RRule.MONTHLY) {
    const base = interval === 1 ? 'Monthly' : `Every ${interval} months`;
    const byDay = opts.byweekday;
    const bySetPos = opts.bysetpos;
    if (byDay && bySetPos) {
      const days = toArray(byDay);
      const positions = toArray(bySetPos);
      if (days.length > 0 && positions.length > 0) {
        const ordinals = ['', 'first', 'second', 'third', 'fourth', 'last'];
        const pos = positions[0];
        const ord = pos === -1 ? 'last' : (ordinals[pos] || `${pos}th`);
        const dayName = DAY_NAMES[(weekdayNum(days[0]) + 1) % 7];
        return timeStr ? `${base}, ${ord} ${dayName} at ${timeStr}` : `${base}, ${ord} ${dayName}`;
      }
    }
    const byMonthDay = opts.bymonthday;
    if (byMonthDay) {
      const day = Array.isArray(byMonthDay) ? byMonthDay[0] : byMonthDay;
      return timeStr ? `${base}, day ${day} at ${timeStr}` : `${base}, day ${day}`;
    }
    return timeStr ? `${base} at ${timeStr}` : base;
  }

  if (freq === RRule.YEARLY) return interval === 1 ? 'Yearly' : `Every ${interval} years`;

  try { return rule.toText(); } catch { return rruleString.replace('RRULE:', ''); }
}

/**
 * Build an RRULE string from editor state.
 */
export function buildRRuleFromEditor(params: {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  byDay?: number[];      // 0=MO, 1=TU, ..., 6=SU (rrule weekday indices)
  bySetPos?: number;     // 1-4 or -1
  byMonthDay?: number;   // 1-31
  hour: number;
  minute: number;
  until?: string;        // ISO date
  count?: number;
}): string {
  const parts = [`FREQ=${params.freq}`];

  if (params.interval > 1) parts.push(`INTERVAL=${params.interval}`);

  if (params.byDay && params.byDay.length > 0) {
    const dayMap = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
    parts.push(`BYDAY=${params.byDay.map(d => dayMap[d]).join(',')}`);
  }

  if (params.bySetPos != null) parts.push(`BYSETPOS=${params.bySetPos}`);
  if (params.byMonthDay != null) parts.push(`BYMONTHDAY=${params.byMonthDay}`);

  parts.push(`BYHOUR=${params.hour}`);
  parts.push(`BYMINUTE=${params.minute}`);

  if (params.until) parts.push(`UNTIL=${params.until.replace(/[-:]/g, '').split('.')[0]}Z`);
  if (params.count) parts.push(`COUNT=${params.count}`);

  return `RRULE:${parts.join(';')}`;
}

/**
 * Parse an RRULE string back into editor-friendly state.
 */
export function parseRRuleForEditor(rruleString: string): {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  byDay: number[];
  bySetPos?: number;
  byMonthDay?: number;
  hour: number;
  minute: number;
  until?: string;
  count?: number;
} {
  const rule = RRule.fromString(rruleString.trim());
  const opts = rule.origOptions;

  const freqMap: Record<number, 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'> = {
    [RRule.DAILY]: 'DAILY',
    [RRule.WEEKLY]: 'WEEKLY',
    [RRule.MONTHLY]: 'MONTHLY',
    [RRule.YEARLY]: 'YEARLY',
  };

  const freq = freqMap[opts.freq ?? RRule.WEEKLY] || 'WEEKLY';
  const interval = opts.interval || 1;
  const hour = opts.byhour != null ? (Array.isArray(opts.byhour) ? opts.byhour[0] : opts.byhour) : 9;
  const minute = opts.byminute != null ? (Array.isArray(opts.byminute) ? opts.byminute[0] : opts.byminute) : 0;

  const byDay: number[] = [];
  if (opts.byweekday) {
    for (const d of toArray(opts.byweekday)) {
      byDay.push(weekdayNum(d)); // rrule: MO=0, TU=1, ..., SU=6
    }
  }

  const bySetPos = opts.bysetpos ? (Array.isArray(opts.bysetpos) ? opts.bysetpos[0] : opts.bysetpos) : undefined;
  const byMonthDay = opts.bymonthday ? (Array.isArray(opts.bymonthday) ? opts.bymonthday[0] : opts.bymonthday) : undefined;

  const until = opts.until ? opts.until.toISOString().split('T')[0] : undefined;
  const count = opts.count || undefined;

  return { freq, interval, byDay, bySetPos, byMonthDay, hour, minute, until, count };
}

/**
 * The next `count` slots of an RRULE after now, for the RRULE editor's
 * preview. Same floating-date path as the calendar and the server's
 * `computeNextRunRRule`, so "at 9:00 AM" previews 9:00 AM dates.
 */
export function getNextOccurrences(rruleString: string, count: number = 3): Date[] {
  const opts = parseRRuleOptions(rruleString);
  const now = new Date();
  if (isElapsedRule(opts)) {
    const rule = new RRule({ ...opts, dtstart: new Date(Math.floor(now.getTime() / 1000) * 1000) });
    const results: Date[] = [];
    let cursor = now;
    while (results.length < count) {
      const next = rule.after(cursor, false);
      if (!next) break;
      results.push(next);
      cursor = next;
    }
    return results;
  }
  const rule = floatingRule(opts, now);
  const results: Date[] = [];
  let cursor = rule.options.dtstart;
  let inclusive = true;
  while (results.length < count) {
    const f = rule.after(cursor, inclusive);
    if (!f) break;
    const instant = fromFloating(f);
    if (instant.getTime() > now.getTime()) results.push(instant);
    cursor = f;
    inclusive = false;
  }
  return results;
}
