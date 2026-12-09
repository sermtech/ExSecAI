/**
 * Home "Today" service (lib/home-service.js): the once-a-day Google read and its
 * failure modes, refresh, the persisted cache, edits without a re-read, weather
 * pacing and the todos source. Every dependency is injected: fake clock, fake
 * google-all batch, fake weather, fake manager CLI, in-memory cache.
 * Spec docs/plans/2026-10-28-home-today.md (D1-D5, AC1-AC5, AC7, AC8, AC10).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeService } from '../scripts/dashboard/server/lib/home-service.js';

const A = 'a@x.com';
const B = 'b@y.org';

function ok(data) { return { status: 'success', data }; }
function accountAnswer(tag) {
  return [
    ok({ events: [{ id: `e-${tag}`, summary: `Event ${tag}`, start: '2026-10-28T09:30:00-04:00', end: '2026-10-28T10:00:00-04:00', htmlLink: `https://cal/${tag}`, calendarId: 'primary', calendarSummary: 'Me' }] }),
    ok({ tasks: [{ id: `t-${tag}`, title: `Task ${tag}`, status: 'needsAction', due: '2026-10-28T00:00:00.000Z', listId: 'L1', listTitle: 'NOW', webViewLink: `https://tasks/${tag}` }], lists: [{ id: 'L1', title: 'NOW' }] }),
    ok({ messages: [{ id: `m-${tag}`, threadId: `th-${tag}`, from: 'X', subject: `Mail ${tag}`, snippet: '', date: '2026-10-28T07:00:00Z' }] }),
  ];
}

function setup({ now = '2026-10-28T09:10', cache = null, home = {}, batch, weather, location = { latitude: 38.4, longitude: -97.6, place: 'Springfield, MA' }, todos } = {}) {
  const clock = { t: new Date(now) };
  const calls = { batch: [], weather: 0, todosRead: 0, todoWrites: [], saved: [] };
  let stored = cache;
  const svc = new HomeService({
    loadSettings: async () => home,
    calendarAccounts: () => [A, B],
    runBatch: async (reqs) => {
      calls.batch.push(reqs);
      if (batch) return batch(reqs, calls.batch.length);
      if (reqs[0].command.startsWith('store-')) return [...accountAnswer('a'), ...accountAnswer('b')];
      return [ok({ id: reqs[0].args.task_id || 'new', title: reqs[0].args.title || 'Task a', status: reqs[0].args.status || 'needsAction', ...(reqs[0].args.due ? { due: reqs[0].args.due } : {}) })];
    },
    fetchWeather: async (loc, units) => {
      calls.weather += 1;
      if (weather) return weather(loc, units);
      return { place: loc.place, lat: loc.lat, lon: loc.lon, units, current: { temp: 48, code: 2, text: 'Partly cloudy' }, today: { high: 58, low: 39, precipMax: 10 }, hours: [], link: 'https://w' };
    },
    readLastLocation: async () => location,
    readTodos: async (cli) => {
      calls.todosRead += 1;
      if (todos) return todos(cli);
      if (!cli) throw new Error('The todo CLI is not set');
      return { openCount: 1, items: [{ line: 3, raw: '- [ ] One', text: 'One', route: null, why: null, date: null, who: null, done: false }], file: 'MEMORY/TODO.md' };
    },
    writeTodo: async (args) => { calls.todoWrites.push(args); },
    loadCache: async () => stored,
    saveCache: async (obj) => { stored = JSON.parse(JSON.stringify(obj)); calls.saved.push(stored); },
    now: () => clock.t,
  });
  return { svc, clock, calls, cache: () => stored, advance: (iso) => { clock.t = new Date(iso); } };
}

const storeReads = (calls) => calls.batch.filter((r) => r[0].command.startsWith('store-')).length;

test('first boot with nothing cached reads once, without spending the day\'s automatic read', async () => {
  const t = setup({ now: '2026-10-28T03:00' });
  await t.svc.start({ tickMs: 0 });
  assert.equal(storeReads(t.calls), 1);
  t.advance('2026-10-28T05:59'); await t.svc.tick();
  assert.equal(storeReads(t.calls), 1, 'nothing more before the slot');
  t.advance('2026-10-28T06:00'); await t.svc.tick();
  assert.equal(storeReads(t.calls), 2, 'the morning read still happens');
});

test('AC1: one batch for every account; no Google calls between morning reads', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: '2026-10-27T10:00:00.000Z', lastAutoDate: '2026-10-27', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  assert.equal(storeReads(t.calls), 1);
  assert.equal(t.calls.batch[0].length, 6, 'three reads x two accounts, one process');
  for (const h of ['08:00', '12:00', '18:00', '23:59']) { t.advance(`2026-10-28T${h}`); await t.svc.tick(); }
  assert.equal(storeReads(t.calls), 1);
  const s = await t.svc.snapshot();
  assert.deepEqual(s.google.agenda.map((e) => e.id), ['e-a', 'e-b']);
  assert.equal(s.google.mail.length, 2);
  assert.equal(new Date(s.google.nextAutoAt).getTime(), new Date('2026-10-29T06:00').getTime());
});

test('AC3/AC4: a restart after today\'s read reads nothing and shows the same data and time', async () => {
  const first = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } } });
  await first.svc.start({ tickMs: 0 });
  const before = await first.svc.snapshot();
  const again = setup({ now: '2026-10-28T09:10', cache: first.cache() });
  await again.svc.start({ tickMs: 0 });
  assert.equal(storeReads(again.calls), 0);
  const after = await again.svc.snapshot();
  assert.deepEqual(after.google.accounts, before.google.accounts);
  assert.deepEqual(after.google.agenda, before.google.agenda);
});

test('AC3: a missed morning is read once at boot', async () => {
  const t = setup({ now: '2026-10-28T09:10', cache: { google: { lastAttemptAt: '2026-10-27T10:00:00.000Z', lastAutoDate: '2026-10-27', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  t.advance('2026-10-28T09:11'); await t.svc.tick();
  assert.equal(storeReads(t.calls), 1);
});

test('AC2: refresh reads now, and a second click joins the running read', async () => {
  const t = setup({ now: '2026-10-28T09:10', cache: { google: { lastAttemptAt: '2026-10-28T06:00:00.000Z', lastAutoDate: '2026-10-28', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  assert.equal(storeReads(t.calls), 0);
  let refreshing;
  t.svc.events.on('change', () => { if (refreshing === undefined) refreshing = t.svc.isRefreshing(); });
  const p1 = t.svc.refresh();
  const p2 = t.svc.refresh();
  await Promise.all([p1, p2]);
  assert.equal(storeReads(t.calls), 1);
  assert.equal(refreshing, true, 'a change is emitted while refreshing');
  const s = await t.svc.snapshot();
  assert.equal(s.google.refreshing, false);
  assert.ok(s.google.accounts.every((a) => a.asOf && !a.error));
  t.advance('2026-10-28T12:00'); await t.svc.tick();
  assert.equal(storeReads(t.calls), 1, 'refresh did not reset the day');
});

test('AC5: one account failing keeps its last good data, labelled with its own time', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } },
    batch: (_reqs, n) => (n === 1 ? [...accountAnswer('a'), ...accountAnswer('b')]
      : [{ status: 'error', error: 'invalid_grant' }, ...accountAnswer('a2').slice(1), ...accountAnswer('b2')]) });
  await t.svc.start({ tickMs: 0 });
  const firstAsOf = (await t.svc.snapshot()).google.accounts.find((a) => a.email === A).asOf;
  t.advance('2026-10-28T09:00');
  await t.svc.refresh();
  const s = await t.svc.snapshot();
  const a = s.google.accounts.find((x) => x.email === A);
  const b = s.google.accounts.find((x) => x.email === B);
  assert.equal(a.error, 'invalid_grant');
  assert.equal(a.asOf, firstAsOf, 'old time kept, never relabelled as fresh');
  assert.ok(s.google.agenda.some((e) => e.id === 'e-a'), 'last good data still shown');
  assert.equal(b.error, null);
  assert.notEqual(b.asOf, firstAsOf);
});

test('AC5: the whole batch failing marks every account and keeps every slice', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } },
    batch: (_reqs, n) => { if (n === 1) return [...accountAnswer('a'), ...accountAnswer('b')]; throw new Error('google-all batch exited 1: boom'); } });
  await t.svc.start({ tickMs: 0 });
  await t.svc.refresh();
  const s = await t.svc.snapshot();
  assert.ok(s.google.accounts.every((a) => a.error === 'google-all batch exited 1: boom'));
  assert.equal(s.google.agenda.length, 2);
});

test('AC7: ticking a task writes to Google and patches the row without a re-read; Undo reopens', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  const done = await t.svc.patchTask('t-a', { account: A, listId: 'L1', status: 'completed' });
  assert.equal(done.status, 'completed');
  assert.equal(done.webViewLink, 'https://tasks/a', 'the cached link survives the patch');
  const write = t.calls.batch.at(-1)[0];
  assert.deepEqual(write, { command: 'tasks-update', args: { account: A, task_id: 't-a', tasklist_id: 'L1', status: 'completed' } });
  assert.equal(storeReads(t.calls), 1, 'no re-read');
  assert.equal((await t.svc.snapshot()).google.tasks.find((x) => x.id === 't-a').status, 'completed');
  assert.equal(t.cache().google.accounts[A].slice.tasks.find((x) => x.id === 't-a').status, 'completed', 'persisted');
  await t.svc.patchTask('t-a', { account: A, listId: 'L1', status: 'needsAction' });
  assert.equal((await t.svc.snapshot()).google.tasks.find((x) => x.id === 't-a').status, 'needsAction');
});

test('AC7: title and due edits, and a new task, land in the cached list', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  await t.svc.patchTask('t-a', { account: A, listId: 'L1', title: 'Renamed', due: '2026-10-30' });
  assert.deepEqual(t.calls.batch.at(-1)[0].args, { account: A, task_id: 't-a', tasklist_id: 'L1', title: 'Renamed', due: '2026-10-30T00:00:00.000Z' });
  const row = (await t.svc.snapshot()).google.tasks.find((x) => x.id === 't-a');
  assert.equal(row.title, 'Renamed');
  assert.equal(row.due, '2026-10-30');
  const created = await t.svc.createTask({ account: A, listId: 'L1', title: 'Brand new', due: '2026-10-29' });
  assert.deepEqual(t.calls.batch.at(-1)[0], { command: 'tasks-create', args: { account: A, tasklist_id: 'L1', title: 'Brand new', due: '2026-10-29T00:00:00.000Z' } });
  assert.equal(created.listTitle, 'NOW');
  assert.ok((await t.svc.snapshot()).google.tasks.some((x) => x.title === 'Brand new'));
});

test('AC7: a failed write changes nothing and says why', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } },
    batch: (reqs) => (reqs[0].command.startsWith('store-') ? [...accountAnswer('a'), ...accountAnswer('b')] : [{ status: 'error', error: 'Task not found' }]) });
  await t.svc.start({ tickMs: 0 });
  await assert.rejects(t.svc.patchTask('t-a', { account: A, listId: 'L1', status: 'completed' }), /Task not found/);
  assert.equal((await t.svc.snapshot()).google.tasks.find((x) => x.id === 't-a').status, 'needsAction');
});

test('edits are checked at the boundary', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  await assert.rejects(t.svc.patchTask('t-a', { account: 'z@z.com', listId: 'L1', status: 'completed' }), /not one of the Home accounts/);
  await assert.rejects(t.svc.patchTask('t-a', { account: A, listId: 'L1', status: 'done' }), /status must be/);
  await assert.rejects(t.svc.patchTask('t-a', { account: A, listId: 'L1', due: null }), /Clearing a due date/);
  await assert.rejects(t.svc.patchTask('t-a', { account: A, listId: 'L1', due: '28/10/2026' }), /YYYY-MM-DD/);
  await assert.rejects(t.svc.patchTask('t-a', { account: A, listId: 'L1' }), /Nothing to change/);
  await assert.rejects(t.svc.createTask({ account: A, listId: 'L1', title: ' ' }), /needs a title/);
});

test('weather: fetched at start, not again within 30 minutes, again after; disabled = none', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } } });
  await t.svc.start({ tickMs: 0 });
  assert.equal(t.calls.weather, 1);
  t.advance('2026-10-28T06:20'); await t.svc.tick();
  assert.equal(t.calls.weather, 1);
  t.advance('2026-10-28T06:31'); await t.svc.tick();
  assert.equal(t.calls.weather, 2);
  const s = await t.svc.snapshot();
  assert.equal(s.weather.data.place, 'Springfield');
  const off = setup({ home: { weather: { enabled: false } } });
  await off.svc.start({ tickMs: 0 });
  assert.equal(off.calls.weather, 0);
  assert.equal((await off.svc.snapshot()).weather.data, null);
});

test('AC10: no location known is said plainly; a weather failure keeps the last good card', async () => {
  const none = setup({ location: null });
  await none.svc.start({ tickMs: 0 });
  const nw = (await none.svc.snapshot()).weather;
  assert.equal(nw.error, 'No location yet: turn on location on your phone, or set a fixed place in Settings > Home');
  assert.equal(nw.noLocation, true);
  let fail = false;
  const t = setup({ now: '2026-10-28T06:00', weather: (loc, units) => { if (fail) throw new Error('Open-Meteo answered 503'); return { place: loc.place, lat: 1, lon: 2, units, current: { temp: 50, code: 0, text: 'Clear' }, today: { high: 1, low: 0, precipMax: 0 }, hours: [], link: 'x' }; } });
  await t.svc.start({ tickMs: 0 });
  fail = true;
  t.advance('2026-10-28T07:00'); await t.svc.tick();
  const w = (await t.svc.snapshot()).weather;
  assert.equal(w.error, 'Open-Meteo answered 503');
  assert.equal(w.noLocation, false);
  assert.equal(w.data.current.temp, 50);
});

test('AC8: todos read at start, on change, after a write; an unset CLI is the panel error', async () => {
  const t = setup({ home: { todos: { cli: 'E:/M/manager.py' } } });
  await t.svc.start({ tickMs: 0 });
  assert.equal(t.calls.todosRead, 1);
  assert.equal((await t.svc.snapshot()).todos.openCount, 1);
  await t.svc.todosChanged();
  assert.equal(t.calls.todosRead, 2);
  await t.svc.patchTodo({ raw: '- [ ] One', action: 'done' });
  assert.deepEqual(t.calls.todoWrites[0], { cli: 'E:/M/manager.py', action: 'done', raw: '- [ ] One', text: undefined });
  assert.equal(t.calls.todosRead, 3);
  await t.svc.addTodo('Buy milk');
  assert.deepEqual(t.calls.todoWrites[1], { cli: 'E:/M/manager.py', action: 'add', line: 'Buy milk | added on Home | 2026-10-28 owner' });
  await assert.rejects(t.svc.patchTodo({ raw: '- [ ] One', action: 'edit', text: '' }), /cannot be empty/);
  await assert.rejects(t.svc.patchTodo({ raw: '', action: 'done' }), /raw/);

  const unset = setup();
  await unset.svc.start({ tickMs: 0 });
  assert.match((await unset.svc.snapshot()).todos.error, /todo CLI is not set/);
});

test('snapshot carries the effective settings and every task list', async () => {
  const t = setup({ now: '2026-10-28T06:00', cache: { google: { lastAttemptAt: null, lastAutoDate: '2026-10-27', accounts: {} } }, home: { googleRefreshAt: '05:30' } });
  await t.svc.start({ tickMs: 0 });
  const s = await t.svc.snapshot();
  assert.equal(s.settings.googleRefreshAt, '05:30');
  assert.deepEqual(s.settings.accounts.map((a) => a.email), [A, B]);
  assert.deepEqual(s.google.taskLists, [{ account: A, id: 'L1', title: 'NOW' }, { account: B, id: 'L1', title: 'NOW' }]);
});

test('no accounts: no google-all process at all', async () => {
  const t = setup({ home: { accounts: [] } });
  await t.svc.start({ tickMs: 0 });
  await t.svc.refresh();
  assert.equal(t.calls.batch.length, 0);
});

test('AC9: a saved setting applies at once, without waiting for the next tick', async () => {
  const home = { weather: { enabled: false } };
  const t = setup({ home });
  await t.svc.start({ tickMs: 0 });
  assert.equal(t.calls.weather, 0);
  home.weather.enabled = true;
  let changed = 0;
  t.svc.events.on('change', () => { changed += 1; });
  await t.svc.settingsChanged();
  assert.equal(t.calls.weather, 1);
  assert.ok(changed >= 1, 'the page is told');
});
