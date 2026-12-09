/**
 * Wake-head catalog routes (docs/plans/2026-10-25-rebindable-wake-words.md, phase 2):
 * GET /api/voice/wake-heads, GET /api/voice/wake-heads/:file, and the PUT /api/voice
 * refusal of a wake.words key naming a head that is not in the catalog.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { BUILTIN_WAKE_HEADS } from '../scripts/core/voice-wake-set.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-wake-heads-'));
const configDir = path.join(root, 'CONFIG');
const wakeHeadsDir = path.join(configDir, 'wake-heads');
fs.mkdirSync(wakeHeadsDir, { recursive: true });
const PHOENIX = Buffer.from('fake-onnx-phoenix-bytes');
fs.writeFileSync(path.join(wakeHeadsDir, 'hey_phoenix.onnx'), PHOENIX);
fs.writeFileSync(path.join(wakeHeadsDir, 'notes.txt'), 'ignored');
fs.writeFileSync(path.join(wakeHeadsDir, 'Bad-Name.onnx'), 'ignored');

const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(configDir, { wakeHeadsDir }));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}/api/voice`;
after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const put = (body) => fetch(base(), {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('workspace context defines wakeHeadsDir under CONFIG', () => {
  const ctx = createWorkspaceContext(root);
  assert.equal(ctx.wakeHeadsDir, path.join(root, 'CONFIG', 'wake-heads'));
});

test('manifest lists the built-in head then each valid trained file', async () => {
  const res = await fetch(`${base()}/wake-heads`);
  assert.equal(res.status, 200);
  const { heads } = await res.json();
  assert.deepEqual(heads[0], JSON.parse(JSON.stringify(BUILTIN_WAKE_HEADS[0])));
  assert.equal(heads.length, 2);
  const sha = crypto.createHash('sha256').update(PHOENIX).digest('hex');
  assert.deepEqual(heads[1], {
    id: 'hey_phoenix', phrase: 'hey phoenix', names: [],
    url: `/api/voice/wake-heads/hey_phoenix.onnx?v=${sha.slice(0, 12)}`,
    sha256: sha, bytes: PHOENIX.length,
  });
});

test('manifest is scanned per request', async () => {
  fs.writeFileSync(path.join(wakeHeadsDir, 'hey_later.onnx'), 'x');
  const { heads } = await (await fetch(`${base()}/wake-heads`)).json();
  assert.ok(heads.some((h) => h.id === 'hey_later'));
  fs.rmSync(path.join(wakeHeadsDir, 'hey_later.onnx'));
});

test('a missing wake-heads directory yields only the built-ins', async () => {
  const lone = express();
  lone.use('/api/voice', voiceRouter(configDir, { wakeHeadsDir: path.join(root, 'nope') }));
  const s = lone.listen(0);
  try {
    const { heads } = await (await fetch(`http://127.0.0.1:${s.address().port}/api/voice/wake-heads`)).json();
    assert.deepEqual(heads.map((h) => h.id), ['hey_jarvis']);
  } finally { s.close(); }
});

test('GET :file serves the bytes as octet-stream', async () => {
  const res = await fetch(`${base()}/wake-heads/hey_phoenix.onnx?v=abc`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/octet-stream/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PHOENIX);
});

test('GET :file 404 names the id; invalid names are 400', async () => {
  const missing = await fetch(`${base()}/wake-heads/hey_ghost.onnx`);
  assert.equal(missing.status, 404);
  assert.match((await missing.json()).error, /hey_ghost/);
  for (const bad of ['Bad-Name.onnx', 'hey_phoenix.txt', '..%2Fvoice.json', 'a.b.onnx']) {
    const res = await fetch(`${base()}/wake-heads/${bad}`);
    assert.equal(res.status, 400, bad);
  }
});

test('PUT refuses a wake.words key that is not in the catalog', async () => {
  const res = await put({ wake: { words: { hey_ghost: 'general' } } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /hey_ghost/);
});

test('PUT accepts builtin and installed ids, and ignores null values', async () => {
  assert.equal((await put({ wake: { words: { hey_jarvis: 'general', hey_phoenix: null } } })).status, 200);
  assert.equal((await put({ wake: { words: { hey_ghost: null } } })).status, 200);
});
