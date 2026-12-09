/**
 * RRULE adapter -- shared module for RRULE <-> cron conversion and occurrence computation.
 *
 * Supports:
 *   - Detecting RRULE-format schedule strings
 *   - Converting simple RRULEs to cron expressions
 *   - Converting legacy schedule strings to RRULE
 *   - Computing next run and occurrence ranges via rrule library
 *   - Generating human-readable labels
 */

import rrulePkg from 'rrule';
/** @type {any} */
const { RRule } = rrulePkg;

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LEGACY_DAY_NAMES = {
  sun: 'SU', sunday: 'SU',
  mon: 'MO', monday: 'MO',
  tue: 'TU', tuesday: 'TU',
  wed: 'WE', wednesday: 'WE',
  thu: 'TH', thursday: 'TH',
  fri: 'FR', friday: 'FR',
  sat: 'SA', saturday: 'SA',
};

/**
 * Returns true if the schedule string is an RRULE format.
 * @param {string} schedule
 * @returns {boolean}
 */
export function isRRuleSchedule(schedule) {
  return typeof schedule === 'string' && schedule.trimStart().startsWith('RRULE:');
}

/**
 * Parse an RRULE string into an RRule instance.
 * @param {string} rruleString - e.g. "RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0"
 * @returns {RRule}
 */
function parseRRule(rruleString) {
  const str = rruleString.trim();
  return RRule.fromString(str);
}

/**
 * Convert a simple RRULE to a cron expression.
 * Returns null for complex patterns (BYSETPOS, COUNT, UNTIL, MONTHLY with BYDAY, etc.)
 *
 * @param {string} rruleString
 * @returns {string | null}
 */
export function rruleToCron(rruleString) {
  const rule = parseRRule(rruleString);
  const opts = rule.origOptions;

  // Reject patterns cron can't express
  if (opts.bysetpos || opts.count || opts.until) return null;

  const freq = opts.freq;
  const minute = opts.byminute != null ? (Array.isArray(opts.byminute) ? opts.byminute[0] : opts.byminute) : 0;
  const hour = opts.byhour != null ? (Array.isArray(opts.byhour) ? opts.byhour[0] : opts.byhour) : 0;
  const interval = opts.interval || 1;

  // MINUTELY
  if (freq === RRule.MINUTELY) {
    return `*/${interval} * * * *`;
  }

  // HOURLY
  if (freq === RRule.HOURLY) {
    return `${minute} */${interval} * * *`;
  }

  // DAILY
  if (freq === RRule.DAILY) {
    if (interval === 1) {
      return `${minute} ${hour} * * *`;
    }
    // cron can't express "every N days" cleanly
    return null;
  }

  // WEEKLY
  if (freq === RRule.WEEKLY) {
    if (interval !== 1) return null; // cron can't do "every 2 weeks"
    const byDay = opts.byweekday;
    if (byDay && byDay.length > 0) {
      const cronDays = byDay.map(d => {
        const wd = typeof d === 'number' ? d : d.weekday;
        // rrule weekdays: MO=0..SU=6, cron: SU=0..SA=6
        return (wd + 1) % 7;
      });
      return `${minute} ${hour} * * ${cronDays.join(',')}`;
    }
    return `${minute} ${hour} * * *`;
  }

  // MONTHLY / YEARLY -- too complex for cron in general
  return null;
}

/**
 * Convert a legacy schedule string to an RRULE string.
 *
 * @param {string} legacySchedule - e.g. "daily 9:00 AM", "every 5 hours", "weekly Monday 9:00"
 * @returns {string | null} - RRULE string or null if unrecognized
 */
export function legacyToRRule(legacySchedule) {
  if (!legacySchedule) return null;
  const s = legacySchedule.trim();

  // "daily HH:MM" or "daily HH:MM AM/PM"
  const dailyMatch = s.match(/^daily\s+(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (dailyMatch) {
    let hours = parseInt(dailyMatch[1], 10);
    const minutes = parseInt(dailyMatch[2], 10);
    const ampm = dailyMatch[3];
    if (ampm) {
      if (ampm.toUpperCase() === 'PM' && hours !== 12) hours += 12;
      if (ampm.toUpperCase() === 'AM' && hours === 12) hours = 0;
    }
    return `RRULE:FREQ=DAILY;BYHOUR=${hours};BYMINUTE=${minutes}`;
  }

  // "every N hours"
  const hoursMatch = s.match(/^every\s+(\d+)\s+hours?$/i);
  if (hoursMatch) {
    const interval = parseInt(hoursMatch[1], 10);
    return `RRULE:FREQ=HOURLY;INTERVAL=${interval}`;
  }

  // "every N minutes"
  const minsMatch = s.match(/^every\s+(\d+)\s+minutes?$/i);
  if (minsMatch) {
    const interval = parseInt(minsMatch[1], 10);
    return `RRULE:FREQ=MINUTELY;INTERVAL=${interval}`;
  }

  // "weekly DAY HH:MM"
  const weeklyMatch = s.match(/^weekly\s+(\w+)\s+(\d{1,2}):(\d{2})$/i);
  if (weeklyMatch) {
    const dayKey = weeklyMatch[1].toLowerCase();
    const rruleDay = LEGACY_DAY_NAMES[dayKey];
    if (!rruleDay) return null;
    const hours = parseInt(weeklyMatch[2], 10);
    const minutes = parseInt(weeklyMatch[3], 10);
    return `RRULE:FREQ=WEEKLY;BYDAY=${rruleDay};BYHOUR=${hours};BYMINUTE=${minutes}`;
  }

  return null;
}

// -- time zone handling --------------------------------------------------
//
// The `rrule` library reads every Date as UTC. Handed real instants, BYHOUR=9
// fires at 09:00Z (05:00 EDT) while the plain grammar ("daily 9:00 AM") and the
// cron path (rruleToCron -> croner, no tz option) both mean 09:00 LOCAL. So a
// calendar RRULE runs on FLOATING dates: a Date whose UTC fields carry the local
// wall-clock fields (the rrule README's "floating" convention), converted back to
// a real instant with the local-time Date constructor.
//
// MINUTELY/HOURLY rules without BYHOUR are elapsed-time schedules ("every 2
// hours"); wall-clock arithmetic would stretch or shrink them across DST, so
// they run on real instants and BYMINUTE aligns to UTC minute ticks.
//
// DST: a wall-clock time that does not exist (02:30 on spring-forward day)
// resolves the way the Date constructor and the plain grammar's setHours do,
// i.e. to 03:30 that day. A time that occurs twice (01:30 on fall-back day)
// resolves to its first occurrence, and because results are filtered to
// instants strictly after `after`, it fires once.

const MS_DAY = 24 * 60 * 60 * 1000;

/** Real instant -> floating date carrying the local wall-clock fields. */
function toFloating(d) {
  return new Date(Date.UTC(
    d.getFullYear(), d.getMonth(), d.getDate(),
    d.getHours(), d.getMinutes(), d.getSeconds(),
  ));
}

/** Floating date -> the real instant at that local wall-clock time. */
function fromFloating(f) {
  return new Date(
    f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate(),
    f.getUTCHours(), f.getUTCMinutes(), f.getUTCSeconds(),
  );
}

/** Parse to rrule options. DTSTART is refused: its zone would be ambiguous. */
function parseOptions(rruleString) {
  const opts = RRule.parseString(rruleString.trim());
  if (opts.dtstart) {
    throw new Error(`DTSTART is not supported in a Schedule RRULE (times are local wall-clock): ${rruleString}`);
  }
  return opts;
}

/** True for "every N minutes/hours" rules, which run on elapsed real time. */
function isElapsedRule(opts) {
  return (opts.freq === RRule.MINUTELY || opts.freq === RRule.HOURLY) && opts.byhour == null;
}

/**
 * Build the rule for a query anchored at `anchor` (a real instant).
 * Elapsed rules start at `anchor`. Calendar rules start at local midnight of
 * `anchor`'s day, in floating form, so that BYHOUR/BYMINUTE default to 00
 * rather than to whenever the rule happened to be parsed, and so today's slots
 * (including one a DST gap shifted past `anchor`) are still generated.
 */
function buildRule(opts, anchor) {
  if (isElapsedRule(opts)) {
    return { rule: new RRule({ ...opts, dtstart: new Date(Math.floor(anchor.getTime() / 1000) * 1000) }), floating: false };
  }
  const f = toFloating(anchor);
  const dtstart = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()));
  const until = opts.until ? toFloating(opts.until) : opts.until;
  return { rule: new RRule({ ...opts, dtstart, until }), floating: true };
}

/**
 * Compute the next occurrence of an RRULE after a given date.
 * BYHOUR/BYMINUTE are local wall-clock time in the process time zone.
 *
 * @param {string} rruleString
 * @param {Date} [after] - defaults to now
 * @returns {string | undefined} - ISO string of next occurrence (a real instant)
 */
export function computeNextRunRRule(rruleString, after) {
  const afterDate = after || new Date();
  const { rule, floating } = buildRule(parseOptions(rruleString), afterDate);
  if (!floating) {
    const next = rule.after(afterDate, false);
    return next ? next.toISOString() : undefined;
  }
  let cursor = rule.options.dtstart;
  let inclusive = true;
  for (;;) {
    const f = rule.after(cursor, inclusive);
    if (!f) return undefined;
    const instant = fromFloating(f);
    if (instant.getTime() > afterDate.getTime()) return instant.toISOString();
    cursor = f;
    inclusive = false;
  }
}

/**
 * Get all occurrences of an RRULE between start and end (real instants,
 * inclusive). BYHOUR/BYMINUTE are local wall-clock time.
 *
 * @param {string} rruleString
 * @param {Date} start
 * @param {Date} end
 * @returns {Date[]}
 */
export function getOccurrencesInRange(rruleString, start, end) {
  const { rule, floating } = buildRule(parseOptions(rruleString), start);
  if (!floating) return rule.between(start, end, true);
  const upper = new Date(toFloating(end).getTime() + MS_DAY);
  const seen = new Set();
  const out = [];
  for (const f of rule.between(rule.options.dtstart, upper, true)) {
    const instant = fromFloating(f);
    const t = instant.getTime();
    if (t < start.getTime() || t > end.getTime() || seen.has(t)) continue;
    seen.add(t);
    out.push(instant);
  }
  return out;
}

/**
 * Generate a human-readable label for an RRULE string.
 *
 * @param {string} rruleString
 * @returns {string}
 */
export function rruleToHumanLabel(rruleString) {
  const rule = parseRRule(rruleString);
  const opts = rule.origOptions;
  const freq = opts.freq;
  const interval = opts.interval || 1;
  const hour = opts.byhour != null ? (Array.isArray(opts.byhour) ? opts.byhour[0] : opts.byhour) : null;
  const minute = opts.byminute != null ? (Array.isArray(opts.byminute) ? opts.byminute[0] : opts.byminute) : 0;

  const timeStr = hour != null ? formatTime(hour, minute) : '';

  if (freq === RRule.MINUTELY) {
    return interval === 1 ? 'Every minute' : `Every ${interval} minutes`;
  }
  if (freq === RRule.HOURLY) {
    return interval === 1 ? 'Every hour' : `Every ${interval} hours`;
  }
  if (freq === RRule.DAILY) {
    const base = interval === 1 ? 'Daily' : `Every ${interval} days`;
    return timeStr ? `${base} at ${timeStr}` : base;
  }
  if (freq === RRule.WEEKLY) {
    const byDay = opts.byweekday;
    // Monday-Friday reads "Weekdays", all seven "Daily" (HOME-09), when every
    // week. Same rule as the client mirror, lib/schedule-utils.ts.
    if (byDay && byDay.length > 0 && interval === 1) {
      const set = new Set(byDay.map(d => (typeof d === 'number' ? d : d.weekday)));
      const plain = set.size === 7 ? 'Daily'
        : set.size === 5 && [0, 1, 2, 3, 4].every(d => set.has(d)) ? 'Weekdays' : null;
      if (plain) return timeStr ? `${plain} at ${timeStr}` : plain;
    }
    let dayStr = '';
    if (byDay && byDay.length > 0) {
      const names = byDay.map(d => {
        const wd = typeof d === 'number' ? d : d.weekday;
        return DAY_NAMES[(wd + 1) % 7];
      });
      dayStr = ` on ${names.join(', ')}`;
    }
    const base = interval === 1 ? 'Weekly' : `Every ${interval} weeks`;
    return timeStr ? `${base}${dayStr} at ${timeStr}` : `${base}${dayStr}`;
  }
  if (freq === RRule.MONTHLY) {
    const base = interval === 1 ? 'Monthly' : `Every ${interval} months`;
    const byDay = opts.byweekday;
    const bySetPos = opts.bysetpos;
    if (byDay && byDay.length > 0 && bySetPos) {
      const ordinals = ['', 'first', 'second', 'third', 'fourth', 'last'];
      const pos = Array.isArray(bySetPos) ? bySetPos[0] : bySetPos;
      const ord = pos === -1 ? 'last' : (ordinals[pos] || `${pos}th`);
      const wd = typeof byDay[0] === 'number' ? byDay[0] : byDay[0].weekday;
      const dayName = DAY_NAMES[(wd + 1) % 7];
      return timeStr ? `${base}, ${ord} ${dayName} at ${timeStr}` : `${base}, ${ord} ${dayName}`;
    }
    const byMonthDay = opts.bymonthday;
    if (byMonthDay) {
      const day = Array.isArray(byMonthDay) ? byMonthDay[0] : byMonthDay;
      return timeStr ? `${base}, day ${day} at ${timeStr}` : `${base}, day ${day}`;
    }
    return timeStr ? `${base} at ${timeStr}` : base;
  }
  if (freq === RRule.YEARLY) {
    return interval === 1 ? 'Yearly' : `Every ${interval} years`;
  }

  // Fallback: use rrule's built-in text
  try {
    return rule.toText();
  } catch {
    return rruleString.replace('RRULE:', '');
  }
}

/**
 * Estimate interval in ms from RRULE frequency.
 *
 * @param {string} rruleString
 * @returns {number | null}
 */
export function rruleToInterval(rruleString) {
  const rule = parseRRule(rruleString);
  const opts = rule.origOptions;
  const freq = opts.freq;
  const interval = opts.interval || 1;

  const MS_MIN = 60 * 1000;
  const MS_HOUR = 60 * MS_MIN;
  const MS_DAY = 24 * MS_HOUR;

  switch (freq) {
    case RRule.MINUTELY: return interval * MS_MIN;
    case RRule.HOURLY: return interval * MS_HOUR;
    case RRule.DAILY: return interval * MS_DAY;
    case RRule.WEEKLY: return interval * 7 * MS_DAY;
    case RRule.MONTHLY: return interval * 30 * MS_DAY;
    case RRule.YEARLY: return interval * 365 * MS_DAY;
    default: return null;
  }
}

/**
 * Check if an RRULE represents a frequent schedule (minutely/hourly).
 *
 * @param {string} rruleString
 * @returns {boolean}
 */
export function isFrequentRRule(rruleString) {
  const rule = parseRRule(rruleString);
  const freq = rule.origOptions.freq;
  return freq === RRule.MINUTELY || freq === RRule.HOURLY;
}

// -- internal helpers --

function formatTime(hour, minute) {
  const h = hour % 12 || 12;
  const ampm = hour >= 12 ? 'PM' : 'AM';
  const m = String(minute).padStart(2, '0');
  return `${h}:${m} ${ampm}`;
}
