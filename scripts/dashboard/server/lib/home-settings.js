/**
 * The `home` key of advanced-settings.json: the Home "Today" page's settings
 * (spec docs/plans/2026-10-28-home-today.md, D8/AC9). PURE -- imported by the
 * settings route's validator and by home-service.js, so the two cannot disagree
 * about what a valid value is or what an absent field means.
 *
 * Shape mirrored for the client in client/src/lib/types/home.ts (HomeSettings).
 */

export const HOME_PANEL_IDS = ['agenda', 'mail', 'tasks', 'todos', 'links', 'projects'];

export const HOME_DEFAULTS = Object.freeze({
  googleRefreshAt: '06:00',
  accounts: null,
  weather: { enabled: true, mode: 'last', lat: null, lon: null, label: null, units: 'F' },
  tasks: { lists: [], overdueDays: 14, includeUndated: false },
  todos: { cli: null },
  panels: [
    { id: 'agenda', visible: true, rows: 6 },
    { id: 'mail', visible: true, rows: 5 },
    { id: 'tasks', visible: true, rows: 5 },
    { id: 'todos', visible: true, rows: 4 },
    { id: 'links', visible: true, rows: 6 },
    // Not built yet (spec plan step 6); hidden until it is.
    { id: 'projects', visible: false, rows: 4 },
  ],
});

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const KEYS = ['googleRefreshAt', 'accounts', 'weather', 'tasks', 'todos', 'panels'];

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v);

function unknownKey(obj, allowed, where) {
  const bad = Object.keys(obj).find((k) => !allowed.includes(k));
  return bad ? `${where} has an unknown field "${bad}"` : null;
}

/**
 * Validate a `home` value (whole or partial). Returns an error message naming
 * the field, or null. Absent fields are fine: they resolve to the defaults.
 * @param {any} val
 * @returns {string | null}
 */
export function validateHomeSettings(val) {
  if (!isObj(val)) return 'home must be an object';
  const unk = unknownKey(val, KEYS, 'home');
  if (unk) return unk;

  if (val.googleRefreshAt !== undefined
      && (typeof val.googleRefreshAt !== 'string' || !HHMM.test(val.googleRefreshAt))) {
    return 'Morning time must be HH:MM, 00:00-23:59';
  }

  if (val.accounts !== undefined && val.accounts !== null) {
    if (!Array.isArray(val.accounts)) return 'home.accounts must be a list or null';
    const seen = new Set();
    for (const a of val.accounts) {
      if (!isObj(a) || typeof a.email !== 'string' || !a.email.includes('@')) {
        return 'Each account needs an email address';
      }
      if (typeof a.label !== 'string' || !a.label.trim()) return `Account ${a.email} needs a label`;
      const u = unknownKey(a, ['email', 'label'], `Account ${a.email}`);
      if (u) return u;
      if (seen.has(a.email)) return `Account ${a.email} is listed twice`;
      seen.add(a.email);
    }
  }

  if (val.weather !== undefined) {
    const w = val.weather;
    if (!isObj(w)) return 'home.weather must be an object';
    const u = unknownKey(w, ['enabled', 'mode', 'lat', 'lon', 'label', 'units'], 'home.weather');
    if (u) return u;
    if (w.enabled !== undefined && typeof w.enabled !== 'boolean') return 'Weather on/off must be true or false';
    if (w.mode !== undefined && w.mode !== 'last' && w.mode !== 'fixed') {
      return 'Weather location must be "last" (phone) or "fixed"';
    }
    if (w.units !== undefined && w.units !== 'F' && w.units !== 'C') return 'Weather units must be F or C';
    for (const { k, lim } of [{ k: 'lat', lim: 90 }, { k: 'lon', lim: 180 }]) {
      const v = w[k];
      if (v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > lim)) {
        return `Weather ${k === 'lat' ? 'latitude' : 'longitude'} must be a number between -${lim} and ${lim}`;
      }
    }
    if (w.label !== undefined && w.label !== null && typeof w.label !== 'string') return 'Weather place name must be text';
    if (w.mode === 'fixed' && (typeof w.lat !== 'number' || typeof w.lon !== 'number')) {
      return 'A fixed weather location needs a latitude and a longitude';
    }
  }

  if (val.tasks !== undefined) {
    const t = val.tasks;
    if (!isObj(t)) return 'home.tasks must be an object';
    const u = unknownKey(t, ['lists', 'overdueDays', 'includeUndated'], 'home.tasks');
    if (u) return u;
    if (t.lists !== undefined && (!Array.isArray(t.lists) || t.lists.some((x) => typeof x !== 'string' || !x))) {
      return 'Task lists must be a list of list ids';
    }
    if (t.overdueDays !== undefined && (!isInt(t.overdueDays) || t.overdueDays < 0 || t.overdueDays > 3650)) {
      return 'Overdue days must be a whole number from 0 to 3650';
    }
    if (t.includeUndated !== undefined && typeof t.includeUndated !== 'boolean') {
      return 'Include undated tasks must be true or false';
    }
  }

  if (val.todos !== undefined) {
    const t = val.todos;
    if (!isObj(t)) return 'home.todos must be an object';
    const u = unknownKey(t, ['cli'], 'home.todos');
    if (u) return u;
    if (t.cli !== undefined && t.cli !== null && (typeof t.cli !== 'string' || !t.cli.trim())) {
      return 'The todo CLI path must be text or empty';
    }
  }

  if (val.panels !== undefined) {
    if (!Array.isArray(val.panels)) return 'home.panels must be a list';
    const ids = [];
    for (const p of val.panels) {
      if (!isObj(p) || !HOME_PANEL_IDS.includes(p.id)) {
        return `Panel must be one of ${HOME_PANEL_IDS.join(', ')}`;
      }
      const u = unknownKey(p, ['id', 'visible', 'rows'], `Panel ${p.id}`);
      if (u) return u;
      if (typeof p.visible !== 'boolean') return `Panel ${p.id}: visible must be true or false`;
      if (!isInt(p.rows) || p.rows < 1 || p.rows > 20) return `Panel ${p.id}: rows must be a whole number from 1 to 20`;
      ids.push(p.id);
    }
    const missing = HOME_PANEL_IDS.filter((id) => !ids.includes(id));
    if (missing.length || ids.length !== HOME_PANEL_IDS.length) {
      return `Panels must list each of ${HOME_PANEL_IDS.join(', ')} exactly once`;
    }
  }
  return null;
}

/**
 * The effective settings: defaults filled field by field, and a null `accounts`
 * resolved to every account the calendar config names (label = part before "@").
 * A stored value that no longer validates is an error, not a silent default.
 * @param {any} raw - the stored `home` value (may be undefined)
 * @param {string[]} calendarAccounts
 */
export function resolveHomeSettings(raw, calendarAccounts) {
  const stored = raw === undefined || raw === null ? {} : raw;
  const err = validateHomeSettings(stored);
  if (err) throw new Error(`Stored home settings are invalid: ${err}`);
  const d = HOME_DEFAULTS;
  const accounts = stored.accounts
    ?? [...new Set(calendarAccounts)].map((email) => ({ email, label: email.split('@')[0] }));
  return {
    googleRefreshAt: stored.googleRefreshAt ?? d.googleRefreshAt,
    accounts,
    weather: { ...d.weather, ...(stored.weather || {}) },
    tasks: { ...d.tasks, ...(stored.tasks || {}) },
    todos: { ...d.todos, ...(stored.todos || {}) },
    panels: (stored.panels ?? d.panels).map((p) => ({ ...p })),
  };
}
