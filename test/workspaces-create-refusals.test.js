/**
 * POST /api/workspaces refusals: a drive root, an already-registered folder, and (only with
 * `mustExist: true`) a missing folder or a file. Without mustExist the old auto-create
 * behaviour stays, because the UI's create dialog promises it. Real router, real
 * WorkspaceManager, temp config under os.tmpdir() (never the live data root).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import workspacesRouter from '../scripts/dashboard/server/routes/system/workspaces.js';
import { WorkspaceManager } from '../scripts/dashboard/server/lib/workspace-manager.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

function env() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-create-refusals-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  const wsManager = new WorkspaceManager(path.join(root, 'CONFIG', 'workspaces.json'));
  const app = express();
  app.use(express.json());
  app.use('/api/workspaces', workspacesRouter(wsManager, root));
  const server = app.listen(0);
  servers.push(server);
  const post = async (body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/workspaces`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { root, wsManager, post };
}

test('a drive root is refused (400) without mustExist, in several spellings, and nothing is created', async () => {
  const e = env();
  const driveRoot = path.parse(os.tmpdir()).root;
  const letter = driveRoot.slice(0, 2);
  for (const directory of [driveRoot, driveRoot.replace(/\\/g, '/'), letter]) {
    const r = await e.post({ name: 'Root', directory });
    assert.equal(r.status, 400, directory);
    assert.match(r.body.error, /drive root/i);
  }
  assert.deepEqual(e.wsManager.list(), []);
});

test('an already-registered folder is refused (400) naming that workspace, even in another case or slash spelling', async () => {
  const e = env();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dup-'));
  const first = await e.post({ name: 'First', directory: dir });
  assert.equal(first.status, 201);
  for (const directory of [dir, dir.replace(/\\/g, '/'), dir.toUpperCase()]) {
    const r = await e.post({ name: 'Second', directory });
    assert.equal(r.status, 400, directory);
    assert.ok(r.body.error.includes('First') && r.body.error.includes(first.body.id), r.body.error);
  }
  assert.equal(e.wsManager.list().length, 1);
});

test('without mustExist a missing folder is still created (the UI dialog promises it)', async () => {
  const e = env();
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-auto-')), 'brand-new');
  const r = await e.post({ name: 'Auto', directory: dir });
  assert.equal(r.status, 201);
  assert.ok(fs.statSync(dir).isDirectory());
});

test('mustExist: a missing folder is refused and not created; a file is refused; an existing folder is accepted', async () => {
  const e = env();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-must-'));
  const missing = path.join(base, 'nope');
  let r = await e.post({ name: 'M', directory: missing, mustExist: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Folder does not exist: /);
  assert.equal(fs.existsSync(missing), false, 'nothing created on disk');

  const file = path.join(base, 'a.txt');
  fs.writeFileSync(file, 'x');
  r = await e.post({ name: 'F', directory: file, mustExist: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /not a directory/);

  r = await e.post({ name: 'Ok', directory: base, mustExist: true });
  assert.equal(r.status, 201);
  assert.equal('mustExist' in r.body, false, 'mustExist is not stored');
  assert.equal(e.wsManager.list().length, 1);
});

test('a bare drive letter on the SERVER\'s own drive is refused: resolve() would turn "E:" into the cwd', async () => {
  const e = env();
  const own = process.cwd().slice(0, 2);
  // Off Windows there is no drive letter; the filesystem root is the only root spelling.
  const spellings = process.platform === 'win32' ? [own, `${own}\\`, `${own}/`, own.toLowerCase()] : ['/'];
  for (const directory of spellings) {
    const r = await e.post({ name: 'Root', directory, mustExist: true });
    assert.equal(r.status, 400, directory);
    assert.match(r.body.error, /drive root/i);
  }
  assert.deepEqual(e.wsManager.list(), []);
});

test('with mustExist a relative path is refused: it would resolve against the server\'s cwd', async () => {
  const e = env();
  const r = await e.post({ name: 'Rel', directory: 'scripts', mustExist: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /absolute/i);
  assert.deepEqual(e.wsManager.list(), []);
});
