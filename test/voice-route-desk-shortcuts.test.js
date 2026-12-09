/**
 * GET/PUT /api/voice/desk-shortcuts and the voice PUT's dictation-chord check
 * (docs/plans/2026-10-16-desk-terminal-shortcuts.md). Temp config dirs only,
 * never the live DATA_ROOT.
 */
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
const NOT_WIN = process.platform !== 'win32' && 'Windows-only by design (desk shortcut paths are Windows paths)';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-ds-'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-project-')).replace(/\\/g, '/');
const reconciled = [];
const STATUS = { enabled: false, state: 'off', detail: '', shortcuts: 0 };

const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(dir, {
  deskDictation: { status: () => STATUS, reconcileShortcuts: (doc) => { reconciled.push(doc); } },
}));
app.use('/api/voice-bare', voiceRouter(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-ds-bare-'))));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

beforeEach(() => {
  reconciled.length = 0;
  fs.rmSync(path.join(dir, 'desk-shortcuts.json'), { force: true });
  fs.rmSync(path.join(dir, 'voice.json'), { force: true });
});

const req = (method, urlPath, body) => fetch(`${base()}${urlPath}`, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const ROW = { label: 'Proj', path: project, agent: 'pi', chord: 'ctrl+alt+1' };

test('GET on a fresh root: empty enabled table plus the controls the page builds from', async () => {
  const res = await req('GET', '/api/voice/desk-shortcuts');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.enabled, true);
  assert.deepEqual(body.rows, []);
  assert.deepEqual(body.problems, []);
  assert.deepEqual(body.agents, ['cmd', 'pi', 'claude', 'opencode']);
  assert.ok(body.keys.some((k) => k.name === 'f13' && k.bareSafe));
  assert.deepEqual(body.modifiers, ['ctrl', 'alt', 'shift', 'win']);
  assert.equal(body.dictationHotkey, null, 'dictation is off by default');
  assert.deepEqual(body.status, STATUS);
});

test('PUT stores the document, assigns ids, answers GET shape and reconciles the helper', { skip: NOT_WIN }, async () => {
  const res = await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [ROW] });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.rows[0].id, /^ds-[a-z0-9]{8}$/);
  assert.equal(body.rows[0].chord, 'ctrl+alt+1');
  assert.deepEqual(body.agents, ['cmd', 'pi', 'claude', 'opencode']);
  assert.equal(reconciled.length, 1);
  assert.deepEqual(reconciled[0], { enabled: true, rows: body.rows });
  const again = await (await req('GET', '/api/voice/desk-shortcuts')).json();
  assert.deepEqual(again.rows, body.rows);
});

test('PUT refuses a path that is not an existing directory, writing nothing', async () => {
  const res = await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [{ ...ROW, path: `${project}/missing` }] });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not an existing directory/);
  assert.equal(fs.existsSync(path.join(dir, 'desk-shortcuts.json')), false);
  assert.equal(reconciled.length, 0);
});

test('PUT refuses a bad chord, an unknown agent and a shell metacharacter', async () => {
  for (const bad of [{ chord: 'a' }, { agent: 'bash' }, { path: `${project};calc` }]) {
    const res = await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [{ ...ROW, ...bad }] });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
});

test('PUT refuses the chord dictation uses while dictation is on', { skip: NOT_WIN }, async () => {
  assert.equal((await req('PUT', '/api/voice', { desk: { enabled: true, hotkey: 'f13' } })).status, 200);
  const res = await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [{ ...ROW, chord: 'f13' }] });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /f13 already starts dictation/);
  const get = await (await req('GET', '/api/voice/desk-shortcuts')).json();
  assert.equal(get.dictationHotkey, 'f13');
});

test('voice PUT refuses a dictation hotkey an enabled shortcut already uses', { skip: NOT_WIN }, async () => {
  assert.equal((await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [{ ...ROW, chord: 'f14' }] })).status, 200);
  const res = await req('PUT', '/api/voice', { desk: { enabled: true, hotkey: 'f14' } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /f14 already opens "Proj"/);
  // With the shortcuts switched off the same chord is free for dictation.
  assert.equal((await req('PUT', '/api/voice/desk-shortcuts', { enabled: false, rows: [{ ...ROW, chord: 'f14' }] })).status, 200);
  assert.equal((await req('PUT', '/api/voice', { desk: { enabled: true, hotkey: 'f14' } })).status, 200);
});

test('a router built without deskDictation answers 503', async () => {
  assert.equal((await req('GET', '/api/voice-bare/desk-shortcuts')).status, 503);
  assert.equal((await req('PUT', '/api/voice-bare/desk-shortcuts', { enabled: true, rows: [] })).status, 503);
});
