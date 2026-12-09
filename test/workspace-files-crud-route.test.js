import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';

// Real temp workspace directory (no git needed for file CRUD).
const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsfiles-'));
fs.writeFileSync(path.join(wsDir, 'seed.txt'), 'hello\n');

const wsManager = {
  get: (id) => (id === 'ws1' ? { id, directory: wsDir } : null),
};

const app = express();
app.use(express.json());
app.use('/api/workspaces', workspacesRouter(wsManager, wsDir));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const req = (method, p, body) =>
  fetch(`${base()}${p}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

test('create file then read it back', async () => {
  let res = await req('POST', '/api/workspaces/ws1/files/create', { path: 'dir/new.txt', type: 'file', content: 'abc' });
  assert.equal(res.status, 201);
  assert.ok(fs.existsSync(path.join(wsDir, 'dir', 'new.txt')));
  res = await req('GET', '/api/workspaces/ws1/files/content?path=dir%2Fnew.txt');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.content, 'abc');
});

test('create directory', async () => {
  const res = await req('POST', '/api/workspaces/ws1/files/create', { path: 'subdir', type: 'directory' });
  assert.equal(res.status, 201);
  assert.ok(fs.statSync(path.join(wsDir, 'subdir')).isDirectory());
});

test('rename a file', async () => {
  const res = await req('PUT', '/api/workspaces/ws1/files/rename', { oldPath: 'seed.txt', newPath: 'renamed.txt' });
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(path.join(wsDir, 'seed.txt')));
  assert.ok(fs.existsSync(path.join(wsDir, 'renamed.txt')));
});

test('download a file streams its bytes with attachment disposition', async () => {
  const res = await req('GET', '/api/workspaces/ws1/files/download?path=renamed.txt');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  assert.equal(await res.text(), 'hello\n');
});

test('download a directory is rejected (400 not a file)', async () => {
  const res = await req('GET', '/api/workspaces/ws1/files/download?path=subdir');
  assert.equal(res.status, 400);
});

test('delete a file', async () => {
  const res = await req('DELETE', '/api/workspaces/ws1/files?path=renamed.txt');
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(path.join(wsDir, 'renamed.txt')));
});

test('path traversal is rejected on create / delete / download / rename', async () => {
  const c = await req('POST', '/api/workspaces/ws1/files/create', { path: '../escape.txt', type: 'file' });
  assert.equal(c.status, 400);
  const d = await req('DELETE', '/api/workspaces/ws1/files?path=..%2Fescape.txt');
  assert.equal(d.status, 400);
  const g = await req('GET', '/api/workspaces/ws1/files/download?path=..%2Fescape.txt');
  assert.equal(g.status, 400);
  const r = await req('PUT', '/api/workspaces/ws1/files/rename', { oldPath: 'dir/new.txt', newPath: '../escape.txt' });
  assert.equal(r.status, 400);
  assert.ok(!fs.existsSync(path.join(path.dirname(wsDir), 'escape.txt')), 'nothing escaped the workspace');
});

test('missing path/body returns 400', async () => {
  assert.equal((await req('POST', '/api/workspaces/ws1/files/create', {})).status, 400);
  assert.equal((await req('PUT', '/api/workspaces/ws1/files/rename', { oldPath: 'x' })).status, 400);
  assert.equal((await req('DELETE', '/api/workspaces/ws1/files')).status, 400);
  assert.equal((await req('GET', '/api/workspaces/ws1/files/download')).status, 400);
});

test('unknown workspace returns 404', async () => {
  const res = await req('GET', '/api/workspaces/nope/files/download?path=x');
  assert.equal(res.status, 404);
});
