/**
 * /api/capabilities over REAL HTTP (plan 2026-09-28-chat-capabilities.md 6.2), with a
 * fake-module registry on a throwaway data root. Also drives the loopback `api` helper
 * against a real server: the fake module's actions call "existing routes" mounted on the
 * same app, which is the path every real capability takes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import capabilitiesRouter from '../scripts/dashboard/server/routes/system/capabilities.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { createLoopbackApi, LoopbackApiError } from '../scripts/dashboard/server/lib/capabilities/api.js';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

let server;
let base;
const started = [];

/** Stand-ins for the app's existing REST routes, which capability actions wrap. */
function fakeExistingRoutes() {
  const r = express.Router();
  r.get('/things', (req, res) => res.json({ things: ['a', 'b'] }));
  r.post('/things/:id/start', (req, res) => { started.push({ id: req.params.id, body: req.body }); res.json({ id: `run-${req.params.id}` }); });
  r.get('/missing', (req, res) => res.status(404).json({ error: 'Thing not found' }));
  r.get('/plain-500', (req, res) => res.status(500).type('text').send('it broke'));
  r.get('/empty', (req, res) => res.status(204).end());
  r.get('/not-json', (req, res) => res.type('text').send('hello'));
  return r;
}

const NONE = { type: 'object', properties: {}, additionalProperties: false };

function thingModule() {
  return {
    id: 'thing',
    title: 'Thing',
    description: 'Fake capability over the fake routes',
    actions: {
      list: { risk: 'read', summary: 'List things', params: NONE, run: async (p, { api }) => ({ text: (await api('GET', '/api/fake/things')).things.join(',') }) },
      start: {
        risk: 'spend', summary: 'Start a thing', describe: (p) => `start ${p.id}`,
        params: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false },
        run: async (p, { api }) => { const out = await api('POST', `/api/fake/things/${p.id}/start`, { why: 'test' }); return { text: 'started', job: { id: out.id } }; },
      },
      missing: { risk: 'read', summary: 'Hits a 404 route', params: NONE, run: async (p, { api }) => ({ text: String(await api('GET', '/api/fake/missing')) }) },
    },
    job: { snapshot: async (id) => ({ capability: 'thing', id }), watch: () => [] },
  };
}

function recModule() {
  return {
    id: 'rec',
    title: 'Recording',
    description: 'Fake client-action capability',
    actions: { start: { risk: 'write', summary: 'Start recording', params: NONE, run: async () => ({ text: 'never' }) } },
    job: { snapshot: async (id) => ({ capability: 'rec', id }), watch: () => [] },
    clientAction: { type: 'start_recording', label: 'Start recording' },
  };
}

before(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-route-'));
  ensureWorkspace(root);
  const app = express();
  app.use(express.json());
  app.use('/api/fake', fakeExistingRoutes());
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  const registry = createCapabilityRegistry({
    modules: [thingModule(), recModule()],
    api: createLoopbackApi({ baseUrl: base }),
    cardStore: createCardStore({ dir: createWorkspaceContext(root).capabilitiesDir }),
    projectRoot: root,
    dataRoot: root,
  });
  app.use('/api/capabilities', capabilitiesRouter({ registry }));
});

after(() => server && server.close());

async function call(method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('GET / lists capabilities in the 6.2 shape', async () => {
  const { status, body } = await call('GET', '/api/capabilities');
  assert.equal(status, 200);
  assert.deepEqual(body.capabilities.map((c) => c.id), ['thing', 'rec']);
  assert.deepEqual(body.capabilities[0].actions[0], { name: 'list', risk: 'read', summary: 'List things', params: NONE });
});

test('POST /invoke runs a read action through the loopback api', async () => {
  const { status, body } = await call('POST', '/api/capabilities/invoke', { capability: 'thing', action: 'list' });
  assert.equal(status, 200);
  assert.deepEqual(body, { text: 'a,b' });
});

test('spend: invoke creates a confirm card and nothing runs; confirm runs it; a second confirm is 409', async () => {
  const before = started.length;
  const inv = await call('POST', '/api/capabilities/invoke', { capability: 'thing', action: 'start', params: { id: 't1' }, origin: 'chat' });
  assert.equal(inv.status, 200);
  assert.equal(inv.body.card.kind, 'confirm');
  assert.equal(inv.body.card.state, 'pending');
  assert.equal(started.length, before, 'the wrapped route was not called');

  const read = await call('GET', `/api/capabilities/cards/${inv.body.card.id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.state, 'pending');

  const conf = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/confirm`);
  assert.equal(conf.status, 200);
  assert.equal(conf.body.card.kind, 'job');
  assert.equal(conf.body.card.state, 'running');
  assert.equal(conf.body.card.jobId, 'run-t1');
  assert.deepEqual(started.slice(before), [{ id: 't1', body: { why: 'test' } }]);

  const again = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/confirm`);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /not a pending confirmation/);
});

test('cancel: pending -> canceled, then 409', async () => {
  const inv = await call('POST', '/api/capabilities/invoke', { capability: 'thing', action: 'start', params: { id: 't2' } });
  const c1 = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/cancel`);
  assert.equal(c1.status, 200);
  assert.equal(c1.body.state, 'canceled');
  const c2 = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/cancel`);
  assert.equal(c2.status, 409);
  const conf = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/confirm`);
  assert.equal(conf.status, 409);
});

test('client action: invoke -> client_action card; started {jobId} -> job; again -> 409; bad jobId -> 400', async () => {
  const inv = await call('POST', '/api/capabilities/invoke', { capability: 'rec', action: 'start' });
  assert.equal(inv.status, 200);
  assert.equal(inv.body.card.kind, 'client_action');
  const bad = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/started`, {});
  assert.equal(bad.status, 400);
  const ok = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/started`, { jobId: 'cap-7' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.kind, 'job');
  assert.equal(ok.body.jobId, 'cap-7');
  const again = await call('POST', `/api/capabilities/cards/${inv.body.card.id}/started`, { jobId: 'cap-8' });
  assert.equal(again.status, 409);
});

test('400s name the problem: unknown capability, unknown action, invalid params', async () => {
  const a = await call('POST', '/api/capabilities/invoke', { capability: 'ghost', action: 'list' });
  assert.equal(a.status, 400);
  assert.match(a.body.error, /unknown capability "ghost"/);
  const b = await call('POST', '/api/capabilities/invoke', { capability: 'thing', action: 'fly' });
  assert.equal(b.status, 400);
  assert.match(b.body.error, /unknown action "fly"/);
  const c = await call('POST', '/api/capabilities/invoke', { capability: 'thing', action: 'start', params: { id: 3 } });
  assert.equal(c.status, 400);
  assert.equal(c.body.error, 'thing.start: id: expected string');
});

test('an upstream route error surfaces with its status and its own text', async () => {
  const r = await call('POST', '/api/capabilities/invoke', { capability: 'thing', action: 'missing' });
  assert.equal(r.status, 404);
  assert.match(r.body.error, /GET \/api\/fake\/missing failed \(404\): Thing not found/);
});

test('unknown card ids are 404 on every card endpoint', async () => {
  for (const [method, p] of [['GET', ''], ['POST', '/confirm'], ['POST', '/cancel'], ['POST', '/started']]) {
    const r = await call(method, `/api/capabilities/cards/card-0-none${p}`, method === 'POST' ? { jobId: 'x' } : undefined);
    assert.equal(r.status, 404, `${method} ${p}`);
    assert.match(r.body.error, /not found/);
  }
});

test('createLoopbackApi: JSON on 2xx, null on empty, throws with status and route text otherwise', async () => {
  const api = createLoopbackApi({ baseUrl: `${base}/` });
  assert.deepEqual(await api('GET', '/api/fake/things'), { things: ['a', 'b'] });
  assert.equal(await api('GET', '/api/fake/empty'), null);

  await assert.rejects(api('GET', '/api/fake/missing'), (err) => err instanceof LoopbackApiError && err.status === 404
    && err.message === 'GET /api/fake/missing failed (404): Thing not found');
  await assert.rejects(api('GET', '/api/fake/plain-500'), (err) => err.status === 500 && /\(500\): it broke$/.test(err.message));
  await assert.rejects(api('GET', '/api/fake/not-json'), /non-JSON body/);
  await assert.rejects(api('GET', 'api/fake/things'), /must start with '\/'/);
  assert.throws(() => createLoopbackApi({}), /baseUrl/);
});
