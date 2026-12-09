/**
 * capabilities/thread.js (plan docs/plans/2026-11-02-gm-super-agent-router.md, P2).
 * Actions run through a REAL registry against the REAL workspace threads router over
 * loopback HTTP, on a temp workspace; only the ThreadManager is a recording stand-in
 * (no agent session is ever started). The thread store is the real one.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import workspaceThreadsRouter from '../scripts/dashboard/server/routes/workspace/threads.js';
import thread from '../scripts/dashboard/server/lib/capabilities/thread.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { createThread, updateThread, readThread } from '../scripts/dashboard/server/lib/thread-store.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

function env() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-thread-ws-'));
  const calls = [];
  const wsManager = { get: (id) => (id === 'ws1' ? { id, name: 'One', directory: dir } : null) };
  const threadManager = {
    async delegate(workspaceId, opts) {
      calls.push(['delegate', workspaceId, opts]);
      if (opts.mode === 'worktree' && opts.prompt.includes('not-a-repo')) throw new Error('Worktree mode requires the workspace folder to be a git repository');
      const t = createThread(dir, { title: opts.title, prompt: opts.prompt, mode: opts.mode || 'worktree', model: opts.model ?? null, planFirst: opts.planFirst ?? true });
      return updateThread(dir, t.id, { status: 'queued' });
    },
    async steer(workspaceId, threadId, text) {
      calls.push(['steer', workspaceId, threadId, text]);
      if (readThread(dir, threadId)?.status === 'done') throw new Error('Thread is not live');
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/workspaces/:id/threads', workspaceThreadsRouter(wsManager, threadManager));
  const server = app.listen(0);
  servers.push(server);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-thread-data-'));
  const registry = createCapabilityRegistry({
    modules: [thread],
    api: makeApi(`http://127.0.0.1:${server.address().port}`),
    cardStore: createCardStore({ dir: path.join(dataRoot, 'CAPABILITIES') }),
    projectRoot: dataRoot,
    dataRoot,
  });
  const invoke = (action, params) => registry.invoke({ capability: 'thread', action, params });
  return { dir, calls, invoke, registry };
}

test('registers with delegate and steer as writes, status as a read, and NO stop', () => {
  const e = env();
  const mod = e.registry.list().capabilities.find((m) => m.id === 'thread');
  const risks = Object.fromEntries(mod.actions.map((a) => [a.name, a.risk]));
  assert.deepEqual(risks, { delegate: 'write', steer: 'write', status: 'read' });
});

test('delegate: posts prompt, title, mode and model to the workspace route and prints the handle', async () => {
  const e = env();
  const { text, card } = await e.invoke('delegate', { workspace: 'ws1', prompt: 'Fix the ledger rounding', title: 'Ledger fix', mode: 'worktree', model: 'some/model' });
  assert.equal(card, undefined, 'a write makes no card');
  assert.deepEqual(e.calls[0].slice(0, 2), ['delegate', 'ws1']);
  assert.equal(e.calls[0][2].prompt, 'Fix the ledger rounding');
  assert.equal(e.calls[0][2].title, 'Ledger fix');
  assert.equal(e.calls[0][2].mode, 'worktree');
  assert.equal(e.calls[0][2].model, 'some/model');
  assert.match(text, /^Delegated thread\/ws1\/th-[\w-]+ \(worktree, some\/model, queued\): "Ledger fix"/);
  assert.match(text, /plans first|plan/i);
});

test('delegate: optional fields are left out so the route defaults apply; a route refusal reaches the caller with its status', async () => {
  const e = env();
  await e.invoke('delegate', { workspace: 'ws1', prompt: 'Do a thing' });
  assert.equal(e.calls[0][2].mode, undefined);
  assert.equal(e.calls[0][2].model, undefined);
  await assert.rejects(e.invoke('delegate', { workspace: 'ws1', prompt: 'not-a-repo job', mode: 'worktree' }), (err) => err.status === 400 && /git repository/.test(err.message));
  await assert.rejects(e.invoke('delegate', { workspace: 'nope', prompt: 'x' }), (err) => err.status === 404);
});

test('delegate refuses a mode outside local|worktree and an empty prompt before any call', async () => {
  const e = env();
  await assert.rejects(e.invoke('delegate', { workspace: 'ws1', prompt: 'x', mode: 'cloud' }), (err) => err.status === 400);
  await assert.rejects(e.invoke('delegate', { workspace: 'ws1', prompt: '' }), (err) => err.status === 400);
  assert.deepEqual(e.calls, []);
});

test('steer: sends the text to that thread and says what status it is in', async () => {
  const e = env();
  const t = createThread(e.dir, { title: 'Live one', prompt: 'p', mode: 'local' });
  updateThread(e.dir, t.id, { status: 'queued' });
  updateThread(e.dir, t.id, { status: 'running' });
  const { text } = await e.invoke('steer', { workspace: 'ws1', threadId: t.id, text: 'Use the v2 helper instead' });
  assert.deepEqual(e.calls, [['steer', 'ws1', t.id, 'Use the v2 helper instead']]);
  assert.equal(text, `Steered thread/ws1/${t.id} (running).`);
});

test('steer: a thread that cannot take it fails loudly', async () => {
  const e = env();
  const t = createThread(e.dir, { title: 'Old', prompt: 'p', mode: 'local' });
  updateThread(e.dir, t.id, { status: 'queued' });
  updateThread(e.dir, t.id, { status: 'running' });
  updateThread(e.dir, t.id, { status: 'done' });
  await assert.rejects(e.invoke('steer', { workspace: 'ws1', threadId: t.id, text: 'hi' }), /Failed to steer/);
  await assert.rejects(e.invoke('steer', { workspace: 'ws1', threadId: 'th-nosuchthread', text: 'hi' }), (err) => err.status === 404 || /not found/i.test(err.message));
});

test('status with a threadId: one thread, its state, runtime and result', async () => {
  const e = env();
  const t = createThread(e.dir, { title: 'Ledger fix', prompt: 'p', mode: 'worktree', model: 'some/model' });
  updateThread(e.dir, t.id, { status: 'queued' });
  updateThread(e.dir, t.id, { status: 'running' });
  updateThread(e.dir, t.id, { result: { summary: 'Edited 2 file(s) (+3 / -1)', files: 2 } });
  updateThread(e.dir, t.id, { status: 'needs_review' });
  const { text } = await e.invoke('status', { workspace: 'ws1', threadId: t.id });
  assert.ok(text.startsWith(`thread/ws1/${t.id}: "Ledger fix" -- needs_review (worktree, some/model)`), text);
  assert.ok(text.includes('result: Edited 2 file(s) (+3 / -1)'), text);
});

test('status without a threadId: a short newest-first list with handles, and a count of the rest', async () => {
  const e = env();
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const t = createThread(e.dir, { title: `Job ${i}`, prompt: 'p', mode: 'local' });
    updateThread(e.dir, t.id, { status: 'queued' });
    ids.push(t.id);
  }
  const { text } = await e.invoke('status', { workspace: 'ws1' });
  const lines = text.split('\n');
  assert.match(lines[0], /^Threads in ws1: 12 \(10 shown/);
  assert.equal(lines.filter((l) => l.startsWith('- ')).length, 10);
  assert.ok(lines[1].includes('[thread/ws1/th-'), text);
  assert.match(text, /2 more not shown/);
});

test('status on an empty workspace says so; an unknown thread is a 404', async () => {
  const e = env();
  const { text } = await e.invoke('status', { workspace: 'ws1' });
  assert.match(text, /No threads in ws1/);
  await assert.rejects(e.invoke('status', { workspace: 'ws1', threadId: 'th-nosuchthread' }), (err) => err.status === 404 || /not found/i.test(err.message));
});

test('the job adapter is the registry minimum: no thread starts a job card', async () => {
  assert.deepEqual(thread.job.watch('x'), []);
  await assert.rejects(thread.job.snapshot('x'), /start no jobs/);
});
