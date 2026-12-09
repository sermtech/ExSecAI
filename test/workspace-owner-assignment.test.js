/**
 * Workspace ownership through WorkspaceManager and PUT/GET /api/workspaces: owner / private /
 * visitors validation (slug rule, pack must exist), null clears, ownerError on reads, and the
 * owners block of routing.md rewritten on every ownership change. Temp root only.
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

function env(packs = ['studies-career', 'researcher']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-owner-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  fs.mkdirSync(path.join(root, 'MEMORY'));
  for (const p of packs) fs.mkdirSync(path.join(root, 'AGENTS', p), { recursive: true });
  const routingFile = path.join(root, 'MEMORY', 'routing.md');
  fs.writeFileSync(routingFile, '# Routing\n\n- hand | workspace/x | y | z\n');
  const wsManager = new WorkspaceManager(path.join(root, 'CONFIG', 'workspaces.json'), {
    agentsDir: path.join(root, 'AGENTS'), routingFile,
  });
  const ws = wsManager.create({ name: 'CRS201', directory: path.join(root, 'psy') });
  const app = express();
  app.use(express.json());
  app.use('/api/workspaces', workspacesRouter(wsManager, root));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/workspaces`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { root, wsManager, ws, routingFile, call };
}

test('create() sets no owner', () => {
  const e = env();
  assert.equal('owner' in e.ws, false);
});

test('update sets a valid owner, private and visitors', async () => {
  const e = env();
  const out = await e.wsManager.update(e.ws.id, { owner: 'studies-career', private: true, visitors: ['researcher'] });
  assert.equal(out.owner, 'studies-career');
  assert.equal(out.private, true);
  assert.deepEqual(out.visitors, ['researcher']);
  assert.equal(e.wsManager.get(e.ws.id).owner, 'studies-career');
});

test('update refuses an owner whose pack is missing, naming the slug, and writes nothing', async () => {
  const e = env();
  await assert.rejects(e.wsManager.update(e.ws.id, { name: 'renamed', owner: 'ghost' }), /ghost/);
  const got = e.wsManager.get(e.ws.id);
  assert.equal(got.name, 'CRS201');
  assert.equal('owner' in got, false);
});

test('update refuses a bad slug', async () => {
  const e = env();
  await assert.rejects(e.wsManager.update(e.ws.id, { owner: '../evil' }), /evil/);
  await assert.rejects(e.wsManager.update(e.ws.id, { owner: '_archive' }), /_archive/);
});

test('update refuses a visitor whose pack is missing, a non-array, and a non-boolean private', async () => {
  const e = env();
  await assert.rejects(e.wsManager.update(e.ws.id, { visitors: ['researcher', 'ghost'] }), /ghost/);
  await assert.rejects(e.wsManager.update(e.ws.id, { visitors: 'researcher' }), /array/);
  await assert.rejects(e.wsManager.update(e.ws.id, { private: 'yes' }), /private/);
});

test('owner null clears the owner (unowned again)', async () => {
  const e = env();
  await e.wsManager.update(e.ws.id, { owner: 'studies-career' });
  const out = await e.wsManager.update(e.ws.id, { owner: null });
  assert.ok(out.owner === undefined || out.owner === null);
});

test('an owner needs a configured agents dir: no silent accept', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-owner-noagents-'));
  const m = new WorkspaceManager(path.join(root, 'workspaces.json'));
  const ws = m.create({ name: 'a', directory: path.join(root, 'a') });
  await assert.rejects(m.update(ws.id, { owner: 'studies-career' }), /agents/i);
});

test('an ownership change rewrites the owners block and leaves the hand lines alone', async () => {
  const e = env();
  await e.wsManager.update(e.ws.id, { owner: 'studies-career' });
  const text = fs.readFileSync(e.routingFile, 'utf8');
  assert.ok(text.startsWith('# Routing\n\n- hand | workspace/x | y | z\n'));
  assert.ok(text.includes(`- CRS201 | workspace/${e.ws.id} | owner studies-career`));
  await e.wsManager.update(e.ws.id, { owner: null });
  assert.ok(!fs.readFileSync(e.routingFile, 'utf8').includes('owner studies-career'));
});

test('a rename alone does not touch routing.md', async () => {
  const e = env();
  await e.wsManager.update(e.ws.id, { name: 'CRS201b' });
  assert.equal(fs.readFileSync(e.routingFile, 'utf8'), '# Routing\n\n- hand | workspace/x | y | z\n');
});

test('listWithOwnerError: null when the pack exists, a message once the pack is gone', async () => {
  const e = env();
  await e.wsManager.update(e.ws.id, { owner: 'researcher' });
  assert.equal((await e.wsManager.listWithOwnerError())[0].ownerError, null);
  fs.rmSync(path.join(e.root, 'AGENTS', 'researcher'), { recursive: true });
  const [row] = await e.wsManager.listWithOwnerError();
  assert.match(row.ownerError, /researcher/);
  assert.equal(row.id, e.ws.id, 'the project still lists as a normal workspace');
});

test('route: PUT sets the owner, GET list and GET one carry ownerError', async () => {
  const e = env();
  const put = await e.call('PUT', `/${e.ws.id}`, { owner: 'studies-career', private: true });
  assert.equal(put.status, 200);
  assert.equal(put.body.owner, 'studies-career');
  const list = await e.call('GET', '');
  assert.equal(list.body[0].ownerError, null);
  fs.rmSync(path.join(e.root, 'AGENTS', 'studies-career'), { recursive: true });
  const one = await e.call('GET', `/${e.ws.id}`);
  assert.equal(one.status, 200);
  assert.match(one.body.ownerError, /studies-career/);
  assert.equal(one.body.id, e.ws.id);
  const list2 = await e.call('GET', '');
  assert.match(list2.body[0].ownerError, /studies-career/);
});

test('route: PUT with a missing pack is a 400 naming the slug', async () => {
  const e = env();
  const put = await e.call('PUT', `/${e.ws.id}`, { owner: 'ghost' });
  assert.equal(put.status, 400);
  assert.match(put.body.error, /ghost/);
});
