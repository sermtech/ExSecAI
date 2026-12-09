import { test, after } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import express from 'express';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { REGISTRY_FILE } from '../scripts/dashboard/server/lib/terminal-registry.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import { hostPaths, encode, createLineDecoder, PROTOCOL_VERSION, newNonce, proof } from '../scripts/dashboard/terminal-host/protocol.js';
import { computedEcho, tickLoop } from './fixtures/shell-commands.js';

/**
 * Terminal survival, Phase A (docs/plans/2026-10-16-terminal-survival-plan.md):
 * shells live in a detached terminal HOST process, so a dashboard restart
 * does not end them. REAL host processes and REAL PTYs over temp data roots.
 *
 * Every host a test reaches is recorded and killed in after() even when the
 * test failed, and every test has its own timeout: a hung PTY test must fail,
 * never wedge the run. Run with --test-concurrency=1.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const T = { timeout: 120_000 };

const temps = [];
/** @type {Set<number>} every host pid any test reached */
const hostPids = new Set();

function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `terminal-host-${prefix}-`));
  temps.push(d);
  return d;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

after(async () => {
  for (const pid of hostPids) {
    if (alive(pid)) { try { process.kill(pid); } catch { /* gone */ } }
  }
  await sleep(500);
  for (const d of temps) await fs.promises.rm(d, RM);
});

async function waitFor(pred, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await pred();
    if (v) return v;
    await sleep(150);
  }
  return pred();
}

async function newManager(dir) {
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  await mgr.configure({ terminalsDir: dir });
  const info = await mgr.getHostInfo();
  hostPids.add(info.pid);
  return mgr;
}

/** End the host (and its shells) and disconnect: test teardown, never the dashboard's shutdown. */
async function stop(mgr) {
  if (!mgr) return;
  await mgr.shutdownHost();
  await mgr.shutdownAll();
}

const screen = async (mgr, id) => ((await mgr.getRenderedLines(id)) ?? []).join('\n');
const idle = (mgr, id) => waitFor(() => ['idle', 'failed'].includes(mgr.getTerminalRow(id).activity.status));
const ticks = (text) => [...text.matchAll(/tick-(\d+)/g)].map((m) => Number(m[1]));

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.sent = [];
  ws.send = (data) => ws.sent.push(JSON.parse(data));
  return ws;
}

const COUNTER = `${tickLoop(250)}\r`;

test('a dashboard restart keeps the shell: same host, same shell pid, the screen replays and live output continues with no gap', T, async () => {
  const root = tmp('survive');
  const dir = path.join(root, 'TERMINALS');
  let a = null;
  let b = null;
  try {
    a = await newManager(dir);
    const hostA = (await a.getHostInfo()).pid;
    const row = await a.createTerminal({ workspaceId: null, cwd: root, name: 'counter' });
    await idle(a, row.id);
    a.writeToSession(row.id, COUNTER);
    assert.ok(await waitFor(async () => ticks(await screen(a, row.id)).some((n) => n >= 3)), 'the counter runs');
    const shellPid = a.sessions.get(row.id).pid;
    assert.ok(Number.isInteger(shellPid) && alive(shellPid));

    // The dashboard's own shutdown path: disconnect, end nothing.
    await a.shutdownAll();
    a = null;
    await sleep(1000);
    assert.ok(alive(shellPid), 'the shell outlived the server');

    b = await newManager(dir);
    const info = await b.getHostInfo();
    assert.strictEqual(info.pid, hostA, 'the same host');
    assert.strictEqual(info.stale, false);
    assert.deepStrictEqual(info.sessions, [{ id: row.id, pid: shellPid }]);
    assert.strictEqual(b.hasSession(row.id), true, 'live again');
    assert.strictEqual(b.getTerminalRow(row.id).alive, true);
    assert.strictEqual(b.getTerminalRow(row.id).name, 'counter');
    assert.strictEqual(b.getTerminalRow(row.id).activity.status, 'running', 'activity comes from the host');

    // Seq continuity straight off the pipe.
    const seqs = [];
    b._host.on('event', (m) => { if (m.event === 'output' && m.id === row.id) seqs.push(m.seq); });

    const ws = fakeSocket();
    let replay = null;
    assert.strictEqual(await b.replayAndSubscribe(row.id, ws, (snap) => { replay = snap; }), true);
    const replayed = ticks(replay.ansi);
    assert.ok(replayed.length > 0, 'the replay shows the counter');
    const last = Math.max(...replayed);
    const live = await waitFor(() => {
      const t = ticks(ws.sent.filter((m) => m.type === 'output').map((m) => m.data).join(''));
      return t.length >= 3 ? t : null;
    });
    assert.ok(live, 'new output arrives after the replay');
    assert.strictEqual(live[0], last + 1, `live output continues right after the replay (replay ended at ${last}, live began at ${live[0]})`);
    for (let i = 1; i < live.length; i++) assert.strictEqual(live[i], live[i - 1] + 1, 'no gap and no duplicate');
    assert.ok(seqs.length >= 2);
    for (let i = 1; i < seqs.length; i++) assert.strictEqual(seqs[i], seqs[i - 1] + 1, 'seq increases by one');
  } finally {
    await stop(b);
    await stop(a);
  }
});

test('host killed: terminals go stopped with their last checkpoint as cold restore, and a fresh host is started', T, async () => {
  const root = tmp('killed');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const oldHost = (await mgr.getHostInfo()).pid;
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'victim' });
    await idle(mgr, row.id);
    mgr.writeToSession(row.id, computedEcho('BEFORE', 'KILL') + '\r');
    assert.ok(await waitFor(async () => (await screen(mgr, row.id)).includes('BEFOREKILL')));
    await mgr.flushAllCheckpoints();
    const shellPid = mgr.sessions.get(row.id).pid;

    process.kill(oldHost);
    assert.ok(await waitFor(() => mgr.isStopped(row.id)), 'stopped once the host is gone');
    assert.strictEqual(mgr.getTerminalRow(row.id).activity.status, 'stopped');
    const saved = await mgr.getStoppedCheckpoint(row.id);
    assert.ok(saved.ansi.includes('BEFOREKILL'), 'cold restore has the history');
    assert.ok(await waitFor(() => !alive(shellPid), 10000), 'the shell died with its host');

    const fresh = await waitFor(async () => {
      const i = await mgr.getHostInfo();
      return i.running && i.pid !== oldHost ? i : null;
    });
    assert.ok(fresh, 'a new host was started');
    hostPids.add(fresh.pid);
    await mgr.startTerminal(row.id);
    assert.ok(await waitFor(async () => (await screen(mgr, row.id)).includes('BEFOREKILL')), 'start restores the history on the new host');
  } finally {
    await stop(mgr);
  }
});

test('a host shell whose terminal was removed from the registry while the server was down is killed, not resurrected', T, async () => {
  const root = tmp('closed');
  const dir = path.join(root, 'TERMINALS');
  let a = null;
  let b = null;
  try {
    a = await newManager(dir);
    const keep = await a.createTerminal({ workspaceId: null, cwd: root, name: 'keep' });
    const gone = await a.createTerminal({ workspaceId: null, cwd: root, name: 'gone' });
    await idle(a, keep.id);
    await idle(a, gone.id);
    await a.flushAllCheckpoints();
    const gonePid = a.sessions.get(gone.id).pid;
    await a.shutdownAll();
    a = null;

    const file = path.join(dir, REGISTRY_FILE);
    const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete reg.terminals[gone.id];
    fs.writeFileSync(file, JSON.stringify(reg));

    b = await newManager(dir);
    assert.strictEqual(b.hasSession(keep.id), true, 'the registered one is adopted');
    assert.strictEqual(b.getTerminalRow(gone.id), null, 'the removed one is not listed');
    assert.strictEqual(b.hasSession(gone.id), false);
    assert.ok(await waitFor(() => !alive(gonePid), 10000), 'its shell was killed');
    assert.strictEqual(fs.existsSync(path.join(dir, gone.id)), false, 'its checkpoint folder is gone, so it cannot be adopted later');
    assert.deepStrictEqual((await b.getHostInfo()).sessions.map((s) => s.id), [keep.id]);
  } finally {
    await stop(b);
    await stop(a);
  }
});

test('replay: held output the snapshot already covers (seq <= its seq) is dropped, the rest follows it in order', async () => {
  // A scripted host, because a live PTY almost never lands output in the
  // narrow window between the socket joining and the host reading the request.
  const mgr = new TerminalSessionManager();
  mgr._registry.set({ id: 't', workspaceId: null, name: 't', color: null, cwd: '.', createdAt: 1 });
  mgr.sessions.set('t', mgr._mirror(1, '.', 80, 24));
  mgr._host = {
    connected: true,
    async request(op, params) {
      assert.deepStrictEqual([op, params], ['snapshot', { id: 't' }]);
      // On the pipe before the reply: two the snapshot covers, two it does not.
      for (const [seq, data] of [[5, 'five'], [6, 'six'], [7, 'seven'], [8, 'eight']]) mgr._onHostEvent({ event: 'output', id: 't', seq, data });
      return { ansi: 'SNAP', cols: 80, rows: 24, seq: 6 };
    },
  };
  const ws = fakeSocket();
  const ok = await mgr.replayAndSubscribe('t', ws, (snap) => ws.sent.push({ type: 'scrollback', data: snap.ansi }));
  assert.strictEqual(ok, true);
  mgr._onHostEvent({ event: 'output', id: 't', seq: 9, data: 'nine' });
  assert.deepStrictEqual(ws.sent.map((m) => m.data), ['SNAP', 'seven', 'eight', 'nine']);
});

/**
 * One raw v2 handshake against a host: send `hello`, answer a challenge with
 * `proofFor(hostNonce)` (null = do not answer). Resolves with every message
 * and whether the host closed the connection itself.
 */
function rawHello(pipe, hello, proofFor = null) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe);
    const msgs = [];
    sock.on('error', reject);
    sock.on('data', createLineDecoder((m) => {
      msgs.push(m);
      if (m.type === 'challenge' && proofFor) sock.write(encode({ type: 'auth', proof: proofFor(m.nonce) }));
      if (m.type === 'hello_ok') sock.destroy(); // accepted: the host keeps it open, so close it ourselves
    }, reject));
    sock.on('close', () => resolve({ msgs, last: msgs.at(-1) }));
    sock.on('connect', () => sock.write(encode(hello)));
    setTimeout(() => { sock.destroy(); resolve({ msgs, last: msgs.at(-1), timedOut: true }); }, 8000).unref();
  });
}

test('the host refuses a malformed hello, a wrong version and a wrong token proof, and closes the connection', T, async () => {
  const root = tmp('token');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const { pipe, token } = hostPaths(dir);
    const realToken = fs.readFileSync(token, 'utf8').trim();
    const nonce = newNonce();
    const noNonce = await rawHello(pipe, { type: 'hello', version: PROTOCOL_VERSION });
    assert.strictEqual(noNonce.timedOut, undefined, 'the host closed the connection');
    assert.strictEqual(noNonce.last?.code, 'bad_hello');
    const ver = await rawHello(pipe, { type: 'hello', version: PROTOCOL_VERSION + 1, nonce });
    assert.strictEqual(ver.last?.code, 'bad_version');
    const bad = await rawHello(pipe, { type: 'hello', version: PROTOCOL_VERSION, nonce }, (n) => proof('f'.repeat(64), 'client', n));
    assert.strictEqual(bad.timedOut, undefined, 'the host closed the connection');
    assert.strictEqual(bad.last?.code, 'bad_token');
    const reflected = await rawHello(pipe, { type: 'hello', version: PROTOCOL_VERSION, nonce }, (n) => proof(realToken, 'host', n));
    assert.strictEqual(reflected.last?.code, 'bad_token', 'a host-role proof never passes as a client one');
    const ok = await rawHello(pipe, { type: 'hello', version: PROTOCOL_VERSION, nonce }, (n) => proof(realToken, 'client', n));
    assert.strictEqual(ok.last?.type, 'hello_ok', 'the right proof is accepted (the instrument can pass)');
  } finally {
    await stop(mgr);
  }
});

test('POST /api/terminal/host/restart ends the shells (stopped, with checkpoints) and starts a fresh host; GET /host reports it', T, async () => {
  const root = tmp('restart');
  const dir = path.join(root, 'TERMINALS');
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  const { router, ready } = setupTerminal(root, { terminalsDir: dir, manager: mgr });
  let server = null;
  try {
    await ready;
    const app = express();
    app.use(express.json());
    app.use('/api/terminal', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.on('listening', r));
    const base = `http://127.0.0.1:${server.address().port}/api/terminal`;
    const api = async (method, p, body) => {
      const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };

    const before = await api('GET', '/host');
    assert.strictEqual(before.status, 200);
    hostPids.add(before.body.pid);
    assert.strictEqual(before.body.running, true);
    assert.strictEqual(before.body.version, PROTOCOL_VERSION);
    assert.strictEqual(before.body.stale, false);
    assert.match(before.body.codeHash, /^[0-9a-f]{64}$/);

    const c = await api('POST', '/projects/general/terminals', { name: 'r' });
    assert.strictEqual(c.status, 201);
    await idle(mgr, c.body.id);
    mgr.writeToSession(c.body.id, computedEcho('RE', 'STARTED') + '\r');
    assert.ok(await waitFor(async () => (await screen(mgr, c.body.id)).includes('RESTARTED')));
    const shellPid = mgr.sessions.get(c.body.id).pid;
    assert.deepStrictEqual((await api('GET', '/host')).body.sessions, [{ id: c.body.id, pid: shellPid }]);

    const r = await api('POST', '/host/restart');
    assert.strictEqual(r.status, 200);
    hostPids.add(r.body.pid);
    assert.notStrictEqual(r.body.pid, before.body.pid, 'a fresh host');
    assert.deepStrictEqual(r.body.sessions, []);
    assert.ok(await waitFor(() => !alive(before.body.pid), 10000), 'the old host exited');
    assert.ok(await waitFor(() => !alive(shellPid), 10000), 'its shell ended');
    assert.strictEqual(mgr.isStopped(c.body.id), true);
    const cp = await api('GET', `/terminals/${c.body.id}/checkpoint`);
    assert.strictEqual(cp.status, 200);
    assert.match(cp.body.scrollback, /RESTARTED/, 'the final checkpoint holds the history');
    const s = await api('POST', `/terminals/${c.body.id}/start`);
    assert.strictEqual(s.status, 200);
    assert.strictEqual(s.body.alive, true, 'the terminal starts on the new host');
  } finally {
    server?.close();
    await stop(mgr);
  }
});
