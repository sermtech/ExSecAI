/**
 * capabilities/workspace.js. Actions run through a REAL registry against the REAL
 * workspaces router over loopback HTTP, with a real WorkspaceManager over a temp
 * CONFIG/workspaces.json in os.tmpdir() (never the live data root).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';
import { WorkspaceManager } from '../scripts/dashboard/server/lib/workspace-manager.js';
import workspace from '../scripts/dashboard/server/lib/capabilities/workspace.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

function env() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-workspace-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  const wsManager = new WorkspaceManager(path.join(root, 'CONFIG', 'workspaces.json'));
  const app = express();
  app.use(express.json());
  app.use('/api/workspaces', workspacesRouter(wsManager, root));
  const server = app.listen(0);
  servers.push(server);
  const registry = createCapabilityRegistry({
    modules: [workspace],
    api: makeApi(`http://127.0.0.1:${server.address().port}`),
    cardStore: createCardStore({ dir: path.join(root, 'CAPABILITIES') }),
    projectRoot: root,
    dataRoot: root,
  });
  const invoke = (action, params) => registry.invoke({ capability: 'workspace', action, params });
  const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cap-workspace-dir-'));
  return { wsManager, registry, invoke, folder };
}

test('registers with list as a read, create and remove as writes', () => {
  const e = env();
  const mod = e.registry.list().capabilities.find((m) => m.id === 'workspace');
  assert.deepEqual(Object.fromEntries(mod.actions.map((a) => [a.name, a.risk])), { list: 'read', create: 'write', remove: 'write' });
});

test('list: empty says so; otherwise a count header and one line per workspace with its handle', async () => {
  const e = env();
  assert.equal((await e.invoke('list', {})).text, 'No workspaces.');
  const dir = e.folder();
  const { text: made } = await e.invoke('create', { name: 'Alpha', directory: dir });
  const id = made.match(/workspace\/([\w-]+)/)[1];
  const { text } = await e.invoke('list', {});
  const lines = text.split('\n');
  assert.equal(lines[0], 'Workspaces: 1');
  assert.equal(lines[1], `- Alpha | ${e.wsManager.get(id).directory} [workspace/${id}]`);
});

test('create: registers an existing folder and prints the handle', async () => {
  const e = env();
  const dir = e.folder();
  const { text } = await e.invoke('create', { name: 'Beta', directory: dir });
  const [ws] = e.wsManager.list();
  assert.equal(ws.name, 'Beta');
  assert.equal(text, `Created workspace/${ws.id} "Beta" at ${ws.directory}.`);
});

test('create refuses a missing folder (400) and registers nothing', async () => {
  const e = env();
  const missing = path.join(e.folder(), 'nope');
  await assert.rejects(e.invoke('create', { name: 'X', directory: missing }), (err) => err.status === 400 && /does not exist/.test(err.message));
  assert.equal(fs.existsSync(missing), false);
  assert.deepEqual(e.wsManager.list(), []);
});

test('create refuses a drive root (400)', async () => {
  const e = env();
  await assert.rejects(e.invoke('create', { name: 'X', directory: path.parse(os.tmpdir()).root }), (err) => err.status === 400 && /drive root/i.test(err.message));
  assert.deepEqual(e.wsManager.list(), []);
});

test('create refuses an already-registered folder, also in another case or slash spelling', async () => {
  const e = env();
  const dir = e.folder();
  await e.invoke('create', { name: 'First', directory: dir });
  for (const directory of [dir, dir.replace(/\\/g, '/'), dir.toUpperCase()]) {
    await assert.rejects(e.invoke('create', { name: 'Again', directory }), (err) => err.status === 400 && /First/.test(err.message));
  }
  assert.equal(e.wsManager.list().length, 1);
});

test('remove unregisters the workspace and leaves the folder on disk', async () => {
  const e = env();
  const dir = e.folder();
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
  await e.invoke('create', { name: 'Gone', directory: dir });
  const [ws] = e.wsManager.list();
  const { text } = await e.invoke('remove', { workspace: ws.id });
  assert.equal(text, `Removed workspace/${ws.id} from the app; its folder and files on disk are untouched.`);
  assert.deepEqual(e.wsManager.list(), []);
  assert.ok(fs.existsSync(path.join(dir, 'keep.txt')));
  await assert.rejects(e.invoke('remove', { workspace: ws.id }), (err) => err.status === 404);
});

test('remove says in its summary that it only unregisters and never deletes files', () => {
  const e = env();
  const mod = e.registry.list().capabilities.find((m) => m.id === 'workspace');
  const remove = mod.actions.find((a) => a.name === 'remove');
  assert.match(remove.summary, /never deletes/i);
});

test('the schema refuses an empty name before any call', async () => {
  const e = env();
  await assert.rejects(e.invoke('create', { name: '', directory: e.folder() }), (err) => err.status === 400);
  await assert.rejects(e.invoke('create', { name: 'x'.repeat(81), directory: e.folder() }), (err) => err.status === 400);
  assert.deepEqual(e.wsManager.list(), []);
});

test('the job adapter is the registry minimum: no workspace action starts a job card', async () => {
  assert.deepEqual(workspace.job.watch('x'), []);
  await assert.rejects(workspace.job.snapshot('x'), /start no jobs/);
});
