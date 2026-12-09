/**
 * The `home` settings key (lib/home-settings.js): validation messages and the
 * effective value. Spec docs/plans/2026-10-28-home-today.md (D8, AC9).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateHomeSettings, resolveHomeSettings, HOME_DEFAULTS, HOME_PANEL_IDS,
} from '../scripts/dashboard/server/lib/home-settings.js';
import { validateSettings } from '../scripts/dashboard/server/routes/system/settings.js';

test('the defaults validate, and every panel id appears once', () => {
  assert.equal(validateHomeSettings(HOME_DEFAULTS), null);
  assert.deepEqual(HOME_DEFAULTS.panels.map((p) => p.id), HOME_PANEL_IDS);
});

test('morning time must be HH:MM', () => {
  assert.equal(validateHomeSettings({ googleRefreshAt: '25:00' }), 'Morning time must be HH:MM, 00:00-23:59');
  assert.equal(validateHomeSettings({ googleRefreshAt: '6:00' }), 'Morning time must be HH:MM, 00:00-23:59');
  assert.equal(validateHomeSettings({ googleRefreshAt: '05:30' }), null);
});

test('refusals name the field in words the owner can act on', () => {
  const cases = [
    [{ nope: 1 }, /unknown field "nope"/],
    [{ accounts: [{ email: 'x', label: 'X' }] }, /email address/],
    [{ accounts: [{ email: 'a@x.com', label: ' ' }] }, /needs a label/],
    [{ accounts: [{ email: 'a@x.com', label: 'A' }, { email: 'a@x.com', label: 'B' }] }, /listed twice/],
    [{ weather: { units: 'K' } }, /units must be F or C/],
    [{ weather: { mode: 'fixed' } }, /needs a latitude and a longitude/],
    [{ weather: { lat: 91 } }, /latitude must be a number between -90 and 90/],
    [{ tasks: { overdueDays: -1 } }, /0 to 3650/],
    [{ tasks: { overdueDays: 1.5 } }, /whole number/],
    [{ tasks: { lists: [''] } }, /list ids/],
    [{ todos: { cli: '' } }, /todo CLI path/],
    [{ panels: HOME_DEFAULTS.panels.slice(1) }, /exactly once/],
    [{ panels: [...HOME_DEFAULTS.panels, HOME_DEFAULTS.panels[0]] }, /exactly once/],
    [{ panels: HOME_DEFAULTS.panels.map((p, i) => (i === 0 ? { ...p, rows: 21 } : p)) }, /rows must be a whole number from 1 to 20/],
  ];
  for (const [val, re] of cases) assert.match(validateHomeSettings(val) || '', re, JSON.stringify(val));
});

test('a fixed location with coordinates is valid', () => {
  assert.equal(validateHomeSettings({ weather: { mode: 'fixed', lat: 38.55, lon: -97.27, label: 'Lakeside', units: 'F' } }), null);
});

test('resolve: absent fields take the defaults, null accounts come from the calendar config', () => {
  const s = resolveHomeSettings(undefined, ['owner@x.com', 'professor@y.org', 'owner@x.com']);
  assert.equal(s.googleRefreshAt, '06:00');
  assert.deepEqual(s.accounts, [{ email: 'owner@x.com', label: 'owner' }, { email: 'professor@y.org', label: 'professor' }]);
  assert.deepEqual(s.weather, HOME_DEFAULTS.weather);
  const partial = resolveHomeSettings({ weather: { units: 'C' } }, []);
  assert.equal(partial.weather.units, 'C');
  assert.equal(partial.weather.mode, 'last', 'a partial object keeps the other defaults');
});

test('resolve: a stored value that no longer validates is an error, not a silent default', () => {
  assert.throws(() => resolveHomeSettings({ googleRefreshAt: 'soon' }, []), /Stored home settings are invalid: Morning time/);
});

test('the settings route refuses a bad home value with the same message (AC9)', () => {
  assert.equal(validateSettings({ home: { googleRefreshAt: '25:00' } }), 'Morning time must be HH:MM, 00:00-23:59');
  assert.equal(validateSettings({ home: HOME_DEFAULTS }), null);
});

test('the settings route tells Home after a saved home value, and only then', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const express = (await import('express')).default;
  const settingsRouter = (await import('../scripts/dashboard/server/routes/system/settings.js')).default;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-home-settings-'));
  let saved = 0;
  const app = express();
  app.use(express.json());
  app.use('/api/settings', settingsRouter(dir, { onHomeSaved: () => { saved += 1; } }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const put = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await put({ home: { googleRefreshAt: '25:00' } })).status, 400);
    assert.equal(saved, 0, 'a refused value is not announced');
    assert.equal((await put({ location_enabled: true })).status, 200);
    assert.equal(saved, 0, 'another key is not announced');
    assert.equal((await put({ home: { googleRefreshAt: '05:30' } })).status, 200);
    assert.equal(saved, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'advanced-settings.json'), 'utf8')).home.googleRefreshAt, '05:30');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
