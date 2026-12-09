/**
 * Schedule times are LOCAL wall-clock time (root AGENTS.md). The `rrule`
 * library reads every Date as UTC, so handing it real instants drew every
 * calendar occurrence at the UTC hour: "daily 7:00 AM" at 3:00am in New York
 * (TASKS-06), and the RRULE editor previewed "at 9:00 AM" over a list of
 * "4:00 AM" dates (LIBA-06).
 *
 * Every expectation below is built with the LOCAL Date constructor
 * (`new Date(y, m, d, h, min)`), so it holds in any zone. Run this file under
 * at least two zones to prove it:
 *   TZ=America/New_York npx vitest run src/lib/schedule-utils.test.ts
 *   TZ=UTC              npx vitest run src/lib/schedule-utils.test.ts
 *
 * The browser cannot import `scripts/core/schedule-parser.js` (its rrule import
 * is a default import the rrule ESM build does not provide), so this file keeps
 * a mirror of the grammar; the DRIFT block drives the mirror against the real
 * server parser so the two copies cannot quietly disagree.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  generateOccurrences, getNextOccurrences, parseScheduleText, scheduleProblem, scheduleGroup, rruleToHumanLabel,
} from './schedule-utils';
import { computeNextRun, parseScheduleString } from '../../../../core/schedule-parser.js';
import { rruleToHumanLabel as serverRruleToHumanLabel } from '../../../../core/rrule-adapter.js';

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min);
const times = (dates: Date[]) => dates.map(d => d.getTime());

afterEach(() => { vi.useRealTimers(); });

describe('generateOccurrences draws at LOCAL wall-clock time', () => {
  // Mon Oct 26 .. Mon Nov 2 2026 local; US DST ends Sun Nov 1 2026.
  const start = local(2026, 9, 26);
  const end = local(2026, 10, 2, 23, 59);

  it('"daily 7:00 AM" is 7:00 local every day, across the DST change', () => {
    const got = generateOccurrences('daily 7:00 AM', start, end);
    const want = Array.from({ length: 8 }, (_, i) => local(2026, 9, 26 + i, 7, 0));
    expect(times(got)).toEqual(times(want));
    for (const d of got) expect([d.getHours(), d.getMinutes()]).toEqual([7, 0]);
  });

  it('a weekday RRULE at BYHOUR=16 is 4:00 PM local, Monday to Friday', () => {
    const got = generateOccurrences('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0', start, end);
    const want = [26, 27, 28, 29, 30].map(d => local(2026, 9, d, 16, 0)).concat([local(2026, 10, 2, 16, 0)]);
    expect(times(got)).toEqual(times(want));
  });

  it('reads the widened grammar the scheduler reads, not only "daily H:MM"', () => {
    expect(times(generateOccurrences('weekly on Friday at 9AM', start, end))).toEqual([local(2026, 9, 30, 9).getTime()]);
    expect(times(generateOccurrences('Weekly Thursday at 9AM', start, end))).toEqual([local(2026, 9, 29, 9).getTime()]);
    expect(times(generateOccurrences('weekly Friday 6:00 PM', start, end))).toEqual([local(2026, 9, 30, 18).getTime()]);
    expect(times(generateOccurrences('weekly Monday 14:30', start, end)))
      .toEqual([local(2026, 9, 26, 14, 30).getTime(), local(2026, 10, 2, 14, 30).getTime()]);
    // A bare period word is the start of its period: midnight.
    expect(generateOccurrences('daily', start, end)[0].getTime()).toBe(local(2026, 9, 26, 0, 0).getTime());
  });

  it('keeps only instants inside [start, end]', () => {
    const got = generateOccurrences('daily 7:00 AM', local(2026, 9, 27, 8), local(2026, 9, 28, 7, 0));
    expect(times(got)).toEqual([local(2026, 9, 28, 7).getTime()]);
  });

  it('elapsed-time schedules draw nothing here: the server\'s nextRun is their only true slot', () => {
    for (const s of ['every 2 hours', 'every 5 minutes', 'every 2 days', 'quarterly', 'monthly',
      'RRULE:FREQ=HOURLY;INTERVAL=2', 'RRULE:FREQ=MINUTELY;INTERVAL=15']) {
      expect(generateOccurrences(s, start, end), s).toEqual([]);
    }
  });

  it('an unreadable schedule draws nothing (it is flagged broken elsewhere)', () => {
    expect(generateOccurrences('every banana', start, end)).toEqual([]);
  });

  it('a wall time skipped by spring-forward resolves the way the Date constructor does', () => {
    // US DST starts Sun Mar 8 2026. In New York 2:30 does not exist and the Date
    // constructor moves it to 3:30; in UTC it is plain 2:30. Either way the
    // calendar must agree with `new Date(y, m, d, 2, 30)` -- the same rule the
    // scheduler's plain grammar uses.
    const got = generateOccurrences('daily 2:30 AM', local(2026, 2, 8), local(2026, 2, 8, 23, 59));
    expect(times(got)).toEqual([local(2026, 2, 8, 2, 30).getTime()]);
  });

  it('a wall time repeated by fall-back fires once that day', () => {
    const got = generateOccurrences('daily 1:30 AM', local(2026, 10, 1), local(2026, 10, 1, 23, 59));
    expect(got).toHaveLength(1);
    expect([got[0].getHours(), got[0].getMinutes()]).toEqual([1, 30]);
  });
});

describe('getNextOccurrences (the RRULE editor preview)', () => {
  it('previews "Weekly on Tue at 9:00 AM" as 9:00 AM local dates (LIBA-06)', () => {
    vi.useFakeTimers({ now: local(2026, 9, 27, 10, 0) });
    const got = getNextOccurrences('RRULE:FREQ=WEEKLY;BYDAY=TU;BYHOUR=9;BYMINUTE=0', 3);
    expect(times(got)).toEqual([local(2026, 10, 3, 9), local(2026, 10, 10, 9), local(2026, 10, 17, 9)].map(d => d.getTime()));
  });

  it('includes a slot later today', () => {
    vi.useFakeTimers({ now: local(2026, 9, 27, 6, 0) });
    expect(getNextOccurrences('RRULE:FREQ=DAILY;BYHOUR=7;BYMINUTE=0', 1)[0].getTime()).toBe(local(2026, 9, 27, 7).getTime());
  });
});

describe('scheduleProblem: the grammar the scheduler flags "Broken schedule" with', () => {
  it('names an unreadable schedule in the scheduler\'s own words', () => {
    expect(scheduleProblem('every banana')).toBe('Unrecognized schedule format: "every banana"');
  });

  it('accepts every shape the scheduler reads', () => {
    for (const s of ['daily', 'daily 9:00 AM', 'daily at 7', 'weekly', 'Weekly Monday 9AM', 'every 2 days',
      'every 15 minutes', 'every 3 hours', 'quarterly', 'monthly',
      'RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=7;BYMINUTE=0']) {
      expect(scheduleProblem(s), s).toBeNull();
    }
  });

  it('refuses an RRULE the scheduler cannot run', () => {
    expect(scheduleProblem('RRULE:FREQ=BANANA')).toMatch(/schedule/i);
    expect(scheduleProblem('RRULE:BYHOUR=9')).toMatch(/FREQ/);
    expect(scheduleProblem('RRULE:FREQ=DAILY;DTSTART=20260101T000000Z')).toMatch(/DTSTART/);
  });

  it('refuses a value that would break the task file', () => {
    expect(scheduleProblem('daily 9:00 AM\nStatus: Pending')).toMatch(/one line/i);
    expect(scheduleProblem('   ')).toMatch(/empty/i);
  });
});

describe('scheduleGroup classifies by the schedule\'s fields (TASKS-22)', () => {
  it('a weekly RRULE is Weekly even though it says BYMINUTE', () => {
    expect(scheduleGroup('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0')).toBe('Weekly');
  });

  it.each([
    ['every 5 minutes', 'Every Few Minutes'],
    ['RRULE:FREQ=MINUTELY;INTERVAL=15', 'Every Few Minutes'],
    ['every 2 hours', 'Hourly'],
    ['RRULE:FREQ=HOURLY;INTERVAL=2', 'Hourly'],
    ['daily', 'Daily'],
    ['daily 7:00 AM', 'Daily'],
    ['every 2 days', 'Daily'],
    ['RRULE:FREQ=DAILY;BYHOUR=7;BYMINUTE=0', 'Daily'],
    ['weekly on Friday at 9AM', 'Weekly'],
    ['monthly', 'Monthly'],
    ['quarterly', 'Monthly'],
    ['RRULE:FREQ=MONTHLY;BYDAY=1TU;BYHOUR=7;BYMINUTE=0', 'Monthly'],
    ['RRULE:FREQ=YEARLY;BYHOUR=7;BYMINUTE=0', 'Other'],
    ['every banana', 'Other'],
  ])('%s -> %s', (schedule, group) => {
    expect(scheduleGroup(schedule)).toBe(group);
  });
});

describe('DRIFT: the client mirror agrees with the server grammar', () => {
  const CORPUS = [
    'daily', 'weekly', 'monthly', 'quarterly', 'Daily', 'daily 9:00 AM', 'daily 12:05 AM', 'daily at 7',
    'daily 7 PM', 'daily 23:15', 'every 1 minute', 'every 5 minutes', 'every 2 hours', 'every 2 days',
    'Weekly Monday 9AM', 'weekly on Friday at 9AM', 'Weekly Thursday at 9AM', 'weekly Friday 6:00 PM',
    'weekly Sunday 11:59 PM', 'weekly Monday 14:30', 'weekly funday 9:00', 'every banana', 'daily at',
    'every 0 hours', '  daily 9:00 AM  ', 'RRULE:FREQ=DAILY;BYHOUR=7;BYMINUTE=0',
  ];

  it.each(CORPUS)('parses %j exactly as schedule-parser.js does', (s) => {
    expect(parseScheduleText(s)).toEqual(parseScheduleString(s));
  });

  it.each([
    'daily 7:00 AM', 'weekly Friday 6:00 PM', 'Weekly Thursday at 9AM',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0',
    'RRULE:FREQ=WEEKLY;BYDAY=TU;BYHOUR=9;BYMINUTE=0',
    'RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=7;BYMINUTE=0',
    'RRULE:FREQ=DAILY;INTERVAL=3;BYHOUR=6;BYMINUTE=45',
  ])('the next slot of %j is the slot the server computes', (s) => {
    vi.useFakeTimers({ now: local(2026, 9, 31, 12, 0) });
    const next = generateOccurrences(s, new Date(), local(2027, 0, 31))[0];
    expect(next.toISOString()).toBe(computeNextRun(s));
  });
});

describe('rruleToHumanLabel names a weekday or every-day week plainly (HOME-09)', () => {
  it.each([
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0', 'Weekdays at 4:00 PM'],
    ['RRULE:FREQ=WEEKLY;BYDAY=FR,TH,WE,TU,MO;BYHOUR=7;BYMINUTE=30', 'Weekdays at 7:30 AM'],
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Weekdays'],
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=9;BYMINUTE=0', 'Daily at 9:00 AM'],
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0', 'Weekly on Mon, Wed, Fri at 9:00 AM'],
    ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', 'Every 2 weeks on Mon, Tue, Wed, Thu, Fri at 9:00 AM'],
  ])('%s -> %s', (rule, label) => {
    expect(rruleToHumanLabel(rule)).toBe(label);
  });
});

describe('DRIFT: the client label mirror agrees with rrule-adapter.js#rruleToHumanLabel', () => {
  // One rule per branch of the server function, plus its plain/ordinal sub-cases.
  const RULES = [
    'RRULE:FREQ=MINUTELY', 'RRULE:FREQ=MINUTELY;INTERVAL=15',
    'RRULE:FREQ=HOURLY', 'RRULE:FREQ=HOURLY;INTERVAL=4',
    'RRULE:FREQ=DAILY', 'RRULE:FREQ=DAILY;BYHOUR=7;BYMINUTE=0', 'RRULE:FREQ=DAILY;INTERVAL=3;BYHOUR=18;BYMINUTE=45',
    'RRULE:FREQ=WEEKLY', 'RRULE:FREQ=WEEKLY;BYDAY=TU;BYHOUR=9;BYMINUTE=0',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=0;BYMINUTE=5',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR;BYHOUR=12;BYMINUTE=30',
    'RRULE:FREQ=MONTHLY', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=15;BYHOUR=8;BYMINUTE=0',
    'RRULE:FREQ=MONTHLY;BYDAY=SA;BYSETPOS=2;BYHOUR=7;BYMINUTE=0', 'RRULE:FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1',
    'RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1',
    'RRULE:FREQ=YEARLY', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0', 'RRULE:FREQ=YEARLY;INTERVAL=2',
  ];

  it.each(RULES)('labels %j exactly as the server does', (rule) => {
    expect(rruleToHumanLabel(rule)).toBe(serverRruleToHumanLabel(rule));
  });
});
