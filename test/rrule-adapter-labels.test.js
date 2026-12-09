/**
 * HOME-09: a weekly RRULE on Monday-Friday reads "Weekdays at <time>" and one on
 * all seven days "Daily at <time>", as the prototype says it. These rows are
 * the SAME table as the client's `schedule-utils.test.ts` ("rruleToHumanLabel
 * names a weekday or every-day week plainly"), because the client keeps a mirror
 * of this function (`lib/schedule-utils.ts#rruleToHumanLabel`) and the List and
 * Home views must not name one schedule two ways.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rruleToHumanLabel } from '../scripts/core/rrule-adapter.js';

const ROWS = [
  ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=16;BYMINUTE=0', 'Weekdays at 4:00 PM'],
  ['RRULE:FREQ=WEEKLY;BYDAY=FR,TH,WE,TU,MO;BYHOUR=7;BYMINUTE=30', 'Weekdays at 7:30 AM'],
  ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Weekdays'],
  ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=9;BYMINUTE=0', 'Daily at 9:00 AM'],
  ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0', 'Weekly on Mon, Wed, Fri at 9:00 AM'],
  ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', 'Every 2 weeks on Mon, Tue, Wed, Thu, Fri at 9:00 AM'],
];

for (const [rule, label] of ROWS) {
  test(`${rule} -> ${label}`, () => {
    assert.equal(rruleToHumanLabel(rule), label);
  });
}
