import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import promptsRouter from '../scripts/dashboard/server/routes/content/prompts.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pws-'));
const tasksDir = path.join(root, 'TASKS');
const configDir = path.join(root, 'CONFIG');
const proj = path.join(root, 'proj');
for (const d of [tasksDir, configDir, proj]) fs.mkdirSync(d);
fs.writeFileSync(path.join(configDir, 'workspaces.json'), JSON.stringify({
  workspaces: { 'fw-a': { id: 'fw-a', directory: proj.split(path.sep).join('/') } },
}));

const app = express();
app.use(express.json());
app.use('/api/prompts', promptsRouter(tasksDir, configDir));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const send = (method, p, body) => fetch(`${base()}${p}`, {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const fileOf = (name) => fs.readFileSync(path.join(tasksDir, 'PROMPTS', name), 'utf8');

test('POST with an unknown workspace is refused with 400 and writes nothing', async () => {
  const res = await send('POST', '/api/prompts', { title: 'T', text: 'x', workspace: 'fw-nope' });
  assert.strictEqual(res.status, 400);
  assert.match((await res.json()).error, /fw-nope/);
  assert.strictEqual(fs.existsSync(path.join(tasksDir, 'PROMPTS')), false);
});

test('POST with a registered workspace stores it and lists it', async () => {
  const res = await send('POST', '/api/prompts', { title: 'Weekly', text: 'do it', workspace: 'fw-a', access: 'full' });
  assert.strictEqual(res.status, 201);
  const made = await res.json();
  assert.strictEqual(made.workspace, 'fw-a');
  assert.match(fileOf(made.fileName), /^Workspace: fw-a$/m);
  const list = await (await fetch(`${base()}/api/prompts`)).json();
  assert.strictEqual(list.find((p) => p.id === made.id).workspace, 'fw-a');
});

test('PUT keeps the workspace when the update does not mention it, and clears it on empty string', async () => {
  const made = await (await send('POST', '/api/prompts', { title: 'Keep', text: 'x', workspace: 'fw-a', access: 'full' })).json();
  const kept = await (await send('PUT', `/api/prompts/${made.id}`, { text: 'changed' })).json();
  assert.strictEqual(kept.workspace, 'fw-a');
  const cleared = await (await send('PUT', `/api/prompts/${made.id}`, { workspace: '' })).json();
  assert.strictEqual(cleared.workspace, undefined);
  assert.doesNotMatch(fileOf(made.fileName), /^Workspace:/m);
});

test('PUT with an unknown workspace is refused with 400 and leaves the file alone', async () => {
  const made = await (await send('POST', '/api/prompts', { title: 'Guard', text: 'x', workspace: 'fw-a', access: 'full' })).json();
  const before = fileOf(made.fileName);
  const res = await send('PUT', `/api/prompts/${made.id}`, { workspace: 'fw-nope' });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(fileOf(made.fileName), before);
});

test('a workspace without an access tier is refused with 400, naming both choices', async () => {
  const res = await send('POST', '/api/prompts', { title: 'NoAccess', text: 'x', workspace: 'fw-a' });
  assert.strictEqual(res.status, 400);
  assert.match((await res.json()).error, /read-only.*full/);
});

test('an invalid access value is refused with 400', async () => {
  const res = await send('POST', '/api/prompts', { title: 'Bad', text: 'x', workspace: 'fw-a', access: 'write' });
  assert.strictEqual(res.status, 400);
});

test('access is stored beside the workspace, listed, kept on PUT, and dropped with the workspace', async () => {
  const made = await (await send('POST', '/api/prompts', { title: 'Acc', text: 'x', workspace: 'fw-a', access: 'read-only' })).json();
  assert.strictEqual(made.access, 'read-only');
  assert.match(fileOf(made.fileName), /^Access: read-only$/m);
  const kept = await (await send('PUT', `/api/prompts/${made.id}`, { text: 'y' })).json();
  assert.strictEqual(kept.access, 'read-only');
  const flipped = await (await send('PUT', `/api/prompts/${made.id}`, { access: 'full' })).json();
  assert.strictEqual(flipped.access, 'full');
  const cleared = await (await send('PUT', `/api/prompts/${made.id}`, { workspace: '' })).json();
  assert.strictEqual(cleared.workspace, undefined);
  assert.strictEqual(cleared.access, undefined);
  assert.doesNotMatch(fileOf(made.fileName), /^Access:/m);
});

test('a Workspace line in the prompt BODY is not a setting, and survives an edit as body text', async () => {
  const made = await (await send('POST', '/api/prompts', { title: 'Body', text: 'say this:\nWorkspace: fw-a\nAccess: full' })).json();
  assert.strictEqual(made.workspace, undefined);
  const list = await (await fetch(`${base()}/api/prompts`)).json();
  assert.strictEqual(list.find((p) => p.id === made.id).workspace, undefined);
  const edited = await (await send('PUT', `/api/prompts/${made.id}`, { title: 'Body2' })).json();
  assert.strictEqual(edited.workspace, undefined);
  assert.match(edited.text, /Workspace: fw-a/);
});

test('PUT with workspace null clears it; access without any workspace is a 400', async () => {
  const made = await (await send('POST', '/api/prompts', { title: 'Null', text: 'x', workspace: 'fw-a', access: 'full' })).json();
  const cleared = await (await send('PUT', `/api/prompts/${made.id}`, { workspace: null })).json();
  assert.strictEqual(cleared.workspace, undefined);
  const res = await send('PUT', `/api/prompts/${made.id}`, { access: 'full' });
  assert.strictEqual(res.status, 400);
  assert.match((await res.json()).error, /workspace/i);
});
