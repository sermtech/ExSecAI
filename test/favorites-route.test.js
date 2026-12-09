import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import favoritesRouter from '../scripts/dashboard/server/routes/content/favorites.js';

// Temp config dir; the router writes favorites.json there.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fav-route-'));

const app = express();
app.use(express.json());
app.use('/api/favorites', favoritesRouter(configDir));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function req(method, urlPath, body) {
  return fetch(`${base()}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('POST create returns 201 with the new record', async () => {
  const res = await req('POST', '/api/favorites', { type: 'prompt', ref: 'p-1', label: 'Daily standup' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.match(body.id, /^fav-/);
  assert.equal(body.type, 'prompt');
  assert.equal(body.order, 0);
});

test('POST create with bad type returns 400', async () => {
  const res = await req('POST', '/api/favorites', { type: 'bogus', ref: 'x', label: 'y' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /invalid favorite type/i);
});

test('GET list returns the favorites sorted by order', async () => {
  await req('POST', '/api/favorites', { type: 'task', ref: 't-1', label: 'email-triage' });
  const res = await req('GET', '/api/favorites');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body));
  assert.ok(body.length >= 2);
  assert.deepEqual(body.map((f) => f.order), body.map((_, i) => i).slice(0, body.length));
});

test('PUT /order reorders; unknown id returns 400', async () => {
  const list = await (await req('GET', '/api/favorites')).json();
  const ids = list.map((f) => f.id).reverse();
  const res = await req('PUT', '/api/favorites/order', { ids });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.map((f) => f.id), ids);

  const bad = await req('PUT', '/api/favorites/order', { ids: ['fav-nope'] });
  assert.equal(bad.status, 400);
});

test('PUT /order with non-array ids returns 400', async () => {
  const res = await req('PUT', '/api/favorites/order', { ids: 'nope' });
  assert.equal(res.status, 400);
});

test('DELETE removes; unknown id returns 404', async () => {
  const created = await (await req('POST', '/api/favorites', { type: 'file', ref: 'CLAUDE.md', label: 'CLAUDE.md' })).json();
  const res = await req('DELETE', `/api/favorites/${created.id}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.removed, true);

  const missing = await req('DELETE', '/api/favorites/fav-nope');
  assert.equal(missing.status, 404);
  const mbody = await missing.json();
  assert.match(mbody.error, /not found/i);
});

test('PATCH updates label and group; 404 unknown id; 400 invalid', async () => {
  const created = await (await req('POST', '/api/favorites', { type: 'page', ref: '/automations', label: 'Auto', group: 'Nav' })).json();
  assert.equal(created.group, 'Nav');
  const res = await req('PATCH', `/api/favorites/${created.id}`, { label: 'Automations', group: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.label, 'Automations');
  assert.ok(!('group' in body));

  const missing = await req('PATCH', '/api/favorites/fav-nope', { label: 'x' });
  assert.equal(missing.status, 404);

  const bad = await req('PATCH', `/api/favorites/${created.id}`, { ref: 'x' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /unknown field/);

  const badUrl = await req('POST', '/api/favorites', { type: 'url', ref: 'javascript:alert(1)', label: 'x' });
  assert.equal(badUrl.status, 400);
});
