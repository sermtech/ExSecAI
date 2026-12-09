import { describe, it, expect } from 'vitest';
import {
  accountNote, doneTodoRaw, latestAsOf, senderName, dueLabel, durationLabel, hhmm, inLabel, mailWhen, panelColumns, shortDate, sliceRows,
  splitAgenda, syncedWhen, taskHref, todaySummary, todoHref, unreadTotal,
} from './today-model';
import type { HomeEvent, HomeGoogle, HomeSettings, HomeSnapshot, HomeTask } from '../../lib/types/home';

// Wed 28 Oct 2026, 08:12 local -- the mock's "now".
const NOW = new Date(2026, 9, 28, 8, 12);
const at = (h: number, m = 0, day = 28) => new Date(2026, 9, day, h, m).toISOString();

const ev = (over: Partial<HomeEvent>): HomeEvent => ({
  id: 'e', account: 'me@x.com', calendarId: 'primary', calendarSummary: 'Me', summary: 'Event',
  start: at(9, 30), end: at(10, 15), allDay: false, location: '', htmlLink: 'https://calendar.google.com/e', ...over,
});
const task = (over: Partial<HomeTask>): HomeTask => ({
  id: 't', account: 'me@x.com', listId: 'L', listTitle: 'My tasks', title: 'Task', notes: null,
  due: null, status: 'needsAction', webViewLink: null, ...over,
});

function google(over: Partial<HomeGoogle> = {}): HomeGoogle {
  return {
    refreshing: false, lastAttemptAt: at(6), nextAutoAt: at(6, 0, 29),
    accounts: [
      { email: 'me@x.com', label: 'Personal', asOf: at(6), error: null },
      { email: 'professor@church.org', label: 'Church', asOf: at(6), error: null },
    ],
    agenda: [], tasks: [], tasksTotal: 0, overdueHidden: 0, taskLists: [], mail: [], unread: [],
    ...over,
  };
}
const snap = (g: Partial<HomeGoogle>): HomeSnapshot => ({ google: google(g) } as unknown as HomeSnapshot);

describe('todaySummary', () => {
  it('counts today, the first time, overdue tasks and total unread (the mock sentence)', () => {
    const s = todaySummary(snap({
      agenda: [
        ev({ id: '1', start: at(9, 30) }), ev({ id: '2', start: at(12) }), ev({ id: '3', start: at(14) }),
        ev({ id: '4', start: at(19) }), ev({ id: 'tomorrow', start: at(8, 0, 29) }),
      ],
      tasks: [task({ id: 'a', due: '2026-10-27' }), task({ id: 'b', due: '2026-10-28' }), task({ id: 'c', due: '2026-10-20', status: 'completed' })],
      unread: [{ email: 'me@x.com', count: 4, capped: false }, { email: 'professor@church.org', count: 7, capped: false }],
    }), NOW);
    expect(s).toEqual({ lead: '4 events today, the first at 09:30.', rest: '1 task is overdue, and 11 emails are unread.' });
  });

  it('says zero plainly', () => {
    expect(todaySummary(snap({}), NOW)).toEqual({
      lead: 'Nothing on the calendar today.', rest: 'No task is overdue, and no email is unread.',
    });
  });

  it('one event uses "at", all-day only says so, and a capped count says "at least"', () => {
    expect(todaySummary(snap({ agenda: [ev({ start: at(7) })] }), NOW)?.lead).toBe('1 event today, at 07:00.');
    expect(todaySummary(snap({ agenda: [ev({ allDay: true, start: '2026-10-28', end: '2026-10-29' })] }), NOW)?.lead)
      .toBe('1 event today, all day.');
    expect(todaySummary(snap({
      tasks: [task({ due: '2026-10-01' }), task({ id: 'z', due: '2026-10-02' })],
      unread: [{ email: 'me@x.com', count: 50, capped: true }],
    }), NOW)?.rest).toBe('2 tasks are overdue, and at least 50 emails are unread.');
  });

  it('never states counts it does not have: no account read yet', () => {
    const none = google().accounts.map((a) => ({ ...a, asOf: null }));
    expect(todaySummary(snap({ accounts: none }), NOW)).toEqual({ lead: 'Google has not been read yet.', rest: '' });
    expect(todaySummary(snap({ accounts: none, refreshing: true }), NOW)).toEqual({ lead: 'Reading Google now.', rest: '' });
    expect(todaySummary(snap({ accounts: [] }), NOW)).toEqual({ lead: 'No Google account is set up for Home.', rest: '' });
  });

  it('names an account that was never read, so the counts are not taken as complete', () => {
    const accounts = [google().accounts[0], { email: 'professor@church.org', label: 'Church', asOf: null, error: 'token revoked' }];
    expect(todaySummary(snap({ accounts }), NOW)?.rest).toBe('No task is overdue, and no email is unread. Church is not read yet.');
  });

  it('is null without a snapshot', () => {
    expect(todaySummary(undefined, NOW)).toBeNull();
  });
});

describe('agenda', () => {
  it('splits today and tomorrow by LOCAL day, all-day events by their date', () => {
    const { today, tomorrow } = splitAgenda([
      ev({ id: 'a', start: at(23, 30) }), ev({ id: 'b', start: at(0, 30, 29) }),
      ev({ id: 'c', allDay: true, start: '2026-10-29', end: '2026-10-30' }),
    ], NOW);
    expect(today.map((e) => e.id)).toEqual(['a']);
    expect(tomorrow.map((e) => e.id)).toEqual(['b', 'c']);
  });

  it('formats times, durations and countdowns', () => {
    expect(hhmm(at(9, 5))).toBe('09:05');
    expect(durationLabel(ev({ start: at(9, 30), end: at(10, 15) }))).toBe('45 min');
    expect(durationLabel(ev({ start: at(9), end: at(10, 30) }))).toBe('1 h 30 min');
    expect(durationLabel(ev({ allDay: true }))).toBeNull();
    expect(inLabel(78 * 60_000)).toBe('1h 18m');
    expect(inLabel(5 * 60_000)).toBe('5m');
  });
});

describe('freshness words', () => {
  it('says when a source was read, relative to today', () => {
    expect(syncedWhen(at(8, 11), NOW)).toBe('08:11');
    expect(syncedWhen(at(16, 58, 27), NOW)).toBe('yesterday 16:58');
    expect(syncedWhen(at(16, 58, 24), NOW)).toBe('Sat 16:58');
    expect(syncedWhen(at(16, 58, 2), NOW)).toBe('Oct 2 16:58');
  });

  it('the as-of of a Google panel is the newest read', () => {
    expect(latestAsOf([
      { email: 'a', label: 'A', asOf: at(6), error: null }, { email: 'b', label: 'B', asOf: at(16, 58, 27), error: 'x' },
      { email: 'c', label: 'C', asOf: null, error: null },
    ])).toBe(at(6));
    expect(latestAsOf([])).toBeNull();
  });

  it('an account note: last good time, or never read', () => {
    expect(accountNote({ email: 'p', label: 'Church', asOf: at(16, 58, 27), error: 'x' }, NOW)).toBe('Church synced yesterday 16:58');
    expect(accountNote({ email: 'p', label: 'Church', asOf: null, error: 'x' }, NOW)).toBe('Church not read yet');
  });
});

describe('tasks and mail', () => {
  it('due words: overdue, today, tomorrow, weekday, date, none', () => {
    expect(dueLabel('2026-10-27', NOW)).toEqual({ word: 'Overdue', date: 'Oct 27', overdue: true });
    expect(dueLabel('2026-10-28', NOW)).toEqual({ word: 'Today', date: null, overdue: false });
    expect(dueLabel('2026-10-29', NOW)).toEqual({ word: 'Tomorrow', date: null, overdue: false });
    expect(dueLabel('2026-10-30', NOW)).toEqual({ word: 'Fri', date: 'Oct 30', overdue: false });
    expect(dueLabel('2026-12-01', NOW)).toEqual({ word: '', date: 'Dec 1', overdue: false });
    expect(dueLabel(null, NOW)).toEqual({ word: 'No date', date: null, overdue: false });
  });

  it('mail time: clock today, weekday this week, else the date', () => {
    expect(mailWhen(at(7, 42), NOW)).toBe('07:42');
    expect(mailWhen(at(7, 42, 27), NOW)).toBe('Tue');
    expect(mailWhen(at(7, 42, 3), NOW)).toBe('Oct 3');
  });

  it('names the sender, not the address', () => {
    expect(senderName('"Pat Example" <m@church.org>')).toBe('Pat Example');
    expect(senderName('Conference office <office@conf.org>')).toBe('Conference office');
    expect(senderName('bare@x.org')).toBe('bare@x.org');
    expect(senderName('<only@x.org>')).toBe('<only@x.org>');
  });

  it('unread total adds every account and keeps the cap', () => {
    expect(unreadTotal([{ email: 'a', count: 3, capped: false }, { email: 'b', count: 50, capped: true }])).toEqual({ count: 53, capped: true });
    expect(unreadTotal([])).toEqual({ count: 0, capped: false });
  });

  it('shortDate reads YYYY-MM-DD as a local date and leaves anything else as written', () => {
    expect(shortDate('2026-10-27')).toBe('Oct 27');
    expect(shortDate('yesterday')).toBe('yesterday');
  });
});

describe('links', () => {
  it('a task opens its own Google link, or Google Tasks when Google gave none', () => {
    expect(taskHref(task({ webViewLink: 'https://tasks.google.com/task/abc' }))).toBe('https://tasks.google.com/task/abc');
    expect(taskHref(task({ webViewLink: null }))).toBe('https://tasks.google.com/');
  });

  it('a todo opens TODO.md in the file viewer', () => {
    expect(todoHref('MEMORY/TODO.md')).toBe('/files?path=MEMORY%2FTODO.md');
  });

  it('a ticked line is the same line marked [x] (the identity Reopen sends back)', () => {
    expect(doneTodoRaw('- [ ] Book the cabin #church | why | 2026-10-18 owner')).toBe('- [x] Book the cabin #church | why | 2026-10-18 owner');
  });
});

describe('layout', () => {
  const settings = (panels: HomeSettings['panels']) => ({ panels } as HomeSettings);

  it('puts agenda and mail in the main column, the rest in the side column, each in settings order, hidden ones and projects left out', () => {
    const cols = panelColumns(settings([
      { id: 'todos', visible: true, rows: 4 }, { id: 'mail', visible: true, rows: 3 },
      { id: 'links', visible: false, rows: 4 }, { id: 'projects', visible: true, rows: 4 },
      { id: 'agenda', visible: true, rows: 6 }, { id: 'tasks', visible: true, rows: 5 },
    ]));
    expect(cols.main.map((p) => p.id)).toEqual(['mail', 'agenda']);
    expect(cols.side.map((p) => p.id)).toEqual(['todos', 'tasks']);
  });

  it('slices to rows and says how many more', () => {
    expect(sliceRows([1, 2, 3, 4, 5], 3)).toEqual({ shown: [1, 2, 3], more: 2 });
    expect(sliceRows([1, 2], 3)).toEqual({ shown: [1, 2], more: 0 });
  });
});
