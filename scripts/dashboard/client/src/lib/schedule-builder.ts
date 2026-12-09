/**
 * Build and read the `Schedule:` strings the scheduler understands.
 *
 * The grammar is `scripts/core/schedule-parser.js` (plain phrases) and
 * `rrule-adapter.js` (RFC 5545). This file writes a SUBSET of it -- exactly the
 * five shapes the When panel offers -- and reads that subset back, so an
 * existing task opens in the form it would have been built with. Anything else
 * (`quarterly`, `every 2 days`, an RRULE with COUNT ...) parses to `null` and
 * the panel keeps the string as written instead of rewriting it.
 *
 * BUILD IS STRICT. A `Schedule:` the scheduler cannot read is not refused
 * anywhere its author can see -- the job is filed `broken` and sits in the list
 * looking scheduled (schedule-parser.js header, 8 such tasks measured on
 * 2026-08-20). So `buildSchedule` THROWS on a value outside the ranges below and
 * `validateSchedule` says why, rather than clamping to something plausible.
 * The test drives every string this file writes through the real
 * `parseScheduleString` / `scheduleToCron` / `computeNextRun`.
 */

/** Sunday = 0, the numbering `schedule-parser.js` uses. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type ScheduleSpec =
  | { kind: 'minutes'; every: number }
  | { kind: 'hours'; every: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; day: Weekday; hour: number; minute: number }
  /** The Nth (and optionally the Mth) `day` of every month: 1..4 each, at most two. */
  | { kind: 'monthly-nth'; nths: number[]; day: Weekday; hour: number; minute: number };

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

export const MAX_MINUTES_EVERY = 59;
export const MAX_HOURS_EVERY = 23;
export const ORDINALS: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th' };

const isInt = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

/** Why a spec cannot be built, or `null` when it can. */
export function validateSchedule(spec: ScheduleSpec): string | null {
  switch (spec.kind) {
    case 'minutes':
      return isInt(spec.every, 1, MAX_MINUTES_EVERY) ? null : `Minutes must be a whole number from 1 to ${MAX_MINUTES_EVERY}.`;
    case 'hours':
      return isInt(spec.every, 1, MAX_HOURS_EVERY) ? null : `Hours must be a whole number from 1 to ${MAX_HOURS_EVERY}.`;
    case 'daily':
      return timeProblem(spec.hour, spec.minute);
    case 'weekly':
      return isInt(spec.day, 0, 6) ? timeProblem(spec.hour, spec.minute) : 'Pick a day of the week.';
    case 'monthly-nth': {
      if (!isInt(spec.day, 0, 6)) return 'Pick a day of the week.';
      if (spec.nths.length < 1 || spec.nths.length > 2) return 'Pick one or two occurrences (for example the 2nd and 4th).';
      if (!spec.nths.every((n) => isInt(n, 1, 4))) return 'An occurrence must be the 1st, 2nd, 3rd or 4th (a 5th does not exist every month).';
      if (new Set(spec.nths).size !== spec.nths.length) return 'The two occurrences must differ.';
      return timeProblem(spec.hour, spec.minute);
    }
  }
}

function timeProblem(hour: number, minute: number): string | null {
  if (!isInt(hour, 0, 23)) return 'Hour must be a whole number from 0 to 23.';
  if (!isInt(minute, 0, 59)) return 'Minute must be a whole number from 0 to 59.';
  return null;
}

/** `7:05 AM`, `12:00 PM`, `12:30 AM` -- the twelve-hour form the phrase grammar reads. */
export function formatTime12(hour: number, minute: number): string {
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}:${String(minute).padStart(2, '0')} ${suffix}`;
}

/** The string for a spec. THROWS (with `validateSchedule`'s sentence) on an out-of-range value. */
export function buildSchedule(spec: ScheduleSpec): string {
  const problem = validateSchedule(spec);
  if (problem) throw new Error(problem);
  switch (spec.kind) {
    case 'minutes': return `every ${spec.every} minute${spec.every === 1 ? '' : 's'}`;
    case 'hours': return `every ${spec.every} hour${spec.every === 1 ? '' : 's'}`;
    case 'daily': return `daily ${formatTime12(spec.hour, spec.minute)}`;
    case 'weekly': return `weekly ${WEEKDAY_NAMES[spec.day]} ${formatTime12(spec.hour, spec.minute)}`;
    case 'monthly-nth': {
      const code = RRULE_DAYS[spec.day];
      const byday = [...spec.nths].sort((a, b) => a - b).map((n) => `${n}${code}`).join(',');
      return `RRULE:FREQ=MONTHLY;BYDAY=${byday};BYHOUR=${spec.hour};BYMINUTE=${spec.minute}`;
    }
  }
}

/** A short sentence for a spec, for the task row: `2nd and 4th Saturday at 7:00 AM`. */
export function describeSchedule(spec: ScheduleSpec): string {
  switch (spec.kind) {
    case 'minutes': return `every ${spec.every} minute${spec.every === 1 ? '' : 's'}`;
    case 'hours': return `every ${spec.every} hour${spec.every === 1 ? '' : 's'}`;
    case 'daily': return `every day at ${formatTime12(spec.hour, spec.minute)}`;
    case 'weekly': return `every ${WEEKDAY_NAMES[spec.day]} at ${formatTime12(spec.hour, spec.minute)}`;
    case 'monthly-nth': {
      const nths = [...spec.nths].sort((a, b) => a - b).map((n) => ORDINALS[n] ?? String(n)).join(' and ');
      return `the ${nths} ${WEEKDAY_NAMES[spec.day]} of the month at ${formatTime12(spec.hour, spec.minute)}`;
    }
  }
}

const DAY_LOOKUP: Record<string, Weekday> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};

/** `H[:MM] [AM|PM]` -> hour and minute, or null when out of range (`13:00 PM`, `0 AM`, `9:75`). */
function readTime(hourStr: string, minuteStr: string | undefined, ampm: string | undefined): { hour: number; minute: number } | null {
  let hour = parseInt(hourStr, 10);
  const minute = minuteStr ? parseInt(minuteStr, 10) : 0;
  if (minute > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    const pm = ampm.toUpperCase() === 'PM';
    if (pm && hour !== 12) hour += 12;
    if (!pm && hour === 12) hour = 0;
  } else if (hour > 23) return null;
  return { hour, minute };
}

const TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?`;

/**
 * Read a `Schedule:` string back into a spec, or `null` when it is outside the
 * subset the builder writes. `null` is "keep it as written", never "invalid":
 * `quarterly` is a good schedule that the form has no fields for.
 */
export function parseSchedule(input: string): ScheduleSpec | null {
  const s = input.trim();
  if (s === '') return null;
  if (/^RRULE:/i.test(s)) return parseRRule(s);

  const lower = s.toLowerCase();
  // A bare period is the start of that period (schedule-parser.js BARE_PERIODS).
  if (lower === 'daily') return { kind: 'daily', hour: 0, minute: 0 };
  if (lower === 'weekly') return { kind: 'weekly', day: 1, hour: 0, minute: 0 };

  const every = s.match(/^every\s+(\d+)\s+(minutes?|hours?)$/i);
  if (every) {
    const spec: ScheduleSpec = every[2].toLowerCase().startsWith('m')
      ? { kind: 'minutes', every: parseInt(every[1], 10) }
      : { kind: 'hours', every: parseInt(every[1], 10) };
    return validateSchedule(spec) === null ? spec : null;
  }

  const daily = s.match(new RegExp(`^daily(?:\\s+at)?\\s+${TIME}$`, 'i'));
  if (daily) {
    const t = readTime(daily[1], daily[2], daily[3]);
    return t ? { kind: 'daily', ...t } : null;
  }

  const weekly = s.match(new RegExp(`^weekly(?:\\s+on)?\\s+(\\w+)(?:\\s+at)?\\s+${TIME}$`, 'i'));
  if (weekly) {
    const day = DAY_LOOKUP[weekly[1].toLowerCase()];
    const t = readTime(weekly[2], weekly[3], weekly[4]);
    return day !== undefined && t ? { kind: 'weekly', day, ...t } : null;
  }
  return null;
}

/** Keys each RRULE shape may carry. Anything else (COUNT, UNTIL, BYSETPOS, WKST ...) is not the builder's. */
const RRULE_KEYS: Record<string, readonly string[]> = {
  MINUTELY: ['FREQ', 'INTERVAL'],
  HOURLY: ['FREQ', 'INTERVAL', 'BYMINUTE'],
  DAILY: ['FREQ', 'BYHOUR', 'BYMINUTE'],
  WEEKLY: ['FREQ', 'BYDAY', 'BYHOUR', 'BYMINUTE'],
  MONTHLY: ['FREQ', 'BYDAY', 'BYHOUR', 'BYMINUTE'],
};

function parseRRule(s: string): ScheduleSpec | null {
  const parts = new Map<string, string>();
  for (const piece of s.replace(/^RRULE:/i, '').split(';')) {
    if (piece === '') continue;
    const eq = piece.indexOf('=');
    if (eq < 1) return null;
    const key = piece.slice(0, eq).toUpperCase();
    if (parts.has(key)) return null;
    parts.set(key, piece.slice(eq + 1).toUpperCase());
  }
  const freq = parts.get('FREQ');
  const allowed = freq ? RRULE_KEYS[freq] : undefined;
  if (!freq || !allowed || [...parts.keys()].some((k) => !allowed.includes(k))) return null;

  const int = (key: string, fallback: number): number | null => {
    const v = parts.get(key);
    if (v === undefined) return fallback;
    return /^\d+$/.test(v) ? parseInt(v, 10) : null;
  };
  const minute = int('BYMINUTE', 0);
  if (minute === null) return null;

  if (freq === 'MINUTELY' || freq === 'HOURLY') {
    // The builder's hour rule has no minute field, so a rule with one is not its own.
    if (freq === 'HOURLY' && minute !== 0) return null;
    const interval = int('INTERVAL', 1);
    if (interval === null) return null;
    const spec: ScheduleSpec = freq === 'MINUTELY' ? { kind: 'minutes', every: interval } : { kind: 'hours', every: interval };
    return validateSchedule(spec) === null ? spec : null;
  }

  const hour = parts.has('BYHOUR') ? int('BYHOUR', 0) : null;
  if (hour === null || timeProblem(hour, minute)) return null;

  if (freq === 'DAILY') return { kind: 'daily', hour, minute };

  const byday = parts.get('BYDAY');
  if (!byday) return null;
  const entries = byday.split(',').map((e) => e.match(/^(\d?)(SU|MO|TU|WE|TH|FR|SA)$/));
  if (entries.some((m) => m === null)) return null;
  const days = new Set(entries.map((m) => m![2]));
  if (days.size !== 1) return null;
  const day = RRULE_DAYS.indexOf([...days][0] as (typeof RRULE_DAYS)[number]) as Weekday;

  if (freq === 'WEEKLY') {
    return entries.length === 1 && entries[0]![1] === '' ? { kind: 'weekly', day, hour, minute } : null;
  }
  // MONTHLY: every entry needs its ordinal.
  if (entries.some((m) => m![1] === '')) return null;
  const spec: ScheduleSpec = { kind: 'monthly-nth', nths: entries.map((m) => parseInt(m![1], 10)).sort((a, b) => a - b), day, hour, minute };
  return validateSchedule(spec) === null ? spec : null;
}
