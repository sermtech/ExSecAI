/**
 * /api/home (routes/system/home.js): status codes and bodies over a fake
 * service. 400 = bad input (HomeInputError), 502 = the write failed upstream.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import homeRouter from '../scripts/dashboard/server/routes/system/home.js';
import { HomeInputError } from '../scripts/dashboard/server/lib/home-service.js';

function serve(service) {
  const app = express();
  app.use(express.json());
  app.use('/api/home', homeRouter({ homeService: service }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}/api/home`;
      const call = (method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
        .then(async (r) => ({ status: r.status, body: await r.json() }));
      resolve({ call, close: () => server.close() });
    });
  });
}

const SNAP = { settings: {}, google: {}, weather: {}, todos: { openCount: 0, items: [], file: 'MEMORY/TODO.md', asOf: null, error: null } };

test('GET / answers the snapshot; refresh answers 202 at once', async () => {
  let refreshed = 0;
  const t = await serve({ snapshot: async () => SNAP, refresh: () => { refreshed += 1; return new Promise(() => {}); } });
  try {
    assert.deepEqual(await t.call('GET', '/'), { status: 200, body: SNAP });
    assert.deepEqual(await t.call('POST', '/refresh'), { status: 202, body: { refreshing: true } });
    assert.equal(refreshed, 1);
  } finally { t.close(); }
});

test('task edits: 200 with the task, 400 for bad input, 502 for a failed write', async () => {
  const t = await serve({
    snapshot: async () => SNAP,
    patchTask: async (id, body) => {
      if (body.status === 'bad') throw new HomeInputError('status must be needsAction or completed');
      if (body.status === 'boom') throw new Error('Task not found');
      return { id, status: body.status };
    },
    createTask: async (body) => ({ id: 'n1', title: body.title }),
  });
  try {
    assert.deepEqual(await t.call('PATCH', '/tasks/t1', { status: 'completed' }), { status: 200, body: { task: { id: 't1', status: 'completed' } } });
    assert.deepEqual(await t.call('PATCH', '/tasks/t1', { status: 'bad' }), { status: 400, body: { error: 'status must be needsAction or completed' } });
    assert.deepEqual(await t.call('PATCH', '/tasks/t1', { status: 'boom' }), { status: 502, body: { error: 'Task not found' } });
    assert.deepEqual(await t.call('POST', '/tasks', { title: 'X' }), { status: 200, body: { task: { id: 'n1', title: 'X' } } });
  } finally { t.close(); }
});

test('todo edits answer the fresh todos section', async () => {
  const calls = [];
  const t = await serve({
    snapshot: async () => SNAP,
    addTodo: async (text) => { calls.push(['add', text]); },
    patchTodo: async (body) => { calls.push(['patch', body.action]); if (body.action === 'edit') throw new HomeInputError('A todo cannot be empty'); },
  });
  try {
    assert.deepEqual(await t.call('POST', '/todos', { text: 'Buy milk' }), { status: 200, body: { todos: SNAP.todos } });
    assert.deepEqual(await t.call('PATCH', '/todos', { raw: '- [ ] x', action: 'done' }), { status: 200, body: { todos: SNAP.todos } });
    assert.equal((await t.call('PATCH', '/todos', { raw: '- [ ] x', action: 'edit', text: '' })).status, 400);
    assert.deepEqual(calls, [['add', 'Buy milk'], ['patch', 'done'], ['patch', 'edit']]);
  } finally { t.close(); }
});

test('the router refuses to be built without its service', () => {
  assert.throws(() => homeRouter({}), /homeService/);
});
