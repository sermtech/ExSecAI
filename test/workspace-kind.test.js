// Workspace `kind` ('code' | 'documents'): stored on the registry record,
// validated on update, served by GET /changes.
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import { WorkspaceManager, WORKSPACE_KINDS } from '../scripts/dashboard/server/lib/workspace-manager.js';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wskind-'));
const configPath = path.join(tmp, 'workspaces.json');
const wsManager = new WorkspaceManager(configPath);
const ws = wsManager.create({ name: 'Docs', directory: path.join(tmp, 'docs') });

test('WORKSPACE_KINDS is exactly code and documents', () => {
  assert.deepEqual([...WORKSPACE_KINDS], ['code', 'documents']);
});

test('a new workspace stores no kind (absent = resolved from git at read time)', () => {
  assert.equal(wsManager.get(ws.id).kind, undefined);
});

test('update accepts both kinds and persists them', async () => {
  assert.equal((await wsManager.update(ws.id, { kind: 'documents' })).kind, 'documents');
  assert.equal(wsManager.get(ws.id).kind, 'documents');
  assert.equal((await wsManager.update(ws.id, { kind: 'code' })).kind, 'code');
});

test('update rejects any other kind and leaves the record unchanged', async () => {
  await wsManager.update(ws.id, { kind: 'code' });
  for (const bad of ['photos', '', null, 1, 'Code']) {
    await assert.rejects(wsManager.update(ws.id, { kind: bad }), /kind/i, `rejects ${JSON.stringify(bad)}`);
  }
  assert.equal(wsManager.get(ws.id).kind, 'code');
});

const app = express();
app.use(express.json());
app.use('/api/workspaces', workspacesRouter(wsManager, tmp));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const put = (body) => fetch(`${base()}/api/workspaces/${ws.id}`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('PUT /:id with an invalid kind is a 400', async () => {
  const res = await put({ kind: 'photos' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /kind/i);
});

test('PUT /:id kind=documents then GET /changes answers kind documents with no git', async () => {
  const res = await put({ kind: 'documents' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).kind, 'documents');
  const chg = await fetch(`${base()}/api/workspaces/${ws.id}/changes`);
  assert.equal(chg.status, 200);
  assert.deepEqual(await chg.json(), { kind: 'documents', base: null, files: [] });
});
