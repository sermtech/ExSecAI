/**
 * Home "Today": the Google half -- WHEN to read (once a day, D1/D2), WHAT one
 * google-all batch asks for, and how its answer becomes the snapshot's agenda,
 * tasks and mail. PURE: no clock, no spawn, no fs. home-service.js owns those.
 * Spec: docs/plans/2026-10-28-home-today.md.
 */

/** Unread mail fetched per account; a full page means "at least this many". */
export const MAIL_FETCH_CAP = 100;
/** Rows kept in the snapshot per list (the client slices further to `rows`). */
export const SNAPSHOT_CAP = 50;

const pad = (n) => String(n).padStart(2, '0');

/** YYYY-MM-DD of a Date in LOCAL time. */
export function localDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today's slot at local HH:MM. */
export function morningSlot(now, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const slot = new Date(now);
  slot.setHours(h, m, 0, 0);
  return slot;
}

/**
 * Automatic read due? At most ONE automatic read per local calendar day, at or
 * after the slot (D1). `lastAutoDate` is the local date of the last automatic
 * attempt -- stamped whether it succeeded or failed, so a dead token is not
 * retried every minute (the panel shows the error; Refresh retries on demand).
 * A missed morning is caught up the first time this is asked after the slot
 * (D2). Moving the time later after today's read does not read again. First
 * boot and Refresh are NOT automatic reads and do not spend the day's read.
 * @param {Date} now
 * @param {string} hhmm
 * @param {string | null} lastAutoDate YYYY-MM-DD
 */
export function shouldAutoRead(now, hhmm, lastAutoDate) {
  return now >= morningSlot(now, hhmm) && lastAutoDate !== localDate(now);
}

/** When the next automatic read happens. */
export function nextAutoAt(now, hhmm, lastAutoDate) {
  const slot = morningSlot(now, hhmm);
  if (lastAutoDate === localDate(now)) {
    slot.setDate(slot.getDate() + 1);
    return slot;
  }
  return now < slot ? slot : now;
}

/**
 * One batch for every account: agenda (today + tomorrow, inclusive dates), open
 * tasks, unread INBOX mail. `max_age: 0` forces the store to sync first -- this
 * read is the once-a-day one, so it must be fresh.
 * @returns {{command: string, args: object}[]} three requests per account, in account order
 */
export function buildBatch(accounts, now) {
  const today = localDate(now);
  const t = new Date(now);
  t.setDate(t.getDate() + 1);
  const tomorrow = localDate(t);
  return accounts.flatMap(({ email }) => [
    { command: 'store-agenda', args: { account: email, from: today, to: tomorrow, max_age: 0 } },
    { command: 'store-tasks', args: { account: email, max_age: 0 } },
    { command: 'store-mail-recent', args: { account: email, label: 'INBOX', unread: true, max: MAIL_FETCH_CAP, max_age: 0 } },
  ]);
}

/** Gmail thread link under the right account (the /u/<email>/ form selects it). */
export function mailUrl(account, threadId) {
  return `https://mail.google.com/mail/u/${encodeURIComponent(account)}/#all/${threadId}`;
}

function dateOnly(due) {
  return due ? String(due).slice(0, 10) : null;
}

export function shapeTask(t, account) {
  return {
    id: t.id,
    account,
    listId: t.listId,
    listTitle: t.listTitle,
    title: t.title || '',
    notes: t.notes ?? null,
    due: dateOnly(t.due),
    status: t.status === 'completed' ? 'completed' : 'needsAction',
    webViewLink: t.webViewLink ?? null,
  };
}

/**
 * The store gives start/end as STRINGS (google-all tools/calendar.py#shape_event:
 * dateTime, else date), not Google's {dateTime|date} objects. A bare date is an
 * all-day event.
 */
function shapeEvent(e, account) {
  const start = String(e.start || '');
  return {
    id: e.id,
    account,
    calendarId: e.calendarId,
    calendarSummary: e.calendarSummary || '',
    summary: e.summary || '(no title)',
    start,
    end: String(e.end || ''),
    allDay: !start.includes('T'),
    location: e.location || '',
    htmlLink: e.htmlLink || '',
  };
}

function shapeMail(m, account) {
  return {
    id: m.id,
    threadId: m.threadId,
    account,
    from: m.from || '',
    subject: m.subject || '(no subject)',
    snippet: m.snippet || '',
    date: m.date || '',
    url: mailUrl(account, m.threadId),
  };
}

/**
 * Turn one account's three batch results into its cached slice. A failed
 * command fails the account's read (fail fast: half an account is not shown as
 * fresh); the caller keeps the previous slice as last good.
 * @param {{status: string, data?: any, error?: string}[]} results - agenda, tasks, mail
 * @returns {{ok: boolean, slice: any, error: string | null}} slice is null when ok is false
 */
export function shapeAccount(email, results, nowIso) {
  if (results.length !== 3) return { ok: false, slice: null, error: `google-all returned ${results.length} of 3 results` };
  const failed = results.find((r) => !r || r.status !== 'success');
  if (failed) return { ok: false, slice: null, error: failed?.error || 'google-all returned no result' };
  const [agenda, tasks, mail] = results.map((r) => r.data);
  const messages = mail.messages || [];
  return {
    ok: true,
    error: null,
    slice: {
      asOf: nowIso,
      agenda: (agenda.events || []).map((e) => shapeEvent(e, email)),
      tasks: (tasks.tasks || []).map((t) => shapeTask(t, email)),
      lists: (tasks.lists || []).map((l) => ({ account: email, id: l.id, title: l.title })),
      mail: messages.map((m) => shapeMail(m, email)),
      unread: { email, count: messages.length, capped: messages.length >= MAIL_FETCH_CAP },
    },
  };
}

/**
 * The tasks panel's list: the chosen lists, overdue within `overdueDays` (most
 * recently due first), then upcoming by due date, then -- if asked -- undated.
 * Completed tasks stay in place (a just-ticked row keeps its Undo).
 */
export function filterTasks(tasks, taskSettings, now) {
  const today = localDate(now);
  const oldest = new Date(now);
  oldest.setDate(oldest.getDate() - taskSettings.overdueDays);
  const cutoff = localDate(oldest);
  const lists = taskSettings.lists;
  const chosen = lists.length ? tasks.filter((t) => lists.includes(t.listId)) : tasks;

  const overdue = [];
  const upcoming = [];
  const undated = [];
  let overdueHidden = 0;
  for (const t of chosen) {
    if (!t.due) { if (taskSettings.includeUndated) undated.push(t); continue; }
    if (t.due < today) {
      if (t.due < cutoff) { overdueHidden += 1; continue; }
      overdue.push(t);
    } else {
      upcoming.push(t);
    }
  }
  overdue.sort((a, b) => b.due.localeCompare(a.due));
  upcoming.sort((a, b) => a.due.localeCompare(b.due));
  const all = [...overdue, ...upcoming, ...undated];
  return { tasks: all.slice(0, SNAPSHOT_CAP), tasksTotal: all.length, overdueHidden };
}

/** Sort key in ms: a timed event by its instant (offsets differ per calendar), an all-day one at its local midnight. */
function startMs(e) {
  return e.allDay ? new Date(`${e.start}T00:00:00`).getTime() : new Date(e.start).getTime();
}

/** Every account's events, sorted by start (all-day first within a day). */
export function mergeAgenda(slices) {
  return slices.flatMap((s) => s.agenda)
    .sort((a, b) => startMs(a) - startMs(b) || Number(b.allDay) - Number(a.allDay));
}

/** Every account's unread mail, newest first. */
export function mergeMail(slices) {
  return slices.flatMap((s) => s.mail)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .slice(0, SNAPSHOT_CAP);
}
