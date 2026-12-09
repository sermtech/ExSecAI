/**
 * Home "Today" service: owns the page's one snapshot (Google agenda/tasks/mail,
 * weather, todos), when each source is read, and the edits Home may make.
 * Spec + decisions: docs/plans/2026-10-28-home-today.md. Wire shape:
 * client/src/lib/types/home.ts (HomeSnapshot).
 *
 * PACING (the reason this file exists):
 *   - Google is read AT MOST ONCE A DAY automatically, at the owner's morning
 *     time (`home.googleRefreshAt`), plus on demand (`refresh()`), plus once on a
 *     first boot that has nothing cached. A once-a-minute tick asks
 *     `shouldAutoRead` -- so a changed time, a missed morning and midnight need
 *     no re-arming. The read is persisted (`saveCache`), so a restart neither
 *     loses it nor reads again.
 *   - An edit (task tick/edit/add) does NOT re-read Google: the cached row is
 *     patched from the task Google returns from the write.
 *   - Weather: every 30 minutes. Todos: at start, when TODO.md changes
 *     (`todosChanged()`, wired to a file watcher), and after each write.
 *
 * Every dependency is injected (index.js wires the real ones), so the pacing is
 * tested with a fake clock: test/home-service.test.js.
 */
import { EventEmitter } from 'node:events';
import { resolveHomeSettings } from './home-settings.js';
import {
  shouldAutoRead, nextAutoAt, buildBatch, shapeAccount, shapeTask, filterTasks,
  mergeAgenda, mergeMail, localDate,
} from './home-google.js';
import { resolveWeatherLocation } from './home-weather.js';
import { composeTodoLine } from './home-todos.js';

const WEATHER_EVERY_MS = 30 * 60_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const NO_LOCATION = 'No location yet: turn on location on your phone, or set a fixed place in Settings > Home';

export class HomeService {
  /**
   * @param {object} deps
   * @param {() => Promise<any>} deps.loadSettings - the stored `home` value (may be undefined)
   * @param {() => string[]} deps.calendarAccounts - accounts named in the calendar config
   * @param {(reqs: {command: string, args: object}[]) => Promise<any[]>} deps.runBatch - google-all batch
   * @param {(loc: {lat: number, lon: number, place: string}, units: string) => Promise<any>} deps.fetchWeather
   * @param {() => Promise<any>} deps.readLastLocation - MEMORY/last-location.json or null
   * @param {(cli: string|null) => Promise<any>} deps.readTodos
   * @param {(args: object) => Promise<void>} deps.writeTodo
   * @param {() => Promise<any>} deps.loadCache
   * @param {(obj: object) => Promise<void>} deps.saveCache
   * @param {() => Date} [deps.now]
   */
  constructor(deps) {
    this.d = deps;
    this.now = deps.now || (() => new Date());
    this.events = new EventEmitter();
    this.google = { lastAttemptAt: null, lastAutoDate: null, accounts: {} };
    this.weather = { asOf: null, error: null, attemptAt: null, key: null, data: null };
    this.todos = { asOf: null, error: null, openCount: 0, items: [], file: 'MEMORY/TODO.md', cli: undefined };
    this._googleRun = null;
    this._timer = null;
  }

  async settings() {
    return resolveHomeSettings(await this.d.loadSettings(), this.d.calendarAccounts());
  }

  /** Load the cache, run the first tick, then tick every `tickMs` (0 = no timer, for tests). */
  async start({ tickMs = 60_000 } = {}) {
    const cached = await this.d.loadCache();
    if (cached?.google) this.google = { ...this.google, ...cached.google };
    if (cached?.weather) this.weather = { ...this.weather, ...cached.weather };
    await this.tick();
    if (tickMs > 0) {
      this._timer = setInterval(() => {
        this.tick().catch((err) => console.error('[home] tick failed:', err.message));
      }, tickMs);
      this._timer.unref?.();
    }
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async tick() {
    const s = await this.settings();
    const now = this.now();
    if (shouldAutoRead(now, s.googleRefreshAt, this.google.lastAutoDate)) {
      await this._readGoogle('auto');
    } else if (!this.google.lastAttemptAt) {
      await this._readGoogle('boot');
    }
    await this._maybeWeather(s);
    if (this.todos.cli !== s.todos.cli) await this._readTodos(s.todos.cli);
  }

  /** The `home` settings were saved: apply now (weather place, todo CLI, panels) rather than at the next tick. */
  async settingsChanged() {
    await this.tick();
    this._emit();
  }

  isRefreshing() {
    return this._googleRun !== null;
  }

  /** On-demand read (the Refresh button). A second call joins the running read. */
  refresh() {
    return this._readGoogle('manual');
  }

  _readGoogle(kind) {
    if (this._googleRun) return this._googleRun;
    this._googleRun = this._doReadGoogle(kind).finally(() => {
      this._googleRun = null;
      this._emit();
    });
    this._emit();
    return this._googleRun;
  }

  async _doReadGoogle(kind) {
    const s = await this.settings();
    const now = this.now();
    const nowIso = now.toISOString();
    this.google.lastAttemptAt = nowIso;
    // Stamped before the read: a failed automatic read still spends the day,
    // so a dead token is not retried every minute (Refresh retries on demand).
    if (kind === 'auto') this.google.lastAutoDate = localDate(now);
    const accounts = s.accounts;
    let results = null;
    let batchError = null;
    try {
      results = accounts.length ? await this.d.runBatch(buildBatch(accounts, now)) : [];
    } catch (err) {
      batchError = err.message;
    }
    accounts.forEach(({ email }, i) => {
      const prev = this.google.accounts[email] || { slice: null, error: null };
      if (batchError) { this.google.accounts[email] = { ...prev, error: batchError }; return; }
      const r = shapeAccount(email, results.slice(i * 3, i * 3 + 3), nowIso);
      this.google.accounts[email] = r.ok ? { slice: r.slice, error: null } : { ...prev, error: r.error };
    });
    await this._save();
  }

  async _maybeWeather(s) {
    const w = s.weather;
    if (!w.enabled) {
      if (this.weather.data || this.weather.error) { this.weather = { asOf: null, error: null, attemptAt: null, key: null, data: null }; this._emit(); }
      return;
    }
    const loc = resolveWeatherLocation(w, await this.d.readLastLocation());
    if (!loc) {
      if (this.weather.error !== NO_LOCATION) { this.weather = { ...this.weather, error: NO_LOCATION }; this._emit(); }
      return;
    }
    const key = `${loc.lat},${loc.lon},${loc.place},${w.units}`;
    const age = this.weather.attemptAt ? this.now().getTime() - new Date(this.weather.attemptAt).getTime() : Infinity;
    if (key === this.weather.key && age < WEATHER_EVERY_MS) return;
    const attemptAt = this.now().toISOString();
    try {
      const data = await this.d.fetchWeather(loc, w.units);
      this.weather = { asOf: attemptAt, error: null, attemptAt, key, data };
    } catch (err) {
      this.weather = { ...this.weather, error: err.message, attemptAt, key };
    }
    await this._save();
  }

  async _readTodos(cli) {
    this.todos.cli = cli;
    try {
      const t = await this.d.readTodos(cli);
      this.todos = { ...this.todos, ...t, asOf: this.now().toISOString(), error: null };
    } catch (err) {
      this.todos = { ...this.todos, error: err.message };
    }
    this._emit();
  }

  /** TODO.md changed on disk (agents and hand edits included). */
  async todosChanged() {
    const s = await this.settings();
    await this._readTodos(s.todos.cli);
  }

  async snapshot() {
    const s = await this.settings();
    const now = this.now();
    const slices = s.accounts.map((a) => this.google.accounts[a.email]?.slice).filter(Boolean);
    const { tasks, tasksTotal, overdueHidden } = filterTasks(slices.flatMap((x) => x.tasks), s.tasks, now);
    const { cli, ...todos } = this.todos;
    const { attemptAt, key, ...weather } = this.weather;
    return {
      settings: s,
      google: {
        refreshing: this.isRefreshing(),
        lastAttemptAt: this.google.lastAttemptAt,
        nextAutoAt: nextAutoAt(now, s.googleRefreshAt, this.google.lastAutoDate).toISOString(),
        accounts: s.accounts.map((a) => ({
          email: a.email,
          label: a.label,
          asOf: this.google.accounts[a.email]?.slice?.asOf ?? null,
          error: this.google.accounts[a.email]?.error ?? null,
        })),
        agenda: mergeAgenda(slices),
        tasks,
        tasksTotal,
        overdueHidden,
        taskLists: slices.flatMap((x) => x.lists),
        mail: mergeMail(slices),
        unread: slices.map((x) => x.unread),
      },
      weather: s.weather.enabled
        ? { ...weather, noLocation: weather.error === NO_LOCATION }
        : { asOf: null, error: null, data: null, noLocation: false },
      todos,
    };
  }

  // ---- edits (AC7, AC8) ----

  async _account(email) {
    const s = await this.settings();
    if (!s.accounts.some((a) => a.email === email)) throw new HomeInputError(`${email} is not one of the Home accounts`);
    const st = this.google.accounts[email];
    if (!st?.slice) throw new HomeInputError(`${email} has not been read yet; press Refresh first`);
    return st.slice;
  }

  async _write(command, args) {
    const [r] = await this.d.runBatch([{ command, args }]);
    if (!r || r.status !== 'success') throw new Error(r?.error || `${command} gave no result`);
    return r.data;
  }

  /** @param {string} id @param {{account: string, listId: string, status?: string, title?: string, due?: string|null}} body */
  async patchTask(id, body) {
    const { account, listId, status, title, due } = body || {};
    if (typeof listId !== 'string' || !listId) throw new HomeInputError('listId is required');
    const slice = await this._account(account);
    const args = { account, task_id: id, tasklist_id: listId };
    if (status !== undefined) {
      if (status !== 'needsAction' && status !== 'completed') throw new HomeInputError('status must be needsAction or completed');
      args.status = status;
    }
    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim()) throw new HomeInputError('A task needs a title');
      args.title = title.trim();
    }
    if (due === null) throw new HomeInputError('Clearing a due date is not supported from Home; open the task in Google Tasks');
    if (due !== undefined) {
      if (typeof due !== 'string' || !DATE.test(due)) throw new HomeInputError('Due date must be YYYY-MM-DD');
      args.due = `${due}T00:00:00.000Z`;
    }
    if (Object.keys(args).length === 3) throw new HomeInputError('Nothing to change');
    const result = await this._write('tasks-update', args);
    const i = slice.tasks.findIndex((t) => t.id === id && t.listId === listId);
    const prev = i >= 0 ? slice.tasks[i] : { id, account, listId, listTitle: this._listTitle(slice, listId), notes: null, webViewLink: null };
    const next = {
      ...prev,
      title: result.title ?? prev.title,
      status: result.status === 'completed' ? 'completed' : 'needsAction',
      due: result.due !== undefined ? (result.due ? String(result.due).slice(0, 10) : null) : prev.due,
    };
    if (i >= 0) slice.tasks[i] = next; else slice.tasks.push(next);
    await this._save();
    return next;
  }

  /** @param {{account: string, listId: string, title: string, due?: string|null}} body */
  async createTask(body) {
    const { account, listId, title, due } = body || {};
    if (typeof listId !== 'string' || !listId) throw new HomeInputError('listId is required');
    if (typeof title !== 'string' || !title.trim()) throw new HomeInputError('A task needs a title');
    if (due !== undefined && due !== null && (typeof due !== 'string' || !DATE.test(due))) throw new HomeInputError('Due date must be YYYY-MM-DD');
    const slice = await this._account(account);
    const args = { account, tasklist_id: listId, title: title.trim() };
    if (due) args.due = `${due}T00:00:00.000Z`;
    const result = await this._write('tasks-create', args);
    const task = shapeTask({ ...result, listId, listTitle: this._listTitle(slice, listId) }, account);
    slice.tasks.push(task);
    await this._save();
    return task;
  }

  _listTitle(slice, listId) {
    const l = slice.lists.find((x) => x.id === listId);
    if (!l) throw new HomeInputError(`Unknown task list ${listId}`);
    return l.title;
  }

  async addTodo(text) {
    let line;
    try { line = composeTodoLine(text, localDate(this.now())); } catch (err) { throw new HomeInputError(err.message); }
    const s = await this.settings();
    await this.d.writeTodo({ cli: s.todos.cli, action: 'add', line });
    await this._readTodos(s.todos.cli);
    return this.todos;
  }

  /** @param {{raw: string, action: 'done'|'reopen'|'edit', text?: string}} body */
  async patchTodo(body) {
    const { raw, action, text } = body || {};
    if (typeof raw !== 'string' || !raw.trim()) throw new HomeInputError('raw (the current line) is required');
    if (!['done', 'reopen', 'edit'].includes(action)) throw new HomeInputError('action must be done, reopen or edit');
    if (action === 'edit') {
      if (typeof text !== 'string' || !text.trim()) throw new HomeInputError('A todo cannot be empty');
      if (/[\r\n]/.test(text)) throw new HomeInputError('A todo must be one line');
    }
    const s = await this.settings();
    await this.d.writeTodo({ cli: s.todos.cli, action, raw, text: action === 'edit' ? text.trim() : undefined });
    await this._readTodos(s.todos.cli);
    return this.todos;
  }

  async _save() {
    await this.d.saveCache({ google: this.google, weather: this.weather });
    this._emit();
  }

  _emit() {
    this.events.emit('change');
  }
}

/** A request the route answers with 400 (bad input), as opposed to a failed write (502). */
export class HomeInputError extends Error {}
