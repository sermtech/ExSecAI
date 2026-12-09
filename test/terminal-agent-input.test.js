import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { TerminalRegistry } from '../scripts/dashboard/server/lib/terminal-registry.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import { IS_WIN } from './fixtures/shell-commands.js';

/**
 * The agent's door into project terminals (docs/plans/2026-11-04-gm-workspaces-terminals.md,
 * phase 2): who opened a terminal (`createdBy`), the notice an agent gets when it types into
 * one it did not open, the refusal of an agent send with no calling chat, and the unabridged
 * `tail` read. REAL PTYs, one manager per test over its own temp root (terminal-projects.test.js).
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };

async function waitFor(pred, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await sleep(100);
  }
  return pred();
}

async function harness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-agent-root-'));
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir);
  const mgr = new TerminalSessionManager();
  const { router, ready } = setupTerminal(root, { wsManager: { get: () => null }, terminalsDir: dir, manager: mgr });
  await ready;
  const app = express();
  app.use(express.json());
  app.use('/api/terminal', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/terminal`;
  async function api(method, p, body) {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async function close() {
    server.close();
    await mgr.shutdownHost();
    await mgr.shutdownAll();
    await fs.promises.rm(root, RM);
  }
  return { dir, mgr, api, close };
}

test('createdBy: stamped on create, shown on the row, kept on disk; absent = null (the UI path)', async () => {
  const h = await harness();
  try {
    const mine = await h.api('POST', '/projects/general/terminals', { name: 'gm', createdBy: 'general/chat-a' });
    assert.strictEqual(mine.status, 201);
    assert.strictEqual(mine.body.createdBy, 'general/chat-a');
    const ui = await h.api('POST', '/projects/general/terminals', { name: 'owner' });
    assert.strictEqual(ui.body.createdBy, null);
    const bad = await h.api('POST', '/projects/general/terminals', { createdBy: 42 });
    assert.strictEqual(bad.status, 400);
    assert.strictEqual(bad.body.code, 'bad_created_by');
    const reg = new TerminalRegistry(h.dir);
    await reg.load();
    assert.strictEqual(reg.get(mine.body.id).createdBy, 'general/chat-a');
    assert.strictEqual(reg.get(ui.body.id).createdBy, null);
    // A rename keeps the stamp.
    const renamed = await h.api('PATCH', `/terminals/${mine.body.id}`, { name: 'gm2' });
    assert.strictEqual(renamed.body.createdBy, 'general/chat-a');
  } finally { await h.close(); }
});

test('agent input: own terminal no notice, another\'s carries one, no caller is refused, UI path unchanged', async () => {
  const h = await harness();
  try {
    const mine = (await h.api('POST', '/projects/general/terminals', { name: 'gm', createdBy: 'general/chat-a' })).body;
    const owners = (await h.api('POST', '/projects/general/terminals', { name: 'build' })).body;
    const other = (await h.api('POST', '/projects/general/terminals', { name: 'side', createdBy: 'general/chat-b' })).body;

    const own = await h.api('POST', '/input', { sessionId: mine.id, text: 'echo hi', caller: 'general/chat-a' });
    assert.strictEqual(own.status, 200);
    assert.strictEqual(own.body.notice, null);

    const intoOwner = await h.api('POST', '/input', { sessionId: owners.id, text: 'echo hi', caller: 'general/chat-a' });
    assert.strictEqual(intoOwner.status, 200);
    assert.strictEqual(intoOwner.body.notice, 'typed into build, a terminal you opened');

    const intoOther = await h.api('POST', '/input', { sessionId: other.id, key: 'enter', caller: 'general/chat-a' });
    assert.strictEqual(intoOther.body.notice, 'typed into side, a terminal another chat opened');

    // No calling chat (the exsecai CLI, a heartbeat task): refused, nothing typed -- even into its "own" null-owned one.
    const before = (await h.mgr.getRenderedLines(owners.id)).join('\n');
    const unattended = await h.api('POST', '/input', { sessionId: owners.id, text: 'echo UNATTENDED', caller: null });
    assert.strictEqual(unattended.status, 403);
    assert.strictEqual(unattended.body.code, 'no_caller');
    await sleep(300);
    assert.ok(!(await h.mgr.getRenderedLines(owners.id)).join('\n').includes('UNATTENDED'), before);

    // The agent path never falls back to the voice target.
    h.mgr.setVoiceTarget(owners.id);
    const noId = await h.api('POST', '/input', { text: 'echo x', caller: 'general/chat-a' });
    assert.strictEqual(noId.status, 400);
    assert.strictEqual(noId.body.code, 'session_required');
    const badCaller = await h.api('POST', '/input', { sessionId: mine.id, text: 'x', caller: 7 });
    assert.strictEqual(badCaller.status, 400);

    // The UI / voice path (no `caller` key at all) is exactly as before: no notice field, voice target honoured.
    const voice = await h.api('POST', '/input', { text: 'echo v' });
    assert.strictEqual(voice.status, 200);
    assert.strictEqual(voice.body.sessionId, owners.id);
    assert.ok(!Object.hasOwn(voice.body, 'notice'));
  } finally { await h.close(); }
});

test('tail: the rendered screen unabridged, bounded lines, 404 unknown, 409 stopped', async () => {
  const h = await harness();
  try {
    const t = (await h.api('POST', '/projects/general/terminals', { name: 'tests', createdBy: 'general/chat-a' })).body;
    // The shell computes 42, so the typed line itself never matches (PowerShell and bash spellings).
    await h.api('POST', '/input', { sessionId: t.id, text: IS_WIN ? 'echo (6*7)' : 'echo $((6*7))', key: 'enter', caller: 'general/chat-a' });
    const seen = await waitFor(async () => {
      const r = await h.api('GET', `/terminals/${t.id}/tail`);
      return r.status === 200 && r.body.lines.some((l) => l.trim() === '42');
    });
    assert.ok(seen, 'the command output reaches the tail');
    const r = await h.api('GET', `/terminals/${t.id}/tail?lines=2`);
    assert.strictEqual(r.body.name, 'tests');
    assert.strictEqual(r.body.id, t.id);
    assert.ok(r.body.lines.length <= 2);
    for (const bad of ['0', '401', 'abc', '2.5']) {
      const b = await h.api('GET', `/terminals/${t.id}/tail?lines=${bad}`);
      assert.strictEqual(b.status, 400, bad);
      assert.strictEqual(b.body.code, 'bad_lines');
    }
    assert.strictEqual((await h.api('GET', '/terminals/nope/tail')).status, 404);
    // Stop the shell (registered, not running).
    await h.mgr.shutdownHost();
    await waitFor(() => h.mgr.isStopped(t.id));
    const stopped = await h.api('GET', `/terminals/${t.id}/tail`);
    assert.strictEqual(stopped.status, 409);
    assert.strictEqual(stopped.body.code, 'terminal_stopped');
  } finally { await h.close(); }
});

test('restart and close follow the same caller rule: no caller refused, another\'s terminal carries a notice', async () => {
  const h = await harness();
  try {
    const owners = (await h.api('POST', '/projects/general/terminals', { name: 'build' })).body;
    const mine = (await h.api('POST', '/projects/general/terminals', { name: 'gm', createdBy: 'general/chat-a' })).body;

    const r403 = await h.api('POST', `/terminals/${owners.id}/restart`, { caller: null });
    assert.strictEqual(r403.status, 403);
    const c403 = await h.api('DELETE', `/sessions/${owners.id}`, { caller: null });
    assert.strictEqual(c403.status, 403);
    assert.ok(h.mgr.getTerminalRow(owners.id), 'a refused close leaves the terminal');

    const rOther = await h.api('POST', `/terminals/${owners.id}/restart`, { caller: 'general/chat-a' });
    assert.strictEqual(rOther.status, 200);
    assert.strictEqual(rOther.body.notice, 'restarted build, a terminal you opened');
    assert.strictEqual(rOther.body.name, 'build');
    const rOwn = await h.api('POST', `/terminals/${mine.id}/restart`, { caller: 'general/chat-a' });
    assert.strictEqual(rOwn.body.notice, null);

    const cOther = await h.api('DELETE', `/sessions/${owners.id}`, { caller: 'general/chat-a' });
    assert.deepStrictEqual(cOther.body, { ok: true, notice: 'closed build, a terminal you opened' });
    const cOwn = await h.api('DELETE', `/sessions/${mine.id}`, { caller: 'general/chat-a' });
    assert.deepStrictEqual(cOwn.body, { ok: true, notice: null });

    // The UI path is unchanged.
    const ui = (await h.api('POST', '/projects/general/terminals', { name: 'ui' })).body;
    assert.ok(!Object.hasOwn((await h.api('POST', `/terminals/${ui.id}/restart`)).body, 'notice'));
    assert.deepStrictEqual((await h.api('DELETE', `/sessions/${ui.id}`)).body, { ok: true });
  } finally { await h.close(); }
});
