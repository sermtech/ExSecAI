import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { REGISTRY_FILE } from '../scripts/dashboard/server/lib/terminal-registry.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';

/**
 * "Open terminal here" (docs/plans/2026-10-14-workspace-explorer-and-terminal-rows-spec.md,
 * Design 2): POST /api/terminal/projects/:wsKey/terminals takes an optional
 * PROJECT-RELATIVE `subdir`. It is resolved with core/safe-path.js#resolveWithin
 * against the project directory and must be an existing directory; anything else
 * is 400 `bad_subdir` with no PTY spawned and no registry entry written.
 *
 * Real PTYs (the repo's convention); every test owns its manager and temp dirs.
 */

const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `terminal-subdir-${prefix}-`));

async function harness() {
  const root = tmp('root');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(root, 'MEMORY', 'notes'), { recursive: true });
  const wsDir = tmp('ws');
  fs.mkdirSync(path.join(wsDir, 'scripts', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'package.json'), '{}');
  // A junction INSIDE the project that points OUT of it: textually inside, really outside.
  const outside = tmp('outside');
  fs.symlinkSync(outside, path.join(wsDir, 'link-out'), 'junction');
  const mgr = new TerminalSessionManager();
  const wsManager = { get: (id) => (id === 'ws-a' ? { directory: wsDir } : null) };
  const { router, ready } = setupTerminal(root, { wsManager, terminalsDir: dir, manager: mgr });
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
  const registryIds = () => {
    const file = path.join(dir, REGISTRY_FILE);
    return fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).terminals) : [];
  };
  async function close() {
    server.close();
    await mgr.shutdownHost();
    await mgr.shutdownAll();
    await fs.promises.rm(root, RM);
    // The link only, never its target: a Windows junction is removed with rmdir, a POSIX symlink with unlink.
    const link = path.join(wsDir, 'link-out');
    await (process.platform === 'win32' ? fs.promises.rmdir(link) : fs.promises.unlink(link));
    await fs.promises.rm(wsDir, RM);
    await fs.promises.rm(outside, RM);
  }
  return { root, wsDir, mgr, api, registryIds, close };
}

test('subdir: the terminal is spawned in, and stores, the folder inside the project; restart reopens there', async () => {
  const h = await harness();
  try {
    const r = await h.api('POST', '/projects/ws-a/terminals', { subdir: 'scripts/deep' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const want = path.join(h.wsDir, 'scripts', 'deep');
    assert.strictEqual(r.body.cwd, want);
    assert.strictEqual(r.body.workspaceId, 'ws-a');
    assert.strictEqual(h.mgr.sessions.get(r.body.id).cwd, want, 'the PTY runs there');
    assert.deepStrictEqual(h.registryIds(), [r.body.id]);

    const again = await h.api('POST', `/terminals/${r.body.id}/restart`);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.cwd, want, 'restart keeps the folder');
  } finally {
    await h.close();
  }
});

test('subdir: General resolves under the data root', async () => {
  const h = await harness();
  try {
    const r = await h.api('POST', '/projects/general/terminals', { subdir: 'MEMORY/notes' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.cwd, path.join(h.root, 'MEMORY', 'notes'));
    assert.strictEqual(r.body.workspaceId, null);
  } finally {
    await h.close();
  }
});

test('subdir: an escape, an absolute path, a junction out, a file, a missing folder and a non-string are 400 bad_subdir; nothing spawned or registered', async () => {
  const h = await harness();
  try {
    const cases = [
      '..\\..',
      '../elsewhere',
      path.join(os.tmpdir()),
      'package.json',
      'no-such-folder',
      'link-out',
      '',
      42,
    ];
    for (const subdir of cases) {
      const r = await h.api('POST', '/projects/ws-a/terminals', { subdir });
      assert.strictEqual(r.status, 400, `${JSON.stringify(subdir)} -> ${r.status} ${JSON.stringify(r.body)}`);
      assert.strictEqual(r.body.code, 'bad_subdir', `${JSON.stringify(subdir)} -> ${JSON.stringify(r.body)}`);
      assert.strictEqual(typeof r.body.error, 'string');
    }
    assert.strictEqual(h.mgr.list().length, 0, 'no terminal listed');
    assert.strictEqual(h.mgr.sessions.size, 0, 'no PTY spawned');
    assert.deepStrictEqual(h.registryIds(), [], 'no registry entry');
  } finally {
    await h.close();
  }
});
