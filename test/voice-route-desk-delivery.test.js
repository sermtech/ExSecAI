/**
 * The headset-button routes in routes/content/voice.js
 * (docs/plans/2026-10-21-headset-button.md): the composer delivery claim and
 * settle, the controls GET /desk-dictation serves, and the headset key's
 * collision with a terminal shortcut, refused from both writers. The service
 * is a fake; temp config dirs only, never the live DATA_ROOT.
 */
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
const NOT_WIN = process.platform !== 'win32' && 'Windows-only by design (desk shortcut paths are Windows paths)';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-dd-'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-project-')).replace(/\\/g, '/');

/** A delivery registry with the service's answers, so the route mapping is what is tested. */
const claims = [];
const settles = [];
const fakeDesk = {
  status: () => ({ state: 'armed' }),
  reconcileShortcuts: () => {},
  claim: (id, tab) => {
    claims.push({ id, tab });
    if (id === 'dd-1') return { status: 'ok', delivery: { id, text: 'hello', output: 'composer' } };
    if (id === 'dd-2') return { status: 'claimed' };
    return { status: 'unknown' };
  },
  settle: (id, outcome, detail) => { settles.push({ id, outcome, detail }); return id === 'dd-1'; },
};

const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(dir, { deskDictation: fakeDesk }));
app.use('/api/voice-bare', voiceRouter(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-dd-bare-'))));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

beforeEach(() => {
  claims.length = 0;
  settles.length = 0;
  fs.rmSync(path.join(dir, 'desk-shortcuts.json'), { force: true });
  fs.rmSync(path.join(dir, 'voice.json'), { force: true });
});

const req = (method, urlPath, body) => fetch(`${base()}${urlPath}`, {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('GET /desk-dictation serves the stop modes, the outputs and the headset key', async () => {
  const body = await (await req('GET', '/api/voice/desk-dictation')).json();
  assert.deepEqual(body.stopModes, ['hold', 'toggle', 'silence', 'endword', 'smartturn']);
  assert.deepEqual(body.outputs, ['paste', 'paste_enter', 'composer', 'composer_send', 'agent']);
  assert.equal(body.headsetHotkey, 'media_play_pause');
});

test('claim: 200 with the text for the first tab, 409 once claimed, 404 for an unknown id', async () => {
  const ok = await req('POST', '/api/voice/desk-delivery/dd-1/claim', { tab: 'tab-a', visibility: 'visible', focused: true });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: 'dd-1', text: 'hello', output: 'composer' });
  assert.deepEqual(claims[0], { id: 'dd-1', tab: 'tab-a' });
  assert.equal((await req('POST', '/api/voice/desk-delivery/dd-2/claim', { tab: 'tab-b' })).status, 409);
  assert.equal((await req('POST', '/api/voice/desk-delivery/dd-9/claim', { tab: 'tab-b' })).status, 404);
});

test('claim without a tab id is a 400 and reaches no registry', async () => {
  assert.equal((await req('POST', '/api/voice/desk-delivery/dd-1/claim', {})).status, 400);
  assert.equal(claims.length, 0);
});

test('settle: 204 for a known delivery, 404 for an unknown one, 400 for an unknown outcome', async () => {
  const ok = await req('POST', '/api/voice/desk-delivery/dd-1/settle', { outcome: 'sent' });
  assert.equal(ok.status, 204);
  assert.deepEqual(settles[0], { id: 'dd-1', outcome: 'sent', detail: undefined });
  assert.equal((await req('POST', '/api/voice/desk-delivery/dd-9/settle', { outcome: 'failed', detail: 'x' })).status, 404);
  assert.equal((await req('POST', '/api/voice/desk-delivery/dd-1/settle', { outcome: 'maybe' })).status, 400);
  assert.equal(settles.length, 2, 'the bad outcome never reached the registry');
});

test('a router built without deskDictation answers 503 on both delivery routes', async () => {
  assert.equal((await req('POST', '/api/voice-bare/desk-delivery/dd-1/claim', { tab: 't' })).status, 503);
  assert.equal((await req('POST', '/api/voice-bare/desk-delivery/dd-1/settle', { outcome: 'sent' })).status, 503);
});

const ROW = { label: 'Proj', path: project, agent: 'pi', chord: 'media_play_pause' };

test('PUT /desk-shortcuts refuses a row on the headset key while the headset is on', async () => {
  assert.equal((await req('PUT', '/api/voice', { desk: { headsetEnabled: true } })).status, 200);
  const res = await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [ROW] });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /headset/);
  assert.equal(fs.existsSync(path.join(dir, 'desk-shortcuts.json')), false);
});

test('the voice PUT refuses turning the headset on while an enabled shortcut holds its key', { skip: NOT_WIN }, async () => {
  assert.equal((await req('PUT', '/api/voice/desk-shortcuts', { enabled: true, rows: [ROW] })).status, 200);
  const res = await req('PUT', '/api/voice', { desk: { headsetEnabled: true } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /media_play_pause already opens "Proj"/);
  // With the shortcuts switched off the key is free for the headset.
  assert.equal((await req('PUT', '/api/voice/desk-shortcuts', { enabled: false, rows: [ROW] })).status, 200);
  assert.equal((await req('PUT', '/api/voice', { desk: { headsetEnabled: true } })).status, 200);
});
