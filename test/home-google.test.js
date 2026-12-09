/**
 * Home "Today", Google half (lib/home-google.js): when the once-a-day read is
 * due, what one batch asks for, and how its answer is shaped and filtered.
 * Spec docs/plans/2026-10-28-home-today.md (D1, D2, AC1, AC3, AC6).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldAutoRead, nextAutoAt, buildBatch, shapeAccount, filterTasks, mergeAgenda,
  mergeMail, mailUrl, MAIL_FETCH_CAP, localDate,
} from '../scripts/dashboard/server/lib/home-google.js';

const at = (s) => new Date(s); // local time: no Z suffix

test('auto read: due once the slot passes, not before, and only once that day', () => {
  assert.equal(shouldAutoRead(at('2026-10-28T05:59'), '06:00', '2026-10-27'), false, 'before the slot');
  assert.equal(shouldAutoRead(at('2026-10-28T06:00'), '06:00', '2026-10-27'), true, 'at the slot');
  assert.equal(shouldAutoRead(at('2026-10-28T12:00'), '06:00', '2026-10-28'), false, 'already read today');
});

test('auto read: a missed morning is caught up, once', () => {
  assert.equal(shouldAutoRead(at('2026-10-28T09:10'), '06:00', '2026-10-27'), true);
  assert.equal(shouldAutoRead(at('2026-10-28T09:11'), '06:00', '2026-10-28'), false);
  assert.equal(shouldAutoRead(at('2026-10-28T09:10'), '06:00', null), true, 'never auto-read: due after the slot');
});

test('auto read: a FAILED attempt still spends the day, so a dead token is not retried every minute', () => {
  // lastAutoDate is stamped on every automatic attempt, success or not.
  assert.equal(shouldAutoRead(at('2026-10-28T06:05'), '06:00', '2026-10-28'), false);
});

test('auto read: a changed morning time applies at the next check, without a second read that day', () => {
  assert.equal(shouldAutoRead(at('2026-10-28T08:00'), '07:30', '2026-10-28'), false, 'moved later after the day was read');
  assert.equal(shouldAutoRead(at('2026-10-28T05:45'), '05:30', '2026-10-27'), true, 'moved earlier, not yet read');
});

test('next auto read: today when still ahead, tomorrow once done', () => {
  assert.equal(nextAutoAt(at('2026-10-28T05:00'), '06:00', '2026-10-27').getTime(), at('2026-10-28T06:00').getTime());
  assert.equal(nextAutoAt(at('2026-10-28T07:00'), '06:00', '2026-10-28').getTime(), at('2026-10-29T06:00').getTime());
});

test('batch: three store reads per account, forced fresh, today and tomorrow inclusive', () => {
  const reqs = buildBatch([{ email: 'a@x.com', label: 'A' }, { email: 'b@x.com', label: 'B' }], at('2026-10-31T06:00'));
  assert.deepEqual(reqs.map((r) => `${r.command}:${r.args.account}`), [
    'store-agenda:a@x.com', 'store-tasks:a@x.com', 'store-mail-recent:a@x.com',
    'store-agenda:b@x.com', 'store-tasks:b@x.com', 'store-mail-recent:b@x.com',
  ]);
  assert.deepEqual(reqs[0].args, { account: 'a@x.com', from: '2026-10-31', to: '2026-11-01', max_age: 0 });
  assert.deepEqual(reqs[2].args, { account: 'a@x.com', label: 'INBOX', unread: true, max: MAIL_FETCH_CAP, max_age: 0 });
  assert.ok(reqs.every((r) => r.args.max_age === 0));
});

const ok = (data) => ({ status: 'success', data });
// The STORE's shape (google-all tools/calendar.py#shape_event): start/end are strings,
// captured from a real store-agenda answer on 2026-10-28 -- not Google's raw {dateTime} objects.
const event = { id: 'e1', summary: 'Staff', start: '2026-10-28T09:30:00-04:00', end: '2026-10-28T10:15:00-04:00', htmlLink: 'https://www.google.com/calendar/event?eid=X', calendarId: 'primary', calendarSummary: 'Me' };
const task = { id: 't1', title: 'Send agenda', status: 'needsAction', due: '2026-10-27T00:00:00.000Z', listId: 'L1', listTitle: 'NOW', webViewLink: 'https://tasks.google.com/task/T1' };
const msg = { id: 'm1', threadId: 'th1', from: 'Martha <m@x.com>', subject: 'Roster', snippet: 'Can you', date: '2026-10-28T07:42:00-04:00' };

test('shapeAccount: every row carries the link that opens the real item (AC6)', () => {
  const r = shapeAccount('a@x.com', [ok({ events: [event] }), ok({ tasks: [task], lists: [{ id: 'L1', title: 'NOW' }] }), ok({ messages: [msg] })], 'NOW');
  assert.equal(r.ok, true);
  assert.equal(r.slice.agenda[0].htmlLink, event.htmlLink);
  assert.equal(r.slice.tasks[0].webViewLink, task.webViewLink);
  assert.equal(r.slice.mail[0].url, 'https://mail.google.com/mail/u/a%40x.com/#all/th1');
  assert.equal(r.slice.tasks[0].due, '2026-10-27', 'due is a date');
  assert.deepEqual(r.slice.unread, { email: 'a@x.com', count: 1, capped: false });
  assert.deepEqual(r.slice.lists, [{ account: 'a@x.com', id: 'L1', title: 'NOW' }]);
});

test('shapeAccount: a timed event keeps its instant and is not all-day', () => {
  const r = shapeAccount('a@x.com', [ok({ events: [event] }), ok({ tasks: [], lists: [] }), ok({ messages: [] })], 'NOW');
  assert.equal(r.slice.agenda[0].start, '2026-10-28T09:30:00-04:00');
  assert.equal(r.slice.agenda[0].allDay, false);
});

test('shapeAccount: an all-day event keeps its date and says allDay', () => {
  const r = shapeAccount('a@x.com', [ok({ events: [{ ...event, start: '2026-10-28', end: '2026-10-29' }] }), ok({ tasks: [], lists: [] }), ok({ messages: [] })], 'NOW');
  assert.equal(r.slice.agenda[0].allDay, true);
  assert.equal(r.slice.agenda[0].start, '2026-10-28');
});

test('shapeAccount: a full mail page is reported as capped', () => {
  const many = Array.from({ length: MAIL_FETCH_CAP }, (_, i) => ({ ...msg, id: `m${i}` }));
  const r = shapeAccount('a@x.com', [ok({ events: [] }), ok({ tasks: [], lists: [] }), ok({ messages: many })], 'NOW');
  assert.equal(r.slice.unread.capped, true);
});

test('shapeAccount: one failed command fails the account, naming the error (fail fast)', () => {
  const r = shapeAccount('a@x.com', [ok({ events: [] }), { status: 'error', error: 'invalid_grant: Token has been expired' }, ok({ messages: [] })], 'NOW');
  assert.deepEqual(r, { ok: false, slice: null, error: 'invalid_grant: Token has been expired' });
  const missing = shapeAccount('a@x.com', [ok({ events: [] })], 'NOW');
  assert.equal(missing.ok, false);
});

const T = (id, due, listId = 'L1', status = 'needsAction') => ({ id, due, listId, status, title: id });

test('filterTasks: overdue newest first, then upcoming, old overdue hidden and counted', () => {
  const now = at('2026-10-28T08:00');
  const out = filterTasks([
    T('ancient', '2022-03-13'), T('yesterday', '2026-10-27'), T('lastweek', '2026-10-20'),
    T('today', '2026-10-28'), T('next', '2026-11-12'), T('undated', null),
  ], { lists: [], overdueDays: 14, includeUndated: false }, now);
  assert.deepEqual(out.tasks.map((t) => t.id), ['yesterday', 'lastweek', 'today', 'next']);
  assert.equal(out.overdueHidden, 1);
  assert.equal(out.tasksTotal, 4);
});

test('filterTasks: chosen lists only; undated last when asked', () => {
  const out = filterTasks([T('a', '2026-10-29', 'L1'), T('b', '2026-10-29', 'L2'), T('u', null, 'L1')],
    { lists: ['L1'], overdueDays: 14, includeUndated: true }, at('2026-10-28T08:00'));
  assert.deepEqual(out.tasks.map((t) => t.id), ['a', 'u']);
});

test('filterTasks: overdueDays 0 hides every overdue task', () => {
  const out = filterTasks([T('y', '2026-10-27'), T('t', '2026-10-28')], { lists: [], overdueDays: 0, includeUndated: false }, at('2026-10-28T08:00'));
  assert.deepEqual(out.tasks.map((t) => t.id), ['t']);
  assert.equal(out.overdueHidden, 1);
});

test('merge: agenda sorts by the instant, not the string, across time zones', () => {
  // 02:00 at -07:00 is 05:00 at -04:00: after 04:30 Eastern, though its string sorts first.
  const agenda = mergeAgenda([{ agenda: [
    { start: '2026-10-28T02:00:00-07:00', allDay: false, id: 'pacific' },
    { start: '2026-10-28T04:30:00-04:00', allDay: false, id: 'eastern' },
  ] }]);
  assert.deepEqual(agenda.map((e) => e.id), ['eastern', 'pacific']);
});

test('merge: agenda by start across accounts, mail newest first', () => {
  const agenda = mergeAgenda([
    { agenda: [{ start: '2026-10-28T14:00:00-04:00', allDay: false, id: 'b' }] },
    { agenda: [{ start: '2026-10-28T09:30:00-04:00', allDay: false, id: 'a' }, { start: '2026-10-28', allDay: true, id: 'd' }] },
  ]);
  assert.deepEqual(agenda.map((e) => e.id), ['d', 'a', 'b']);
  const mail = mergeMail([{ mail: [{ id: 'old', date: '2026-10-27T10:00:00Z' }] }, { mail: [{ id: 'new', date: '2026-10-28T10:00:00Z' }] }]);
  assert.deepEqual(mail.map((m) => m.id), ['new', 'old']);
});

test('mailUrl and localDate', () => {
  assert.equal(mailUrl('professor@example.org', 'abc'), 'https://mail.google.com/mail/u/professor%40example.org/#all/abc');
  assert.equal(localDate(at('2026-01-05T23:30')), '2026-01-05');
});
