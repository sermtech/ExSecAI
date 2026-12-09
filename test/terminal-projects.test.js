import { test, mock } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { TerminalSessionManager, MAX_TERMINALS_PER_PROJECT } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { writeCheckpoint } from '../scripts/dashboard/server/lib/terminal-checkpoint.js';
import { REGISTRY_FILE } from '../scripts/dashboard/server/lib/terminal-registry.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import { computedEcho, failWith, PROMPT_RE } from './fixtures/shell-commands.js';

/**
 * Project terminals, phase 1 (docs/plans/2026-10-14-project-terminals-spec.md):
 * a server registry of terminals that outlive their shells, stable ids across
 * restarts, no idle kill, no prune of registered checkpoints, the per-project
 * cap, and the /api/terminal project REST surface.
 *
 * REAL PTYs (powershell.exe on win32), the repo's convention: there is no
 * node-pty fake. Every test builds its OWN manager over its OWN temp
 * directory and shuts it down in a finally block, so no shell outlives a test
 * and no test shares registry state with another or with the singleton.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A just-killed shell holds its cwd open for a moment (EBUSY on rmdir). */
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const MISSING = path.join(os.tmpdir(), 'exsecai-terminal-projects-missing-dir');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `terminal-projects-${prefix}-`));
}

function readRegistry(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, REGISTRY_FILE), 'utf8'));
}

async function waitFor(pred, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await sleep(100);
  }
  return pred();
}

/** A live terminal's rendered screen (the server-side emulator), as one string. */
const text = async (mgr, id) => ((await mgr.getRenderedLines(id)) ?? []).join('\n');
const waitForPrompt = (mgr, id) => waitFor(async () => PROMPT_RE.test(await text(mgr, id)));

/**
 * One manager + router + HTTP server over a fresh data root. `seed(dir)` runs
 * BEFORE the manager boots, to plant a registry or checkpoints.
 */
async function harness({ seed } = {}) {
  const root = tmp('root');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir);
  const wsDir = tmp('ws');
  if (seed) seed(dir, { root, wsDir });
  const mgr = new TerminalSessionManager();
  const wsManager = {
    get: (id) => (id === 'ws-a' ? { directory: wsDir } : id === 'ws-gone' ? { directory: MISSING } : null),
  };
  const { router, wss, ready } = setupTerminal(root, { wsManager, terminalsDir: dir, manager: mgr });
  await ready;
  const app = express();
  app.use(express.json({ limit: '5mb' }));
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
    // Ends the host and its shells: the dashboard's own shutdown leaves them running.
    await mgr.shutdownHost();
    await mgr.shutdownAll();
    await fs.promises.rm(root, RM);
    await fs.promises.rm(wsDir, RM);
  }
  return { root, dir, wsDir, mgr, wss, api, base, close };
}

/** Plant a registry file with N stopped entries for one project. */
function seedRegistry(dir, terminals, layouts = {}) {
  fs.writeFileSync(path.join(dir, REGISTRY_FILE), JSON.stringify({ version: 1, terminals, layouts }));
}

const entry = (id, workspaceId, cwd, extra = {}) => ({ id, workspaceId, name: id, color: null, cwd, createdAt: 1, ...extra });

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.sent = [];
  ws.send = (data) => ws.sent.push(JSON.parse(data));
  return ws;
}

function attach(wss, msg) {
  const ws = fakeSocket();
  wss.emit('connection', ws);
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'attach', cols: 80, rows: 24, ...msg })));
  return ws;
}

test('the cap is 16 per project', () => {
  assert.strictEqual(MAX_TERMINALS_PER_PROJECT, 16);
});

test('POST creates a registered terminal in the project directory, persisted before the answer', async () => {
  const h = await harness();
  try {
    const g = await h.api('POST', '/projects/general/terminals', {});
    assert.strictEqual(g.status, 201);
    assert.strictEqual(g.body.workspaceId, null);
    assert.strictEqual(g.body.cwd, h.root);
    assert.strictEqual(g.body.alive, true);
    assert.strictEqual(g.body.color, null);
    assert.match(g.body.name, /^T\d+$/);
    assert.strictEqual(typeof g.body.createdAt, 'number');
    assert.ok(['unknown', 'idle'].includes(g.body.activity.status));
    assert.ok(readRegistry(h.dir).terminals[g.body.id], 'on disk when the 201 arrives');

    const w = await h.api('POST', '/projects/ws-a/terminals', { name: 'server' });
    assert.strictEqual(w.status, 201);
    assert.strictEqual(w.body.workspaceId, 'ws-a');
    assert.strictEqual(w.body.cwd, h.wsDir);
    assert.strictEqual(w.body.name, 'server');
    assert.strictEqual(h.mgr.getSessionInfo(w.body.id).cols, 120, 'spawned 120x30');

    const p = await h.api('GET', '/projects/ws-a');
    assert.strictEqual(p.status, 200);
    assert.strictEqual(p.body.max, 16);
    assert.strictEqual(p.body.layout, null);
    assert.deepStrictEqual(p.body.terminals.map((t) => t.id), [w.body.id]);
  } finally {
    await h.close();
  }
});

test('POST to an unknown project is 404; to a project whose directory is gone is 400 and spawns nothing', async () => {
  const h = await harness();
  try {
    assert.strictEqual((await h.api('POST', '/projects/nope/terminals', {})).status, 404);
    assert.strictEqual((await h.api('GET', '/projects/nope')).status, 404);
    const gone = await h.api('POST', '/projects/ws-gone/terminals', {});
    assert.strictEqual(gone.status, 400);
    assert.strictEqual(h.mgr.sessions.size, 0);
    assert.strictEqual(h.mgr.list().length, 0);
  } finally {
    await h.close();
  }
});

test('the cap counts stopped terminals too: the 17th is a 409 and spawns nothing', async () => {
  const h = await harness({
    seed: (dir, { wsDir }) => {
      const terminals = {};
      for (let i = 0; i < 16; i++) terminals[`s${i}`] = entry(`s${i}`, 'ws-a', wsDir);
      seedRegistry(dir, terminals);
    },
  });
  try {
    const p = await h.api('GET', '/projects/ws-a');
    assert.strictEqual(p.body.terminals.length, 16);
    assert.ok(p.body.terminals.every((t) => t.alive === false && t.activity.status === 'stopped'));
    const r = await h.api('POST', '/projects/ws-a/terminals', {});
    assert.strictEqual(r.status, 409);
    assert.deepStrictEqual(r.body, { error: 'terminal_cap', max: 16 });
    assert.strictEqual(h.mgr.sessions.size, 0);

    // Another project is not affected.
    const g = await h.api('POST', '/projects/general/terminals', {});
    assert.strictEqual(g.status, 201);
  } finally {
    await h.close();
  }
});

test('PATCH renames and recolours, persisted to the registry IMMEDIATELY; bad input is refused', async () => {
  const h = await harness({ seed: (dir, { wsDir }) => seedRegistry(dir, { s1: entry('s1', 'ws-a', wsDir) }) });
  try {
    const c = await h.api('POST', '/projects/ws-a/terminals', {});
    const r = await h.api('PATCH', `/terminals/${c.body.id}`, { name: '  build  ', color: 'teal' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.name, 'build');
    assert.strictEqual(r.body.color, 'teal');
    assert.strictEqual(readRegistry(h.dir).terminals[c.body.id].name, 'build', 'on disk when the 200 arrives');
    assert.strictEqual(h.mgr.getSessionInfo(c.body.id).name, 'build', 'the live session reads the same name');

    // A STOPPED terminal can be renamed too.
    const s = await h.api('PATCH', '/terminals/s1', { name: 'x'.repeat(60), color: null });
    assert.strictEqual(s.status, 200);
    assert.strictEqual(s.body.name.length, 40);

    assert.strictEqual((await h.api('PATCH', `/terminals/${c.body.id}`, { color: 'magenta' })).status, 400);
    assert.strictEqual((await h.api('PATCH', `/terminals/${c.body.id}`, { name: '   ' })).status, 400);
    assert.strictEqual((await h.api('PATCH', `/terminals/${c.body.id}`, {})).status, 400);
    assert.strictEqual((await h.api('PATCH', '/terminals/nope', { name: 'a' })).status, 404);
  } finally {
    await h.close();
  }
});

test('PUT layout stores opaque JSON per project (204), 413 past 64 KB, 400 for a non-object', async () => {
  const h = await harness();
  try {
    const layout = { root: { kind: 'leaf', id: 'L1', tabIds: [], activeTabId: null }, focusedLeafId: 'L1', nextLeafId: 2 };
    const r = await h.api('PUT', '/projects/ws-a/layout', { layout });
    assert.strictEqual(r.status, 204);
    assert.deepStrictEqual((await h.api('GET', '/projects/ws-a')).body.layout, layout);
    assert.deepStrictEqual(readRegistry(h.dir).layouts['ws-a'], layout);
    assert.strictEqual((await h.api('GET', '/projects/general')).body.layout, null);

    const big = { blob: 'x'.repeat(70 * 1024) };
    assert.strictEqual((await h.api('PUT', '/projects/ws-a/layout', { layout: big })).status, 413);
    assert.strictEqual((await h.api('PUT', '/projects/ws-a/layout', { layout: 'nope' })).status, 400);
    assert.strictEqual((await h.api('PUT', '/projects/nope/layout', { layout })).status, 404);
  } finally {
    await h.close();
  }
});

test('DELETE removes the PTY, the registry entry, the checkpoint folder and the id from the layout', async () => {
  const h = await harness();
  try {
    const c = await h.api('POST', '/projects/ws-a/terminals', {});
    const id = c.body.id;
    await waitForPrompt(h.mgr, id);
    await h.mgr.flushAllCheckpoints();
    assert.ok(fs.existsSync(path.join(h.dir, id, 'checkpoint.json')));
    const layout = { root: { kind: 'leaf', id: 'L1', tabIds: [id], activeTabId: id }, focusedLeafId: 'L1', nextLeafId: 2 };
    await h.api('PUT', '/projects/ws-a/layout', { layout });

    const d = await h.api('DELETE', `/sessions/${id}`);
    assert.strictEqual(d.status, 200);
    assert.strictEqual(h.mgr.hasSession(id), false);
    assert.strictEqual(readRegistry(h.dir).terminals[id], undefined);
    assert.strictEqual(fs.existsSync(path.join(h.dir, id)), false);
    assert.deepStrictEqual(readRegistry(h.dir).layouts['ws-a'].root.tabIds, []);
    assert.strictEqual((await h.api('DELETE', `/sessions/${id}`)).status, 404);
  } finally {
    await h.close();
  }
});

test('restart: the terminal is listed STOPPED with its name, and start re-spawns it UNDER THE SAME ID', async () => {
  const root = tmp('restart');
  const dir = path.join(root, 'TERMINALS');
  const mgr1 = new TerminalSessionManager();
  await mgr1.configure({ terminalsDir: dir });
  let mgr2;
  try {
    const row = await mgr1.createTerminal({ workspaceId: null, cwd: root, name: 'server' });
    await waitForPrompt(mgr1, row.id);
    mgr1.writeToSession(row.id, 'echo before-restart\r');
    await waitFor(async () => (await text(mgr1, row.id)).includes('before-restart'));
    // A host restart ends the shells (a dashboard restart alone no longer
    // does: terminal-host.test.js); the terminal must come back stopped.
    await mgr1.shutdownHost();
    await mgr1.shutdownAll();

    mgr2 = new TerminalSessionManager();
    await mgr2.configure({ terminalsDir: dir });
    const stopped = mgr2.getTerminalRow(row.id);
    assert.strictEqual(stopped.alive, false);
    assert.strictEqual(stopped.name, 'server');
    assert.strictEqual(stopped.activity.status, 'stopped');
    assert.ok((await mgr2.getStoppedCheckpoint(row.id)).ansi.includes('before-restart'), 'scrollback survives');

    const started = await mgr2.startTerminal(row.id);
    assert.strictEqual(started.id, row.id);
    assert.strictEqual(started.alive, true);
    assert.strictEqual(started.name, 'server');
    assert.strictEqual(started.cwd, root);
    assert.ok(await waitForPrompt(mgr2, row.id), 'the new shell is really alive');
    await assert.rejects(mgr2.startTerminal(row.id), (err) => err.status === 409);
  } finally {
    await mgr1.shutdownHost();
    await mgr1.shutdownAll();
    if (mgr2) { await mgr2.shutdownHost(); await mgr2.shutdownAll(); }
    await fs.promises.rm(root, RM);
  }
});

test('POST /terminals/:id/restart: a fresh shell under the SAME id, name, colour and cwd; the layout is untouched', async () => {
  const h = await harness();
  try {
    const c = await h.api('POST', '/projects/ws-a/terminals', { name: 'srv' });
    const id = c.body.id;
    await h.api('PATCH', `/terminals/${id}`, { color: 'teal' });
    await waitForPrompt(h.mgr, id);
    h.mgr.writeToSession(id, 'echo before-restart\r');
    assert.ok(await waitFor(async () => (await text(h.mgr, id)).includes('before-restart')));
    const layout = { root: { kind: 'leaf', id: 'L1', tabIds: [id], activeTabId: id }, focusedLeafId: 'L1', nextLeafId: 2 };
    await h.api('PUT', '/projects/ws-a/layout', { layout });

    // A socket attached to the old shell keeps working on the new one: same id.
    const ws = attach(h.wss, { sessionId: id });
    assert.ok(await waitFor(() => ws.sent.some((m) => m.type === 'connected')), 'attached (the replay is async)');
    const oldPid = h.mgr.sessions.get(id).pid;

    const r = await h.api('POST', `/terminals/${id}/restart`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.id, id);
    assert.strictEqual(r.body.name, 'srv');
    assert.strictEqual(r.body.color, 'teal');
    assert.strictEqual(r.body.cwd, h.wsDir);
    assert.strictEqual(r.body.alive, true);
    assert.notStrictEqual(h.mgr.sessions.get(id).pid, oldPid, 'a NEW shell');
    assert.ok(await waitForPrompt(h.mgr, id), 'the new shell is alive');
    assert.ok(!(await text(h.mgr, id)).includes('before-restart'), 'fresh scrollback');
    assert.deepStrictEqual(readRegistry(h.dir).layouts['ws-a'], layout, 'layout untouched');
    assert.ok(readRegistry(h.dir).terminals[id], 'still registered');
    assert.strictEqual((await h.api('GET', '/projects/ws-a')).body.terminals.length, 1);

    // The attached socket was told (a fresh `connected`) and gets the new shell's output.
    const acks = ws.sent.filter((m) => m.type === 'connected');
    assert.strictEqual(acks.length, 2, 'attach ack, then the restart ack');
    assert.strictEqual(acks[1].restored, false);
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'input', data: 'echo after-restart\r' })));
    assert.ok(await waitFor(() => ws.sent.some((m) => m.type === 'output' && m.data.includes('after-restart'))));
    assert.ok(!ws.sent.some((m) => m.type === 'exit'), 'no exit notice: the terminal did not end');

    assert.strictEqual((await h.api('POST', '/terminals/nope/restart')).status, 404);
  } finally {
    await h.close();
  }
});

test('restart works AT the cap (it creates nothing) and starts a stopped terminal under its id', async () => {
  const h = await harness({
    seed: (dir, { wsDir }) => {
      const terminals = {};
      for (let i = 0; i < 16; i++) terminals[`s${i}`] = entry(`s${i}`, 'ws-a', wsDir);
      seedRegistry(dir, terminals);
    },
  });
  try {
    const r = await h.api('POST', '/terminals/s3/restart');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.id, 's3');
    assert.strictEqual(r.body.alive, true);
    assert.ok(await waitForPrompt(h.mgr, 's3'));
    const again = await h.api('POST', '/terminals/s3/restart');
    assert.strictEqual(again.status, 200, 'a live terminal at the cap restarts too');
    assert.strictEqual(again.body.id, 's3');
    assert.strictEqual((await h.api('GET', '/projects/ws-a')).body.terminals.length, 16);
  } finally {
    await h.close();
  }
});

test('rerun starts a stopped terminal under its id and types the saved command line', async () => {
  const h = await harness({
    seed: (dir, { root }) => {
      seedRegistry(dir, { r1: entry('r1', null, root) });
      writeCheckpoint(dir, 'r1', {
        name: 'r1', workspaceId: null, cwd: root, cols: 80, rows: 24,
        lastCommandLine: computedEcho('RE', 'RUN'), savedAt: Date.now(), scrollbackBase64: '',
      });
    },
  });
  try {
    const r = await h.api('POST', '/terminals/r1/rerun');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.id, 'r1');
    assert.ok(await waitFor(async () => (await text(h.mgr, 'r1')).includes('RERUN')), 'the command ran');
    assert.strictEqual((await h.api('POST', '/terminals/r1/start')).status, 409);
    assert.strictEqual((await h.api('POST', '/terminals/nope/start')).status, 404);
  } finally {
    await h.close();
  }
});

test('start of a stopped terminal whose directory is gone is a 400, not a crash', async () => {
  const h = await harness({ seed: (dir) => seedRegistry(dir, { g1: entry('g1', 'ws-gone', MISSING) }) });
  try {
    assert.strictEqual((await h.api('POST', '/terminals/g1/start')).status, 400);
    assert.strictEqual(h.mgr.hasSession('g1'), false);
  } finally {
    await h.close();
  }
});

test('boot: registered checkpoints are never pruned; an old unregistered one is; a fresh unregistered one is ADOPTED', async () => {
  const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
  const cp = (name, savedAt, cwd) => ({ name, workspaceId: 'ws-a', cwd, cols: 80, rows: 24, lastCommandLine: null, savedAt, scrollbackBase64: '' });
  const h = await harness({
    seed: (dir, { wsDir }) => {
      seedRegistry(dir, { kept: entry('kept', 'ws-a', wsDir) });
      writeCheckpoint(dir, 'kept', cp('kept', eightDaysAgo, wsDir));
      writeCheckpoint(dir, 'ancient', cp('ancient', eightDaysAgo, wsDir));
      writeCheckpoint(dir, 'orphan', cp('Old T4', Date.now(), wsDir));
    },
  });
  try {
    assert.ok(fs.existsSync(path.join(h.dir, 'kept', 'checkpoint.json')), 'registered: kept at 8 days');
    assert.strictEqual(fs.existsSync(path.join(h.dir, 'ancient')), false, 'unregistered and old: pruned');
    const adopted = readRegistry(h.dir).terminals.orphan;
    assert.ok(adopted, 'adopted into the registry on disk');
    assert.strictEqual(adopted.name, 'Old T4');
    assert.strictEqual(adopted.workspaceId, 'ws-a');
    assert.deepStrictEqual(h.mgr.list().map((t) => t.id).sort(), ['kept', 'orphan']);
  } finally {
    await h.close();
  }
});

test('no idle kill: a detached session is still alive a day later', async () => {
  const h = await harness();
  const c = await h.api('POST', '/projects/general/terminals', {});
  try {
    const ws = fakeSocket();
    h.mgr.attachClient(c.body.id, 80, 24);
    assert.strictEqual(await h.mgr.replayAndSubscribe(c.body.id, ws, () => {}), true);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      h.mgr.detachClient(c.body.id, ws);
      mock.timers.tick(25 * 60 * 60 * 1000);
    } finally {
      mock.timers.reset();
    }
    assert.strictEqual(h.mgr.hasSession(c.body.id), true);
  } finally {
    await h.close();
  }
});

test('a shell that exits leaves a STOPPED terminal with its checkpoint; only close removes it', async () => {
  const h = await harness();
  try {
    const c = await h.api('POST', '/projects/ws-a/terminals', { name: 'quitter' });
    await waitForPrompt(h.mgr, c.body.id);
    h.mgr.writeToSession(c.body.id, 'exit\r');
    assert.ok(await waitFor(() => !h.mgr.hasSession(c.body.id)), 'the PTY ended');
    const row = h.mgr.getTerminalRow(c.body.id);
    assert.strictEqual(row.alive, false);
    assert.strictEqual(row.activity.status, 'stopped');
    assert.ok(readRegistry(h.dir).terminals[c.body.id], 'still registered');
    // The final checkpoint is serialized from the screen asynchronously.
    assert.ok(await waitFor(() => fs.existsSync(path.join(h.dir, c.body.id, 'checkpoint.json'))), 'final checkpoint written');

    // WS attach to a stopped id is refused and spawns nothing.
    const ws = attach(h.wss, { sessionId: c.body.id });
    assert.deepStrictEqual(
      { type: ws.sent[0].type, code: ws.sent[0].code, sessionId: ws.sent[0].sessionId },
      { type: 'error', code: 'terminal_stopped', sessionId: c.body.id },
    );
    assert.ok(!ws.sent.some((m) => m.type === 'connected'));
    assert.strictEqual(h.mgr.sessions.size, 0);

    // Closing a stopped terminal removes it everywhere.
    assert.strictEqual((await h.api('DELETE', `/sessions/${c.body.id}`)).status, 200);
    assert.strictEqual(readRegistry(h.dir).terminals[c.body.id], undefined);
    assert.strictEqual(fs.existsSync(path.join(h.dir, c.body.id)), false);
  } finally {
    await h.close();
  }
});

test('live status from shell markers: a failing command is failed with its exit code', async () => {
  const h = await harness();
  try {
    let changes = 0;
    h.mgr.activityEvents.on('change', () => { changes++; });
    const c = await h.api('POST', '/projects/general/terminals', {});
    const id = c.body.id;
    assert.ok(await waitFor(() => h.mgr.getTerminalRow(id).activity.status === 'idle'), 'idle at the first prompt');
    h.mgr.writeToSession(id, `${failWith(7)}\r`);
    assert.ok(await waitFor(() => h.mgr.getTerminalRow(id).activity.status === 'failed'));
    const a = h.mgr.getTerminalRow(id).activity;
    assert.strictEqual(a.exitCode, 7);
    assert.strictEqual(a.lastFinish.exitCode, 7);
    assert.ok(changes >= 3, `activity change events fired (${changes})`);
    const snap = h.mgr.activityEntries().find((e) => e.id === id);
    assert.strictEqual(snap.activity.status, 'failed');
  } finally {
    await h.close();
  }
});

test('a socket ATTACHES to an existing terminal and never creates one; rows are exactly the contract TerminalRow', async () => {
  const h = await harness();
  try {
    // No id, or an id nobody knows: refused, nothing spawned, nothing registered.
    for (const msg of [{ workspaceId: 'ws-a', name: 'x', clientId: 'c', tabHint: 'h' }, { sessionId: 'nope' }]) {
      const ws = attach(h.wss, msg);
      assert.strictEqual(ws.sent.length, 1);
      assert.strictEqual(ws.sent[0].type, 'error');
      assert.strictEqual(ws.sent[0].code, 'not_found');
    }
    assert.strictEqual(h.mgr.sessions.size, 0);
    assert.deepStrictEqual(h.mgr.list(), []);

    const c = await h.api('POST', '/projects/ws-a/terminals', {});
    const ws = attach(h.wss, { sessionId: c.body.id });
    assert.ok(await waitFor(() => ws.sent.some((m) => m.type === 'connected')), 'attached (the replay is async)');
    const connected = ws.sent.find((m) => m.type === 'connected');
    assert.deepStrictEqual(Object.keys(connected).sort(), ['name', 'restored', 'scrollbackBytes', 'sessionId', 'type']);

    // A socket cannot end a terminal: `destroy` is not a message any more.
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'destroy' })));
    assert.strictEqual(h.mgr.hasSession(c.body.id), true);

    const sub = fakeSocket();
    h.wss.emit('connection', sub);
    sub.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe-sessions' })));
    const upd = sub.sent.find((m) => m.type === 'sessions-updated');
    const r = upd.sessions.find((s) => s.id === c.body.id);
    assert.deepStrictEqual(Object.keys(r).sort(), ['activity', 'alive', 'color', 'createdAt', 'createdBy', 'cwd', 'id', 'name', 'workspaceId']);
    assert.deepStrictEqual(Object.keys(c.body).sort(), Object.keys(r).sort(), 'REST and socket rows are one shape');
  } finally {
    await h.close();
  }
});

test('GET /terminals/:id/checkpoint renders a stopped terminal saved output; the pre-registry routes are gone', async () => {
  const h = await harness({
    seed: (dir, { root }) => {
      seedRegistry(dir, { k1: entry('k1', null, root) });
      writeCheckpoint(dir, 'k1', {
        name: 'k1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: 'npm test', savedAt: Date.now(),
        scrollbackBase64: Buffer.from('\x1b[32mgreen-line\x1b[0m\r\n', 'utf8').toString('base64'),
      });
    },
  });
  try {
    const r = await h.api('GET', '/terminals/k1/checkpoint');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.lastCommandLine, 'npm test');
    assert.match(r.body.scrollback, /^green-line/);
    assert.ok(!r.body.scrollback.includes('\x1b'), 'rendered, no escape bytes');
    assert.strictEqual((await h.api('GET', '/terminals/nope/checkpoint')).status, 404);

    for (const [method, p] of [['GET', '/restored/k1'], ['POST', '/restored/k1/start'], ['POST', '/restored/k1/rerun'], ['DELETE', '/restored/k1'], ['PATCH', '/sessions/k1']]) {
      const res = await fetch(`${h.base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{"name":"x"}' });
      assert.strictEqual(res.status, 404, `${method} ${p} is gone`);
    }
    assert.strictEqual(h.mgr.isStopped('k1'), true, 'none of them did anything');

    const s = await h.api('POST', '/terminals/k1/start');
    assert.strictEqual(s.status, 200);
    assert.strictEqual((await h.api('GET', '/terminals/k1/checkpoint')).status, 404, 'a running terminal has no checkpoint to show');
  } finally {
    await h.close();
  }
});
