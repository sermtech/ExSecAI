/**
 * PUT /api/voice roster existence check.
 *
 * A roster entry must name a workspace the manager knows -- a dead id is a call
 * phrase that cancels every turn it hears -- EXCEPT the reserved main-chat
 * sentinel, which has no workspace behind it by design: it routes a spoken turn
 * to the shared chat panel. `wsManager.get('main-chat')` is undefined, so
 * without the skip the one legal non-`fw-*` roster id would be unsaveable.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
import { MAIN_CHAT_WORKSPACE_ID } from '../scripts/core/voice-routing.js';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-roster-'));

const app = express();
app.use(express.json());
// The manager knows exactly one workspace, so the refusal and the skip are
// both observable against it.
const wsManager = { get: (id) => (id === 'fw-work' ? { id: 'fw-work' } : undefined) };
app.use('/api/voice', voiceRouter(configDir, { wsManager }));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function put(body) {
  return fetch(`${base()}/api/voice`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('a roster entry naming an unknown workspace is refused with a 400', async () => {
  const res = await put({
    routing: { mode: 'multi', agents: [{ phrase: 'agent ghost', workspaceId: 'fw-gone' }] },
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /fw-gone/);
});

test('the manager sentinel is NOT checked against the workspace registry', async () => {
  const res = await put({
    routing: {
      mode: 'multi',
      agents: [
        { phrase: 'agent work', workspaceId: 'fw-work' },
        { phrase: 'agent manager', workspaceId: 'manager' },
      ],
    },
  });
  assert.equal(res.status, 200);
});

test('the main-chat sentinel is NOT checked against the workspace registry', async () => {
  const res = await put({
    routing: {
      mode: 'multi',
      agents: [
        { phrase: 'agent work', workspaceId: 'fw-work' },
        { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
      ],
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.routing.agents.some((a) => a.workspaceId === MAIN_CHAT_WORKSPACE_ID));
});
