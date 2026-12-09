export const SCHEDULE_PRESETS = [
  { label: 'Every 30 minutes',      value: 'every 30 minutes' },
  { label: 'Every 1 hour',          value: 'every 1 hour' },
  { label: 'Every 5 hours',         value: 'every 5 hours' },
  { label: 'Every 12 hours',        value: 'every 12 hours' },
  { label: 'Daily 9:00 AM',         value: 'daily 9:00 AM' },
  { label: 'Daily 12:00 PM',        value: 'daily 12:00 PM' },
  { label: 'Daily 5:00 PM',         value: 'daily 5:00 PM' },
  { label: 'Weekly Monday 9:00 AM', value: 'weekly Monday 9:00' },
  { label: 'Weekdays at 9:00 AM',        value: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0' },
  { label: 'Mon/Wed/Fri at 9:00 AM',     value: 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0' },
  { label: 'First Monday of month 9 AM', value: 'RRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1;BYHOUR=9;BYMINUTE=0' },
];
