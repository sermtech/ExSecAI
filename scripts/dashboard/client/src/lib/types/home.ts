/**
 * Home "Today" -- the wire contract between `server/lib/home-service.js` and the
 * Home page (spec: docs/plans/2026-10-28-home-today.md).
 *
 * The server owns every rule: what "today" is, which tasks pass the filters, the
 * mail link, the weather text. The client renders, slices to `rows`, and links.
 * Pushed whole on the `home` stream topic; also `GET /api/home`.
 */

export type HomePanelId = 'agenda' | 'mail' | 'tasks' | 'todos' | 'links' | 'projects';

export interface HomePanelSetting {
  id: HomePanelId;
  visible: boolean;
  /** Rows shown before "N more". 1..20. */
  rows: number;
}

export interface HomeAccountSetting {
  email: string;
  /** Short name shown on rows ("Personal", "Church"). */
  label: string;
}

/** The `home` key of advanced-settings.json, as the server resolves it (defaults filled). */
export interface HomeSettings {
  /** Local wall-clock HH:MM of the once-a-day automatic Google read. */
  googleRefreshAt: string;
  /** null = every account named in the calendar config, labelled by the part before "@". */
  accounts: HomeAccountSetting[] | null;
  weather: {
    enabled: boolean;
    /** 'last' = the phone's last reported location; 'fixed' = lat/lon/label below. */
    mode: 'last' | 'fixed';
    lat: number | null;
    lon: number | null;
    label: string | null;
    units: 'F' | 'C';
  };
  tasks: {
    /** Google task list ids to include; empty = every list. */
    lists: string[];
    /** Overdue tasks older than this many days are hidden (counted in overdueHidden). 0..3650. */
    overdueDays: number;
    /** Show tasks with no due date after the dated ones. */
    includeUndated: boolean;
  };
  todos: {
    /** Absolute path to the manager CLI (manager.py); null = the Todos panel says it is not set. */
    cli: string | null;
  };
  /** Order is display order. Every HomePanelId appears exactly once. */
  panels: HomePanelSetting[];
}

/** Freshness of one source. `asOf` = when the shown data was fetched; never relabelled. */
export interface HomeSourceMeta {
  asOf: string | null;
  /** The last attempt's error, or null. Data may still be present: it is then the last good read. */
  error: string | null;
}

export interface HomeAccountState extends HomeSourceMeta {
  email: string;
  label: string;
}

export interface HomeEvent {
  id: string;
  account: string;
  calendarId: string;
  calendarSummary: string;
  summary: string;
  /** ISO date-time, or YYYY-MM-DD when allDay. */
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  htmlLink: string;
}

export interface HomeTask {
  id: string;
  account: string;
  listId: string;
  listTitle: string;
  title: string;
  notes: string | null;
  /** YYYY-MM-DD, or null. */
  due: string | null;
  status: 'needsAction' | 'completed';
  /** Google's own link to the task, or null when Google gave none. */
  webViewLink: string | null;
}

export interface HomeMail {
  id: string;
  threadId: string;
  account: string;
  from: string;
  subject: string;
  snippet: string;
  /** ISO date-time. */
  date: string;
  /** Opens the thread in Gmail under the right account. */
  url: string;
}

export interface HomeUnreadCount {
  email: string;
  count: number;
  /** True when count hit the fetch cap, so the real number is at least count. */
  capped: boolean;
}

export interface HomeGoogle {
  refreshing: boolean;
  lastAttemptAt: string | null;
  /** The next automatic read (ISO). */
  nextAutoAt: string;
  accounts: HomeAccountState[];
  /** Today and tomorrow (local), every account, sorted by start. */
  agenda: HomeEvent[];
  /** After the settings filters: overdue (newest first), then by due date, then undated. Capped at 50. */
  tasks: HomeTask[];
  /** Count after the filters, before the 50 cap. */
  tasksTotal: number;
  /** Overdue tasks hidden by overdueDays. */
  overdueHidden: number;
  /** Every list of every account, for the settings form. */
  taskLists: { account: string; id: string; title: string }[];
  /** Unread mail in INBOX, newest first, every account. Capped at 50. */
  mail: HomeMail[];
  unread: HomeUnreadCount[];
}

export interface HomeWeatherHour {
  /** ISO local date-time. */
  time: string;
  temp: number;
  /** WMO weather code. */
  code: number;
  /** Precipitation probability, percent. */
  precip: number;
}

export interface HomeWeatherData {
  place: string;
  lat: number;
  lon: number;
  units: 'F' | 'C';
  current: { temp: number; code: number; text: string };
  today: { high: number; low: number; precipMax: number };
  /** The next four 3-hour slots. */
  hours: HomeWeatherHour[];
  /** A forecast page for this place. */
  link: string;
}

export interface HomeWeather extends HomeSourceMeta {
  data: HomeWeatherData | null;
  /** True when no place is known (no phone location, no fixed place). `error` then says what to do. */
  noLocation: boolean;
}

export interface HomeTodo {
  /** 1-based line number in TODO.md. */
  line: number;
  /** The whole line exactly as in the file; the identity a PATCH sends back. */
  raw: string;
  /** The <what> part. */
  text: string;
  route: string | null;
  why: string | null;
  date: string | null;
  who: string | null;
  done: boolean;
}

export interface HomeTodos extends HomeSourceMeta {
  openCount: number;
  /** Open todos, newest (last in the file) first. Capped at 50. */
  items: HomeTodo[];
  /** Data-root relative path, for the file viewer link. */
  file: string;
}

export interface HomeSnapshot {
  settings: HomeSettings;
  google: HomeGoogle;
  weather: HomeWeather;
  todos: HomeTodos;
}

// ---- mutations ----

export interface HomeTaskCreate { account: string; listId: string; title: string; due?: string | null }
export interface HomeTaskPatch { account: string; listId: string; status?: 'needsAction' | 'completed'; title?: string; due?: string | null }
export interface HomeTodoPatch { raw: string; action: 'done' | 'reopen' | 'edit'; text?: string }
