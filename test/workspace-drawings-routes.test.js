// ATDD (RED): Workspace drawings REST API (list/read/write/delete .excalidraw).
// Target: scripts/dashboard/server/routes/workspace/drawings.js (does not exist yet).
// Mirrors workspace-lessons-routes.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspaceDrawingsRouter from '../scripts/dashboard/server/routes/workspace/drawings.js';

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawings-routes-'));
const ok = 'fw-draw-test';
const wsManager = { get: (id) => (id === ok ? { id, directory: wsDir } : null) };

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/api/workspaces/:id/drawings', workspaceDrawingsRouter(wsManager));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const J = { 'Content-Type': 'application/json' };
const put = (p, body) => fetch(`${base()}${p}`, { method: 'PUT', headers: J, body: JSON.stringify(body) });
const del = (p) => fetch(`${base()}${p}`, { method: 'DELETE' });
const get = (p) => fetch(`${base()}${p}`);
const api = (p) => `/api/workspaces/${ok}/drawings${p}`;
const scene = (over = {}) => ({ type: 'excalidraw', version: 2, source: 't', elements: [], appState: {}, files: {}, ...over });

test('GET / on an unknown workspace -> 404', async () => {
  assert.equal((await get('/api/workspaces/fw-nope/drawings')).status, 404);
});

test('GET / lists drawings (empty at first)', async () => {
  const r = await get(api(''));
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).drawings, []);
});

test('PUT /:name writes a scene -> 200 with final name, GET /:name reads it back', async () => {
  const r = await put(api('/architecture'), { scene: scene({ elements: [{ id: 'e1' }] }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).name, 'architecture');
  const g = await get(api('/architecture'));
  assert.equal(g.status, 200);
  const body = await g.json();
  assert.equal(body.name, 'architecture');
  assert.equal(body.scene.elements[0].id, 'e1');
});

test('PUT /:name collision auto-suffixes; overwrite:true keeps the name', async () => {
  assert.equal((await (await put(api('/diagram'), { scene: scene() })).json()).name, 'diagram');
  assert.equal((await (await put(api('/diagram'), { scene: scene() })).json()).name, 'diagram-2');
  const r = await put(api('/diagram'), { scene: scene({ source: 'v2' }), overwrite: true });
  assert.equal((await r.json()).name, 'diagram');
});

test('GET /:name for a missing drawing -> 404', async () => {
  assert.equal((await get(api('/ghost'))).status, 404);
});

test('PUT with an invalid name (reaches handler) -> 400', async () => {
  // '..' / 'a/b' are collapsed by URL routing (404 before our code). A dot-leading
  // name reaches the handler and is rejected by the store's name validation.
  assert.equal((await put(api('/.hidden'), { scene: scene() })).status, 400);
});

test('PUT with a scene missing elements[] -> 422', async () => {
  assert.equal((await put(api('/bad'), { scene: { appState: {} } })).status, 422);
});

test('DELETE /:name removes it; deleting again -> 404', async () => {
  await put(api('/temp'), { scene: scene() });
  assert.equal((await del(api('/temp'))).status, 200);
  assert.equal((await del(api('/temp'))).status, 404);
});
