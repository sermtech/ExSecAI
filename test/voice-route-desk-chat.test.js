/**
 * The voice routes' desk CHAT checks (docs/plans/2026-10-21-desk-chat-hotkey.md):
 * a target project must exist, the chat chord may not take one an enabled desk
 * shortcut uses -- in either order of saving -- and GET /desk-shortcuts names
 * the chat chord while desk chat is on. Temp config dirs only.
 */
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
const NOT_WIN = process.platform !== 'win32' && 'Windows-only by design (desk shortcut paths are Windows paths)';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-dc-'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-project-')).replace(/\\/g, '/');
const STATUS = { enabled: false, state: 'off', detail: '', shortcuts: 0 };

const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(dir, {
  deskDictation: { status: () => STATUS, reconcileShortcuts: () => {} },
  wsManager: { get: (id) => (id === 'fw-known' ? { id, directory: project } : null) },
}));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

beforeEach(() => {
  fs.rmSync(path.join(dir, 'desk-shortcuts.json'), { force: true });
  fs.rmSync(path.join(dir, 'voice.json'), { force: true });
});

const req = (method, urlPath, body) => fetch(`${base()}${urlPath}`, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('a project target must name a workspace that exists', async () => {
  const bad = await req('PUT', '/api/voice', { desk: { chatTarget: 'workspace:fw-gone' } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /No workspace with id "fw-gone"/);
  const ok = await req('PUT', '/api/voice', { desk: { chatEnabled: true, chatTarget: 'workspace:fw-known' } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).desk.chatTarget, 'workspace:fw-known');
});

test('the chat chord may not take an enabled shortcut chord', { skip: NOT_WIN }, async () => {
  const row = { label: 'Proj', path: project, agent: 'pi', chord: 'ctrl+alt+1' };
  assert.equal((await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [row] })).status, 200);
  const res = await req('PUT', '/api/voice', { desk: { chatEnabled: true, chatHotkey: 'ctrl+alt+1' } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /already opens "Proj"/);
});

test('a shortcut may not take the chat chord while desk chat is on', { skip: NOT_WIN }, async () => {
  const off = await (await req('GET', '/api/voice/desk-shortcuts')).json();
  assert.equal(off.chatHotkey, null, 'desk chat is off by default');
  assert.equal((await req('PUT', '/api/voice', { desk: { chatEnabled: true } })).status, 200);
  const row = { label: 'Proj', path: project, agent: 'pi', chord: 'ctrl+numpad_multiply' };
  const res = await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [row] });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /already talks to the agent/);
  const body = await (await req('GET', '/api/voice/desk-shortcuts')).json();
  assert.equal(body.chatHotkey, 'ctrl+numpad_multiply');
});

test('the chat chord is free for a shortcut while desk chat is off', { skip: NOT_WIN }, async () => {
  const row = { label: 'Proj', path: project, agent: 'pi', chord: 'ctrl+numpad_multiply' };
  assert.equal((await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [row] })).status, 200);
  // ...and turning chat on afterwards is then refused, naming the shortcut.
  const res = await req('PUT', '/api/voice', { desk: { chatEnabled: true } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /already opens "Proj"/);
});

test('GET /desk-dictation offers the agent output', async () => {
  const body = await (await req('GET', '/api/voice/desk-dictation')).json();
  assert.ok(body.outputs.includes('agent'));
});
