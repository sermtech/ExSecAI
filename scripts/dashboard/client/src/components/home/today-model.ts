import type {
  HomeAccountState, HomeEvent, HomePanelId, HomePanelSetting, HomeSettings, HomeSnapshot, HomeTask, HomeUnreadCount,
} from '../../lib/types/home';

/**
 * Everything Home "Today" decides, kept out of the components so it can be
 * tested without a DOM (spec: docs/plans/2026-10-28-home-today.md). The server
 * owns the data rules (what "today" is for the agenda read, which tasks pass the
 * filters, the mail link); this file owns only the words and the layout.
 *
 * Times are 24-hour, zero-padded ("09:30"), as the approved mock writes them.
 */

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** " . " with a middle dot, for joined plain-text facts (JSX writes `&middot;`). */
export const MIDDOT = ` ${String.fromCharCode(0xb7)} `;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "09:30" for an ISO date-time, in local time. */
export function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Local YYYY-MM-DD. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** A YYYY-MM-DD as a LOCAL midnight (`new Date('2026-10-27')` would be UTC midnight). */
function parseDay(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

const dayIndex = (d: Date) => Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000);
/** Whole calendar days from `now` to `d` (negative in the past). */
const daysFrom = (d: Date, now: Date) => dayIndex(d) - dayIndex(now);

const monthDay = (d: Date) => `${MONTH[d.getMonth()]} ${d.getDate()}`;

/** "Oct 27" for a YYYY-MM-DD; anything else exactly as written. */
export function shortDate(day: string): string {
  const d = parseDay(day);
  return d ? monthDay(d) : day;
}

/** The local day an event belongs to: an all-day event by its date, a timed one by its start. */
function eventDay(e: HomeEvent): string {
  return e.allDay ? e.start.slice(0, 10) : dayKey(new Date(e.start));
}

export function splitAgenda(agenda: HomeEvent[], now: Date): { today: HomeEvent[]; tomorrow: HomeEvent[] } {
  const today = dayKey(now);
  const tomorrow = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  return {
    today: agenda.filter((e) => eventDay(e) === today),
    tomorrow: agenda.filter((e) => eventDay(e) === tomorrow),
  };
}

/** "45 min", "1 h 30 min", "2 h"; null for an all-day or unreadable event. */
export function durationLabel(e: HomeEvent): string | null {
  if (e.allDay) return null;
  const mins = Math.round((Date.parse(e.end) - Date.parse(e.start)) / 60_000);
  if (!Number.isFinite(mins) || mins <= 0) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** A countdown: "1h 18m", "5m". */
export function inLabel(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`;
}

/** When a source was read: "08:11" today, "yesterday 16:58", "Sat 16:58" this week, else "Oct 2 16:58". */
export function syncedWhen(iso: string, now: Date): string {
  const d = new Date(iso);
  const days = daysFrom(d, now);
  const t = hhmm(iso);
  if (days === 0) return t;
  if (days === -1) return `yesterday ${t}`;
  if (days > -7 && days < 0) return `${WEEKDAY[d.getDay()]} ${t}`;
  return `${monthDay(d)} ${t}`;
}

/** An account whose last read failed: "Church synced yesterday 16:58", or "Church not read yet". */
export function accountNote(a: HomeAccountState, now: Date): string {
  return a.asOf ? `${a.label} synced ${syncedWhen(a.asOf, now)}` : `${a.label} not read yet`;
}

/** The newest successful read across accounts (what a Google panel's "as of" says), or null. */
export function latestAsOf(accounts: HomeAccountState[]): string | null {
  let best: string | null = null;
  for (const a of accounts) if (a.asOf && (!best || Date.parse(a.asOf) > Date.parse(best))) best = a.asOf;
  return best;
}

/** "Pat Example" from `"Pat Example" <m@x.org>`; a bare address stays as it is. */
export function senderName(from: string): string {
  const m = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(from);
  return m && m[1].trim() ? m[1].trim() : from.trim();
}

/** A mail row's time: "07:42" today, the weekday this week, else "Oct 3". */
export function mailWhen(iso: string, now: Date): string {
  const d = new Date(iso);
  const days = daysFrom(d, now);
  if (days === 0) return hhmm(iso);
  if (days > -7 && days < 0) return WEEKDAY[d.getDay()];
  return monthDay(d);
}

export interface DueLabel {
  /** "Overdue", "Today", "Tomorrow", a weekday this week, "No date", or '' (the date says it). */
  word: string;
  date: string | null;
  overdue: boolean;
}

export function dueLabel(due: string | null, now: Date): DueLabel {
  const d = due ? parseDay(due) : null;
  if (!d) return { word: 'No date', date: null, overdue: false };
  const days = daysFrom(d, now);
  if (days < 0) return { word: 'Overdue', date: monthDay(d), overdue: true };
  if (days === 0) return { word: 'Today', date: null, overdue: false };
  if (days === 1) return { word: 'Tomorrow', date: null, overdue: false };
  if (days <= 6) return { word: WEEKDAY[d.getDay()], date: monthDay(d), overdue: false };
  return { word: '', date: monthDay(d), overdue: false };
}

const isOverdue = (t: HomeTask, now: Date) => t.status === 'needsAction' && dueLabel(t.due, now).overdue;

export function unreadTotal(unread: HomeUnreadCount[]): { count: number; capped: boolean } {
  return {
    count: unread.reduce((n, u) => n + u.count, 0),
    capped: unread.some((u) => u.capped),
  };
}

const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * The one sentence under the greeting: today's events and the first time, then
 * overdue tasks and total unread mail. It states only what the read has: with
 * no account read it says so instead of "Nothing on the calendar", and an
 * account that was never read is named, so the counts are not taken as whole.
 * Overdue counts the tasks Home SHOWS (`overdueHidden` is what the owner chose
 * to hide; counting it would make the sentence disagree with the panel).
 */
export function todaySummary(snap: HomeSnapshot | undefined, now: Date): { lead: string; rest: string } | null {
  if (!snap) return null;
  const g = snap.google;
  if (g.accounts.length === 0) return { lead: 'No Google account is set up for Home.', rest: '' };
  if (!g.accounts.some((a) => a.asOf)) {
    return { lead: g.refreshing ? 'Reading Google now.' : 'Google has not been read yet.', rest: '' };
  }

  const { today } = splitAgenda(g.agenda, now);
  const firstTimed = today.find((e) => !e.allDay);
  let lead: string;
  if (today.length === 0) lead = 'Nothing on the calendar today.';
  else {
    const n = today.length === 1 ? '1 event today' : `${today.length} events today`;
    if (!firstTimed) lead = `${n}, all day.`;
    else lead = today.length === 1 ? `${n}, at ${hhmm(firstTimed.start)}.` : `${n}, the first at ${hhmm(firstTimed.start)}.`;
  }

  const overdue = g.tasks.filter((t) => isOverdue(t, now)).length;
  const o = overdue === 0 ? 'No task is overdue' : overdue === 1 ? '1 task is overdue' : `${overdue} tasks are overdue`;
  const u = unreadTotal(g.unread);
  const least = u.capped ? 'at least ' : '';
  const m = u.count === 0 ? 'no email is unread' : u.count === 1 ? `${least}1 email is unread` : `${least}${u.count} emails are unread`;
  let rest = `${o}, and ${m}.`;

  const unread = g.accounts.filter((a) => !a.asOf).map((a) => a.label);
  if (unread.length > 0) rest += ` ${joinAnd(unread)} ${unread.length === 1 ? 'is' : 'are'} not read yet.`;
  return { lead, rest };
}

// ---------------------------------------------------------------------------
// Links (AC6): every row opens the real item.
// ---------------------------------------------------------------------------

/** Google Tasks' own link when Google gave one; otherwise Google Tasks itself, still a link. */
export const GOOGLE_TASKS_URL = 'https://tasks.google.com/';
export const taskHref = (t: HomeTask) => t.webViewLink ?? GOOGLE_TASKS_URL;

/**
 * TODO.md in the dashboard file viewer. `/files` opens a file from `?path=`
 * only; it has no line parameter, so the spec's `&line=N` is not sent.
 */
export const todoHref = (file: string) => `/files?path=${encodeURIComponent(file)}`;

/**
 * The line as it reads once ticked. Reopen must send the CURRENT line as its
 * identity, and the open list no longer carries it, so it is derived here: the
 * manager format's `- [ ]` becomes `- [x]`. The server refuses a line that does
 * not match exactly, so a wrong guess fails loudly rather than reopening the
 * wrong todo.
 */
export const doneTodoRaw = (raw: string) => raw.replace('[ ]', '[x]');

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** Which column each panel sits in at two columns; `projects` is not built yet, so it has none. */
const MAIN: HomePanelId[] = ['agenda', 'mail'];
const SIDE: HomePanelId[] = ['tasks', 'todos', 'links'];

export function panelColumns(settings: Pick<HomeSettings, 'panels'>): { main: HomePanelSetting[]; side: HomePanelSetting[] } {
  const shown = settings.panels.filter((p) => p.visible);
  return {
    main: shown.filter((p) => MAIN.includes(p.id)),
    side: shown.filter((p) => SIDE.includes(p.id)),
  };
}

export function sliceRows<T>(items: T[], rows: number): { shown: T[]; more: number } {
  const shown = items.slice(0, Math.max(0, rows));
  return { shown, more: items.length - shown.length };
}

/** The name each panel goes by, in the page and in the settings form. */
export const PANEL_LABEL: Record<HomePanelId, string> = {
  agenda: 'Today',
  mail: 'Inbox',
  tasks: 'Tasks',
  todos: 'My todos',
  links: 'Notes and links',
  projects: 'Projects',
};
