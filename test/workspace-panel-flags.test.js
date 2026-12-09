/**
 * A workspace's side-panel flags, `pinned` (Pin to top) and `hidden` (Hide from panel): kept on
 * the workspace record in CONFIG/workspaces.json through WorkspaceManager.update and
 * PUT /api/workspaces/:id. A flag is a boolean; true is stored, false REMOVES the key, so a
 * record without the key (every record from before the flags) reads as false. Temp root only.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';
import { WorkspaceManager, panelFlagProblem, PANEL_FLAGS } from '../scripts/dashboard/server/lib/workspace-manager.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

async function env() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-flags-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  const configPath = path.join(root, 'CONFIG', 'workspaces.json');
  const wsManager = new WorkspaceManager(configPath, { agentsDir: path.join(root, 'AGENTS') });
  const ws = wsManager.create({ name: 'CRS201', directory: path.join(root, 'psy') });
  const app = express();
  app.use(express.json());
  app.use('/api/workspaces', workspacesRouter(wsManager, root));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const base = () => `http://127.0.0.1:${server.address().port}/api/workspaces`;
  const call = async (method, url, body) => {
    const res = await fetch(base() + url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const onDisk = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).workspaces[ws.id];
  return { wsManager, ws, call, onDisk, raw: () => fs.readFileSync(configPath, 'utf8') };
}

test('the flags are pinned and hidden; the validator accepts booleans only', () => {
  assert.deepEqual([...PANEL_FLAGS], ['pinned', 'hidden']);
  assert.equal(panelFlagProblem({}), null);
  assert.equal(panelFlagProblem({ pinned: true, hidden: false }), null);
  assert.match(panelFlagProblem({ pinned: 'yes' }), /pinned must be true or false/);
  assert.match(panelFlagProblem({ hidden: 1 }), /hidden must be true or false/);
  assert.match(panelFlagProblem({ hidden: null }), /hidden must be true or false/);
});

test('a new workspace has neither flag', async () => {
  const e = await env();
  assert.equal('pinned' in e.onDisk(), false);
  assert.equal('hidden' in e.onDisk(), false);
});

test('update stores true and removes the key on false; other fields are untouched', async () => {
  const e = await env();
  const pinned = await e.wsManager.update(e.ws.id, { pinned: true });
  assert.equal(pinned.pinned, true);
  assert.equal(e.onDisk().pinned, true);
  assert.equal(e.onDisk().name, 'CRS201');
  await e.wsManager.update(e.ws.id, { hidden: true });
  assert.deepEqual([e.onDisk().pinned, e.onDisk().hidden], [true, true]);
  const back = await e.wsManager.update(e.ws.id, { pinned: false, hidden: false });
  assert.equal('pinned' in back, false);
  assert.equal('pinned' in e.onDisk(), false);
  assert.equal('hidden' in e.onDisk(), false);
});

test('a non-boolean flag is refused and NOTHING is written, even beside a valid field', async () => {
  const e = await env();
  const before = e.raw();
  await assert.rejects(e.wsManager.update(e.ws.id, { name: 'Renamed', pinned: 'true' }), /pinned must be true or false/);
  await assert.rejects(e.wsManager.update(e.ws.id, { hidden: 0 }), /hidden must be true or false/);
  assert.equal(e.raw(), before);
});

test('PUT /api/workspaces/:id sets a flag (200), refuses a bad one (400), and GET lists it', async () => {
  const e = await env();
  const ok = await e.call('PUT', `/${e.ws.id}`, { hidden: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.hidden, true);
  const bad = await e.call('PUT', `/${e.ws.id}`, { pinned: 'no' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /pinned must be true or false/);
  const list = await e.call('GET', '');
  assert.equal(list.body.find((w) => w.id === e.ws.id).hidden, true);
  assert.equal('pinned' in list.body.find((w) => w.id === e.ws.id), false);
  const shown = await e.call('PUT', `/${e.ws.id}`, { hidden: false });
  assert.equal('hidden' in shown.body, false);
});
