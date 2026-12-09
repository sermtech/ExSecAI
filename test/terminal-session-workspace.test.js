import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { terminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';

/**
 * workspaceId stamped onto terminal PTY session records.
 *
 * A session created for a workspace-scoped terminal must carry the workspace
 * id so the client can group sessions by workspace. Sanitize mirrors tabHint
 * exactly: non-empty string -> capped at 64 chars; absent/blank -> null.
 *
 * NOTE: createSession spawns a REAL PTY (powershell.exe on win32) in the
 * terminal host, configured here over a temp terminals dir. Every session
 * created here is closed in a finally block, and after() ends the host.
 */

const CWD = process.cwd();
const TERMINALS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-session-workspace-'));

before(() => terminalSessionManager.configure({ terminalsDir: TERMINALS_DIR }));
after(async () => {
  await terminalSessionManager.shutdownHost();
  await terminalSessionManager.shutdownAll();
  await fs.promises.rm(TERMINALS_DIR, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
});

async function withSession(options, fn) {
  const id = await terminalSessionManager.createSession(CWD, 80, 24, options);
  try {
    fn(id);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
  }
}

test('createSession with workspaceId: getSessionInfo carries it', async () => {
  await withSession({ workspaceId: 'fw-abc' }, (id) => {
    assert.strictEqual(terminalSessionManager.getSessionInfo(id).workspaceId, 'fw-abc');
  });
});

test('createSession without workspaceId: field is null, not undefined', async () => {
  await withSession({}, (id) => {
    assert.strictEqual(terminalSessionManager.getSessionInfo(id).workspaceId, null);
  });
});

test('list() rows carry the workspaceId field', async () => {
  await withSession({ workspaceId: 'fw-list' }, (id) => {
    const row = terminalSessionManager.list().find((s) => s.id === id);
    assert.ok(row, 'created session appears in list()');
    assert.strictEqual(row.workspaceId, 'fw-list');
  });
});

test('a workspaceId longer than 64 chars is truncated to 64', async () => {
  const long = 'w'.repeat(100);
  await withSession({ workspaceId: long }, (id) => {
    assert.strictEqual(terminalSessionManager.getSessionInfo(id).workspaceId, long.slice(0, 64));
  });
});

test('a blank workspaceId is treated as absent', async () => {
  await withSession({ workspaceId: '' }, (id) => {
    assert.strictEqual(terminalSessionManager.getSessionInfo(id).workspaceId, null);
  });
});
