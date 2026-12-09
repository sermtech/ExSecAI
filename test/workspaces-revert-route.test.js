import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import express from 'express';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';

// A real git workspace so the revert route can exercise the git path.
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-route-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '-A'); git('commit', '-m', 'init');
  return dir;
}

const wsDir = makeRepo();
const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-route-plain-'));
const wsManager = {
  get: (id) => {
    if (id === 'ws-rev') return { id, directory: wsDir };
    if (id === 'ws-plain') return { id, directory: plainDir };
    return null;
  },
};

const app = express();
app.use(express.json());
app.use('/api/workspaces', workspacesRouter(wsManager, wsDir));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function post(p, body) {
  return fetch(`${base()}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST /revert with no path returns 400', async () => {
  const res = await post('/api/workspaces/ws-rev/revert', {});
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /path is required/);
});

test('POST /revert on an unknown workspace returns 404', async () => {
  const res = await post('/api/workspaces/nope/revert', { path: 'a.txt' });
  assert.equal(res.status, 404);
});

test('POST /revert restores a modified tracked file', async () => {
  fs.writeFileSync(path.join(wsDir, 'a.txt'), 'one\nEDIT\n');
  const res = await post('/api/workspaces/ws-rev/revert', { path: 'a.txt' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reverted, 'restored');
  assert.equal(fs.readFileSync(path.join(wsDir, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'one\n');
});

test('POST /revert with path traversal returns 400', async () => {
  const res = await post('/api/workspaces/ws-rev/revert', { path: '../escape.txt' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /outside the workspace/i);
});

test('POST /revert on a non-git workspace is a 500 (server condition, not client 400)', async () => {
  const res = await post('/api/workspaces/ws-plain/revert', { path: 'a.txt' });
  assert.equal(res.status, 500);
});

test('GET /changes returns the live workspace diff', async () => {
  fs.writeFileSync(path.join(wsDir, 'a.txt'), 'one\nGET-CHANGE\n');
  const res = await fetch(`${base()}/api/workspaces/ws-rev/changes`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.files.some(f => f.path === 'a.txt'), 'a.txt appears in the live diff');
  // restore for any later tests
  execFileSync('git', ['-C', wsDir, 'checkout', 'HEAD', '--', 'a.txt'], { encoding: 'utf8' });
});

test('GET /changes on an unknown workspace returns 404', async () => {
  const res = await fetch(`${base()}/api/workspaces/nope/changes`);
  assert.equal(res.status, 404);
});
