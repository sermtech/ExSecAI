/**
 * `sidebar_layout` -- where each page sits in the desktop sidebar (menu rows vs
 * the icon grid) and whether the Workspaces pane shows, ONE layout shared by
 * every device (owner decision D12, docs/design/calm-redesign/DESIGN.md).
 *
 * The client OWNS the default and the page list (`lib/nav-groups.ts`): this key
 * is absent until the owner first changes the layout, `null` clears it back to
 * the default, and the client drops routes it does not know. So the server
 * checks SHAPE only -- but it must check it, because an unlisted settings key
 * persists unchecked and every browser adopts this one on load.
 * `hidden_pages` stays the one hide list; this key never hides anything.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import settingsRouter, { validateSettings, DEFAULT_SETTINGS } from '../scripts/dashboard/server/routes/system/settings.js';

const layout = (over = {}) => ({
  menu: ['/', '/tasks', '/projects'],
  workspaces: { show: true, max: 8, split: null },
  ...over,
});
const ws = (over = {}) => layout({ workspaces: { show: true, max: 8, split: null, ...over } });

test('a well-formed layout is accepted, and null clears it', () => {
  assert.equal(validateSettings({ sidebar_layout: layout() }), null);
  assert.equal(validateSettings({ sidebar_layout: ws({ show: false, max: 15, split: 0.42 }) }), null);
  assert.equal(validateSettings({ sidebar_layout: layout({ menu: [] }) }), null);
  assert.equal(validateSettings({ sidebar_layout: null }), null);
});

test('must be an object with a menu array and a workspaces object', () => {
  assert.match(validateSettings({ sidebar_layout: [] }) || '', /sidebar_layout must be an object or null/);
  assert.match(validateSettings({ sidebar_layout: 'menu' }) || '', /sidebar_layout must be an object or null/);
  assert.match(validateSettings({ sidebar_layout: { workspaces: ws().workspaces } }) || '', /sidebar_layout.menu must be an array/);
  assert.match(validateSettings({ sidebar_layout: { menu: [] } }) || '', /sidebar_layout.workspaces must be an object/);
});

test('menu holds unique in-app routes', () => {
  assert.match(validateSettings({ sidebar_layout: layout({ menu: ['tasks'] }) }) || '', /sidebar_layout.menu\[0\] must be a route starting with "\/"/);
  assert.match(validateSettings({ sidebar_layout: layout({ menu: ['/', 7] }) }) || '', /sidebar_layout.menu\[1\] must be a route/);
  assert.match(validateSettings({ sidebar_layout: layout({ menu: ['/', '//evil.example'] }) }) || '', /menu\[1\] must be a route/);
  assert.match(validateSettings({ sidebar_layout: layout({ menu: ['/', '/tasks', '/tasks'] }) }) || '', /duplicate route "\/tasks"/);
  const many = Array.from({ length: 41 }, (_, i) => `/p${i}`);
  assert.match(validateSettings({ sidebar_layout: layout({ menu: many }) }) || '', /at most 40 routes/);
});

test('workspaces: show is a boolean, max an integer 3..15, split null or 0.05..0.95', () => {
  assert.match(validateSettings({ sidebar_layout: ws({ show: 'yes' }) }) || '', /sidebar_layout.workspaces.show must be a boolean/);
  assert.match(validateSettings({ sidebar_layout: ws({ max: 2 }) }) || '', /workspaces.max must be an integer from 3 to 15/);
  assert.match(validateSettings({ sidebar_layout: ws({ max: 16 }) }) || '', /workspaces.max must be an integer from 3 to 15/);
  assert.match(validateSettings({ sidebar_layout: ws({ max: 8.5 }) }) || '', /workspaces.max must be an integer/);
  assert.match(validateSettings({ sidebar_layout: ws({ split: 0.01 }) }) || '', /workspaces.split must be null or a number from 0.05 to 0.95/);
  assert.match(validateSettings({ sidebar_layout: ws({ split: '0.5' }) }) || '', /workspaces.split must be null or a number/);
  assert.match(validateSettings({ sidebar_layout: ws({ split: undefined }) }) || '', /workspaces.split must be null or a number/);
});

test('the server ships no default: absent means the client default layout', () => {
  assert.equal(Object.hasOwn(DEFAULT_SETTINGS, 'sidebar_layout'), false);
});

// A validator alone does not prove the key is reachable (routes/AGENTS.md):
// round-trip it through the real router.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-sbl-'));
const app = express();
app.use(express.json());
app.use('/api/settings', settingsRouter(configDir));
let server;
let base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/settings`;
});
after(() => {
  server.close();
  try { fs.rmSync(configDir, { recursive: true }); } catch { /* ignore */ }
});
const put = (body) => fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('PUT persists a layout and GET reads it back; a malformed one is 400 and lands nothing', async () => {
  const saved = ws({ max: 5, split: 0.6 });
  assert.equal((await put({ sidebar_layout: saved })).status, 200);
  assert.deepEqual((await (await fetch(base)).json()).sidebar_layout, saved);

  const bad = await put({ sidebar_layout: ws({ max: 99 }) });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /sidebar_layout.workspaces.max/);
  assert.deepEqual((await (await fetch(base)).json()).sidebar_layout, saved, 'the rejected write must not have landed');

  assert.equal((await put({ sidebar_layout: null })).status, 200);
  assert.equal((await (await fetch(base)).json()).sidebar_layout, null);
});
