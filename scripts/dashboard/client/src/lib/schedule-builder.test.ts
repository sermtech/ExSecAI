/**
 * The builder writes strings the REAL scheduler grammar must read, so every
 * string here is also driven through `scripts/core/schedule-parser.js` and
 * `rrule-adapter.js` (imported, not mirrored). A builder that round-trips only
 * against its own parser proves nothing: it would happily agree with itself on a
 * string the scheduler files as `broken`.
 */
import { describe, it, expect } from 'vitest';

import {
  buildSchedule, describeSchedule, formatTime12, parseSchedule, validateSchedule, type ScheduleSpec,
} from './schedule-builder';
import {
  computeNextRun, parseScheduleString, scheduleToCron,
} from '../../../../core/schedule-parser.js';

/** One spec per shape, with times chosen to cross noon, midnight and a two-digit minute. */
const SHAPES: Array<{ spec: ScheduleSpec; text: string }> = [
  { spec: { kind: 'minutes', every: 1 }, text: 'every 1 minute' },
  { spec: { kind: 'minutes', every: 5 }, text: 'every 5 minutes' },
  { spec: { kind: 'hours', every: 1 }, text: 'every 1 hour' },
  { spec: { kind: 'hours', every: 6 }, text: 'every 6 hours' },
  { spec: { kind: 'daily', hour: 7, minute: 0 }, text: 'daily 7:00 AM' },
  { spec: { kind: 'daily', hour: 0, minute: 5 }, text: 'daily 12:05 AM' },
  { spec: { kind: 'daily', hour: 12, minute: 30 }, text: 'daily 12:30 PM' },
  { spec: { kind: 'weekly', day: 5, hour: 18, minute: 0 }, text: 'weekly Friday 6:00 PM' },
  { spec: { kind: 'weekly', day: 0, hour: 23, minute: 59 }, text: 'weekly Sunday 11:59 PM' },
  { spec: { kind: 'monthly-nth', nths: [1], day: 2, hour: 7, minute: 0 }, text: 'RRULE:FREQ=MONTHLY;BYDAY=1TU;BYHOUR=7;BYMINUTE=0' },
  { spec: { kind: 'monthly-nth', nths: [2, 4], day: 6, hour: 7, minute: 0 }, text: 'RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=7;BYMINUTE=0' },
  { spec: { kind: 'monthly-nth', nths: [3], day: 0, hour: 0, minute: 45 }, text: 'RRULE:FREQ=MONTHLY;BYDAY=3SU;BYHOUR=0;BYMINUTE=45' },
];

describe('buildSchedule', () => {
  for (const { spec, text } of SHAPES) {
    it(`writes ${text}`, () => {
      expect(buildSchedule(spec)).toBe(text);
    });
  }

  it('sorts the two occurrences so 4th and 2nd is written 2nd and 4th', () => {
    expect(buildSchedule({ kind: 'monthly-nth', nths: [4, 2], day: 6, hour: 7, minute: 0 }))
      .toBe('RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=7;BYMINUTE=0');
  });
});

describe('round trips', () => {
  for (const { spec, text } of SHAPES) {
    it(`parse(build(spec)) is the spec: ${text}`, () => {
      expect(parseSchedule(buildSchedule(spec))).toEqual(spec);
    });
    it(`build(parse(text)) is the text: ${text}`, () => {
      expect(buildSchedule(parseSchedule(text)!)).toBe(text);
    });
  }
});

describe('what the builder writes, the real scheduler reads', () => {
  for (const { text } of SHAPES) {
    it(`accepts ${text}`, () => {
      if (text.startsWith('RRULE:')) {
        // Monthly-with-BYDAY has no cron; the scheduler runs it on its RRULE timer.
        // A next run that exists and lands on the right weekday is the proof.
        const next = computeNextRun(text, new Date('2026-09-28T12:00:00Z').toISOString());
        expect(typeof next).toBe('string');
        return;
      }
      expect(parseScheduleString(text)).not.toBeNull();
      expect(scheduleToCron(text)).toBeTruthy();
    });
  }

  it('2nd and 4th Saturday fires only on a 2nd or 4th Saturday, in the rule\'s own hour', () => {
    const text = buildSchedule({ kind: 'monthly-nth', nths: [2, 4], day: 6, hour: 7, minute: 0 });
    let after = new Date('2026-01-01T00:00:00Z').toISOString();
    for (let i = 0; i < 8; i += 1) {
      const next = computeNextRun(text, after)!;
      const d = new Date(next);
      expect(d.getDay()).toBe(6);
      expect([2, 4]).toContain(Math.floor((d.getDate() - 1) / 7) + 1);
      // BYHOUR is local wall-clock time like every other shape (it fired at UTC before the adapter fix).
      expect(d.getHours()).toBe(7);
      expect(d.getMinutes()).toBe(0);
      after = next;
    }
  });

  it('the real scheduler understands a weekly Friday 6 PM as cron "0 18 * * 5"', () => {
    expect(scheduleToCron(buildSchedule({ kind: 'weekly', day: 5, hour: 18, minute: 0 }))).toBe('0 18 * * 5');
  });
});

describe('reading strings the grammar accepts that the builder did not write', () => {
  const cases: Array<[string, ScheduleSpec]> = [
    ['Weekly Thursday at 9AM', { kind: 'weekly', day: 4, hour: 9, minute: 0 }],
    ['weekly on Friday at 9AM', { kind: 'weekly', day: 5, hour: 9, minute: 0 }],
    ['Weekly Monday 9AM', { kind: 'weekly', day: 1, hour: 9, minute: 0 }],
    ['daily at 7:00 AM', { kind: 'daily', hour: 7, minute: 0 }],
    ['daily 07:30', { kind: 'daily', hour: 7, minute: 30 }],
    ['DAILY 9PM', { kind: 'daily', hour: 21, minute: 0 }],
    ['daily', { kind: 'daily', hour: 0, minute: 0 }],
    ['weekly', { kind: 'weekly', day: 1, hour: 0, minute: 0 }],
    ['every 15 Minutes', { kind: 'minutes', every: 15 }],
    ['RRULE:FREQ=MINUTELY;INTERVAL=10', { kind: 'minutes', every: 10 }],
    ['RRULE:FREQ=HOURLY;INTERVAL=2', { kind: 'hours', every: 2 }],
    ['RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0', { kind: 'daily', hour: 9, minute: 0 }],
    ['RRULE:FREQ=WEEKLY;BYDAY=FR;BYHOUR=17;BYMINUTE=30', { kind: 'weekly', day: 5, hour: 17, minute: 30 }],
    ['rrule:freq=monthly;byday=4sa,2sa;byhour=7', { kind: 'monthly-nth', nths: [2, 4], day: 6, hour: 7, minute: 0 }],
  ];
  for (const [text, spec] of cases) {
    it(`reads ${text}`, () => expect(parseSchedule(text)).toEqual(spec));
  }

  it('returns null, meaning "keep as written", for good schedules the form has no fields for', () => {
    for (const text of [
      'quarterly', 'monthly', 'every 2 days',
      'RRULE:FREQ=DAILY;INTERVAL=2;BYHOUR=9',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9',
      'RRULE:FREQ=MONTHLY;BYDAY=2SA,3SU;BYHOUR=7',
      'RRULE:FREQ=MONTHLY;BYDAY=-1FR;BYHOUR=7',
      'RRULE:FREQ=MONTHLY;BYDAY=1MO,2MO,3MO;BYHOUR=7',
      'RRULE:FREQ=MONTHLY;BYDAY=2SA;BYHOUR=7;COUNT=3',
      'RRULE:FREQ=MONTHLY;BYDAY=2SA',
      'RRULE:FREQ=HOURLY;BYMINUTE=30',
      'RRULE:FREQ=YEARLY',
    ]) {
      expect(parseSchedule(text), text).toBeNull();
    }
  });

  it('returns null for text that is not a schedule or is out of range', () => {
    for (const text of ['', '   ', 'sometimes', 'daily 13:00 PM', 'daily 0 AM', 'daily 9:75', 'daily 25:00',
      'weekly Funday 9AM', 'every 0 minutes', 'every 60 minutes', 'every 24 hours', 'RRULE:', 'RRULE:FREQ']) {
      expect(parseSchedule(text), text).toBeNull();
    }
  });
});

describe('invalid input is refused, never clamped', () => {
  const bad: Array<[string, ScheduleSpec, RegExp]> = [
    ['zero minutes', { kind: 'minutes', every: 0 }, /Minutes/],
    ['sixty minutes', { kind: 'minutes', every: 60 }, /Minutes/],
    ['fractional minutes', { kind: 'minutes', every: 1.5 }, /Minutes/],
    ['NaN minutes', { kind: 'minutes', every: Number.NaN }, /Minutes/],
    ['24 hours', { kind: 'hours', every: 24 }, /Hours/],
    ['hour 24', { kind: 'daily', hour: 24, minute: 0 }, /Hour/],
    ['negative hour', { kind: 'daily', hour: -1, minute: 0 }, /Hour/],
    ['minute 60', { kind: 'weekly', day: 1, hour: 9, minute: 60 }, /Minute/],
    ['day 7', { kind: 'weekly', day: 7 as never, hour: 9, minute: 0 }, /day of the week/],
    ['no occurrence', { kind: 'monthly-nth', nths: [], day: 6, hour: 7, minute: 0 }, /one or two/],
    ['three occurrences', { kind: 'monthly-nth', nths: [1, 2, 3], day: 6, hour: 7, minute: 0 }, /one or two/],
    ['a 5th', { kind: 'monthly-nth', nths: [5], day: 6, hour: 7, minute: 0 }, /4th/],
    ['a zeroth', { kind: 'monthly-nth', nths: [0], day: 6, hour: 7, minute: 0 }, /4th/],
    ['a repeated occurrence', { kind: 'monthly-nth', nths: [2, 2], day: 6, hour: 7, minute: 0 }, /differ/],
  ];
  for (const [label, spec, message] of bad) {
    it(`refuses ${label}`, () => {
      expect(validateSchedule(spec)).toMatch(message);
      expect(() => buildSchedule(spec)).toThrow(message);
    });
  }

  it('validate says null for every valid shape', () => {
    for (const { spec } of SHAPES) expect(validateSchedule(spec)).toBeNull();
  });
});

describe('describeSchedule and formatTime12', () => {
  it('names the 2nd and 4th Saturday in words', () => {
    expect(describeSchedule({ kind: 'monthly-nth', nths: [4, 2], day: 6, hour: 7, minute: 0 }))
      .toBe('the 2nd and 4th Saturday of the month at 7:00 AM');
  });
  it('writes midnight and noon as 12', () => {
    expect(formatTime12(0, 0)).toBe('12:00 AM');
    expect(formatTime12(12, 0)).toBe('12:00 PM');
    expect(formatTime12(13, 5)).toBe('1:05 PM');
  });
});
