import { test, after } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { TerminalEmulator } from '../scripts/dashboard/server/lib/terminal-emulator.js';
import { HostClient, HostRequestError } from '../scripts/dashboard/terminal-host/client.js';
import { PtySessionTable } from '../scripts/dashboard/terminal-host/pty-sessions.js';
import * as protocol from '../scripts/dashboard/terminal-host/protocol.js';
import { tickLoop, sleepSeconds, numberedLines } from './fixtures/shell-commands.js';

const { hostPaths, encode, createLineDecoder, MAX_LINE_BYTES } = protocol;

/**
 * The terminal host's failure modes found by the 2026-10-16 verify pass:
 * a dropped pipe is not a dead host (H1), a close racing a shell's exit (H2),
 * a snapshot newer than its seq (H3), the token and the pipe (H4), and the
 * code hash (H5); a close that blocked the host forever (H6, 2026-11-28). REAL host processes and PTYs over temp roots; every host a
 * test reaches is killed in after(). Run with --test-concurrency=1.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const T = { timeout: 180_000 };

const temps = [];
/** @type {Set<number>} */
const hostPids = new Set();

function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `terminal-hard-${prefix}-`));
  temps.push(d);
  return d;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

after(async () => {
  for (const pid of hostPids) {
    if (pid && alive(pid)) { try { process.kill(pid); } catch { /* gone */ } }
  }
  await sleep(500);
  for (const d of temps) await fs.promises.rm(d, RM);
});

async function waitFor(pred, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await pred();
    if (v) return v;
    await sleep(100);
  }
  return pred();
}

async function newManager(dir) {
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  await mgr.configure({ terminalsDir: dir });
  hostPids.add((await mgr.getHostInfo()).pid);
  return mgr;
}

async function stop(mgr) {
  if (!mgr) return;
  try { await mgr.shutdownHost(); } finally { await mgr.shutdownAll(); }
}

const screen = async (mgr, id) => ((await mgr.getRenderedLines(id)) ?? []).join('\n');
const idle = (mgr, id) => waitFor(() => ['idle', 'failed'].includes(mgr.getTerminalRow(id).activity.status));
const ticks = (text) => [...text.matchAll(/tick-(\d+)/g)].map((m) => Number(m[1]));
const COUNTER = `${tickLoop(200)}\r`;

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.sent = [];
  ws.send = (data) => ws.sent.push(JSON.parse(data));
  return ws;
}

// ---------------------------------------------------------------------------
// H1 -- a closed pipe is not a dead host; nothing sent over it may exceed the line limit
// ---------------------------------------------------------------------------

test('H1 the NDJSON decoder measures the WHOLE line, not just the leftover of the last chunk', () => {
  const errors = [];
  const msgs = [];
  const decode = createLineDecoder((m) => msgs.push(m), (e) => errors.push(e));
  const half = Math.floor(MAX_LINE_BYTES * 0.6);
  // A line of 1.2x the limit arriving as two chunks, each under it.
  decode(Buffer.from('{"a":"' + 'x'.repeat(half)));
  decode(Buffer.from('x'.repeat(half) + '"}\n'));
  assert.strictEqual(msgs.length, 0, 'an over-limit line is never delivered');
  assert.strictEqual(errors.length, 1);
  assert.match(errors[0].message, /larger than/);
});

test('H1 HostClient.request refuses a request whose line would exceed the limit, and sends nothing', async () => {
  const client = new HostClient({ terminalsDir: tmp('req') });
  const written = [];
  client._sock = { write: (line) => written.push(line.length) };
  // Control bytes JSON-escape to six characters each: 6 MB of them is a 36 MB line.
  const err = await client.request('write', { id: 't', data: '\x01'.repeat(6 * 1024 * 1024) }, { timeoutMs: 500 }).catch((e) => e);
  assert.ok(err instanceof HostRequestError, String(err));
  assert.strictEqual(err.code, 'request_too_large');
  assert.deepStrictEqual(written, [], 'nothing reached the pipe');
});

test('H1 writeToSession splits a huge paste into bounded write requests, in order, never splitting a surrogate pair', () => {
  const mgr = new TerminalSessionManager();
  mgr._registry.set({ id: 't', workspaceId: null, name: 't', color: null, cwd: '.', createdAt: 1 });
  mgr.sessions.set('t', mgr._mirror(1, '.', 80, 24));
  const sent = [];
  mgr._host = { connected: true, request: (op, params) => { sent.push({ op, params }); return Promise.resolve({}); } };
  const unit = '\x01\u{1F600}"\\'; // a control byte, an astral char (two UTF-16 units), escapes
  const data = unit.repeat(3 * 1024 * 1024);
  mgr.writeToSession('t', data);
  assert.ok(sent.length > 1, 'split into several requests');
  for (const s of sent) {
    assert.strictEqual(s.op, 'write');
    assert.ok(Buffer.byteLength(encode({ ...s.params, type: 'request', rid: 1, op: 'write' })) < MAX_LINE_BYTES / 2, 'each line is well inside the limit');
    const last = s.params.data.charCodeAt(s.params.data.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'no chunk ends on a high surrogate');
  }
  assert.strictEqual(sent.map((s) => s.params.data).join(''), data, 'the chunks reassemble to the input, in order');
});

test('H1 a snapshot past the byte budget drops OLDEST history rows to fit; the screen itself is exact', async () => {
  const emu = new TerminalEmulator({ cols: 120, rows: 10 });
  try {
    let text = '';
    for (let i = 0; i < 600; i++) text += `\x1b[38;2;${i % 256};10;20mrow-${i} ${'#'.repeat(100)}\x1b[0m\r\n`;
    emu.write(text + 'PS> ');
    const full = await emu.snapshot();
    const fullBytes = Buffer.byteLength(JSON.stringify(full.ansi));
    const maxBytes = Math.floor(fullBytes / 4);
    const capped = await emu.snapshot({ maxBytes });
    assert.ok(Buffer.byteLength(JSON.stringify(capped.ansi)) <= maxBytes, 'fits the budget');
    assert.ok(capped.ansi.includes('row-599') && capped.ansi.includes('PS> '), 'the newest rows and the prompt are kept');
    assert.ok(!capped.ansi.includes('row-0 '), 'the oldest history went');
    const hist = await emu.historySnapshot({ maxBytes });
    assert.ok(Buffer.byteLength(JSON.stringify(hist.ansi)) <= maxBytes, 'the checkpoint history fits too');
  } finally { emu.dispose(); }
});

test('H1 an unexpected pipe close with the host alive: re-adopted, never stopped, views resync, and five in a row do not trip the brake', T, async () => {
  const root = tmp('drop');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const hostPid = (await mgr.getHostInfo()).pid;
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'drop' });
    await idle(mgr, row.id);
    mgr.writeToSession(row.id, COUNTER);
    assert.ok(await waitFor(async () => ticks(await screen(mgr, row.id)).some((n) => n >= 2)));
    const shellPid = mgr.sessions.get(row.id).pid;
    let sawStopped = false;
    mgr.onChange(() => { if (mgr.isStopped(row.id)) sawStopped = true; });
    const ws = fakeSocket();
    assert.strictEqual(await mgr.replayAndSubscribe(row.id, ws, (snap) => ws.sent.push({ type: 'scrollback', data: snap.ansi })), true);

    for (let n = 1; n <= 5; n++) {
      const old = mgr._host;
      old._sock.destroy(); // what an oversized line or the host's backlog cutoff does
      assert.ok(await waitFor(() => mgr._host && mgr._host !== old && mgr._host.connected), `reconnected (drop ${n})`);
      assert.strictEqual(sawStopped, false, `never marked stopped (drop ${n})`);
      assert.ok(!ws.sent.some((m) => m.type === 'exit'), `the view never got exit (drop ${n})`);
      assert.ok(await waitFor(() => ws.sent.filter((m) => m.type === 'scrollback').length === n + 1), `the view got a fresh replay (drop ${n})`);
    }
    const info = await mgr.getHostInfo();
    assert.strictEqual(info.running, true, 'the brake did not trip');
    assert.strictEqual(info.pid, hostPid, 'the same host');
    assert.deepStrictEqual(info.sessions, [{ id: row.id, pid: shellPid }], 'the same shell');

    // After the last resync the stream continues with no gap and no duplicate.
    const lastReplay = ws.sent.map((m, i) => [m, i]).filter(([m]) => m.type === 'scrollback').pop();
    const replayedTo = Math.max(...ticks(lastReplay[0].data));
    const live = await waitFor(() => {
      const t = ticks(ws.sent.slice(lastReplay[1] + 1).filter((m) => m.type === 'output').map((m) => m.data).join(''));
      return t.length >= 3 ? t : null;
    });
    assert.ok(live, 'output continues after the resync');
    assert.strictEqual(live[0], replayedTo + 1, `continues right after the replay (replay ended at ${replayedTo})`);
    for (let i = 1; i < live.length; i++) assert.strictEqual(live[i], live[i - 1] + 1);
  } finally {
    await stop(mgr);
  }
});

test('H1 a 40 MB paste neither drops the pipe nor stops the terminal', T, async () => {
  const root = tmp('paste');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'paste' });
    await idle(mgr, row.id);
    mgr.writeToSession(row.id, `${sleepSeconds(600)}\r`);
    assert.ok(await waitFor(() => mgr.getTerminalRow(row.id).activity.status === 'running'));
    const client = mgr._host;
    const shellPid = mgr.sessions.get(row.id).pid;
    const ws = fakeSocket();
    await mgr.replayAndSubscribe(row.id, ws, () => {});
    mgr.writeToSession(row.id, 'x'.repeat(40 * 1024 * 1024));
    await sleep(3000);
    assert.strictEqual(mgr._host, client, 'the pipe never dropped');
    assert.strictEqual(mgr.hasSession(row.id), true);
    assert.strictEqual(mgr.isStopped(row.id), false);
    assert.ok(!ws.sent.some((m) => m.type === 'exit'));
    assert.ok(alive(shellPid));
    assert.ok(Array.isArray(await mgr.getRenderedLines(row.id)), 'the host still answers');
    // Ending a shell with the paste still queued broke its console; it must not outlive its host.
    await stop(mgr);
    mgr = null;
    assert.ok(await waitFor(() => !alive(shellPid), 10000), `the shell (pid ${shellPid}) did not outlive its host`);
  } finally {
    await stop(mgr);
  }
});

test('H1 POST /host/restart with the manager disconnected from a LIVE host really restarts it (new pid, old one gone)', T, async () => {
  const root = tmp('restart-live');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const oldPid = (await mgr.getHostInfo()).pid;
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'r' });
    await idle(mgr, row.id);
    // The state the brake leaves: a live host the manager is not talking to.
    const c = mgr._host;
    c.expectClose();
    c.close();
    assert.ok(await waitFor(() => mgr._host === null));
    const info = await mgr.restartHost();
    hostPids.add(info.pid);
    assert.notStrictEqual(info.pid, oldPid, 'a different host');
    assert.ok(await waitFor(() => !alive(oldPid), 10000), 'the old host is gone');
    assert.strictEqual(mgr.isStopped(row.id), true, 'its shell ended (cold restore)');
  } finally {
    await stop(mgr);
  }
});

// ---------------------------------------------------------------------------
// H2 -- a close racing a shell's exit
// ---------------------------------------------------------------------------

test('H2 a close (kill) during an in-flight end waits for its checkpoint write, so the folder deleted after stays deleted', T, async () => {
  const root = tmp('race');
  const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir: tmp('claude'), onEvent: () => {} });
  try {
    table.spawn({ id: 'r1', cwd: root, cols: 80, rows: 24 });
    let release;
    const gate = new Promise((r) => { release = r; });
    const real = table._checkpointData.bind(table);
    table._checkpointData = async (...a) => { await gate; return real(...a); };
    const ending = table.kill({ id: 'r1', keep: true, reason: 'pty-exit' }); // the shell exiting by itself
    await sleep(50);
    // The server's close: kill, then delete the folder once the kill answered.
    const closing = table.kill({ id: 'r1', reason: 'client-destroy' }).then(() => fs.rmSync(path.join(root, 'r1'), RM));
    await sleep(50);
    release();
    await ending;
    await closing;
    assert.strictEqual(fs.existsSync(path.join(root, 'r1')), false, 'the closed terminal has no checkpoint to be resurrected from');
  } finally {
    await table.shutdown();
  }
});

test('H2 boot cleanup tolerates an unregistered host session that ended before its kill arrived', T, async () => {
  const dir = path.join(tmp('boot-race'), 'TERMINALS');
  const proto = HostClient.prototype;
  const saved = { connect: proto.connect, request: proto.request, startEvents: proto.startEvents };
  const hello = { hostPid: 999999, version: protocol.PROTOCOL_VERSION, codeHash: 'x'.repeat(64), sessions: [{ id: 'orphan', pid: 1, cwd: '.', cols: 80, rows: 24, activity: null, seq: 0 }] };
  proto.connect = async function connect() { this._sock = {}; this.hello = hello; return hello; };
  proto.request = async function request(op) {
    if (op === 'kill') throw new HostRequestError('not_found', 'No live terminal orphan');
    return {};
  };
  try {
    const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
    await mgr.configure({ terminalsDir: dir }); // rejected the dashboard boot before
    assert.strictEqual(mgr.hasSession('orphan'), false);
    mgr._host = null;
  } finally {
    Object.assign(proto, saved);
  }
});

// ---------------------------------------------------------------------------
// H3 -- a snapshot covers exactly the output up to its seq
// ---------------------------------------------------------------------------

test('H3 an emulator snapshot holds exactly the bytes written before it was asked, never ones written after', async () => {
  const emu = new TerminalEmulator({ cols: 40, rows: 10 });
  try {
    for (let i = 0; i < 50; i++) emu.write(`n-${i}\r\n`);
    const p = emu.snapshot();
    // Written in the same tick, AFTER the ask: xterm parses them in the same batch.
    for (let i = 50; i < 400; i++) emu.write(`n-${i}\r\n`);
    const snap = await p;
    const nums = [...snap.ansi.matchAll(/n-(\d+)/g)].map((m) => Number(m[1]));
    assert.strictEqual(Math.max(...nums), 49, 'the snapshot stops at the last byte written before it');
  } finally { emu.dispose(); }
});

test('H3 host snapshots under heavy output: each covers exactly the output events up to its seq', T, async () => {
  const root = tmp('seq');
  const events = [];
  const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir: tmp('claude'), onEvent: (e) => { if (e.event === 'output') events.push(e); } });
  try {
    table.spawn({ id: 's', cwd: root, cols: 120, rows: 30 });
    await waitFor(() => table.sessions.get('s').activity.status === 'idle');
    table.write({ id: 's', data: `${numberedLines('n-', 40000)}\r` });
    await waitFor(() => events.some((e) => /n-\d{3}/.test(e.data)));
    const maxN = (s) => Math.max(-1, ...[...s.matchAll(/n-(\d+)/g)].map((m) => Number(m[1])));
    let checked = 0;
    for (let k = 0; k < 40; k++) {
      const snap = await table.snapshot({ id: 's' });
      const upTo = events.filter((e) => e.seq <= snap.seq).map((e) => e.data).join('');
      // Rows that scrolled past the emulator's history are gone from the snapshot; compare the newest.
      assert.strictEqual(maxN(snap.ansi), maxN(upTo), `snapshot ${k} at seq ${snap.seq} holds exactly the output up to it`);
      checked++;
      await sleep(5);
    }
    assert.strictEqual(checked, 40);
  } finally {
    await table.shutdown();
  }
});

// ---------------------------------------------------------------------------
// H4 -- neither side reveals the token; the token file is the user's alone
// ---------------------------------------------------------------------------

test('H4 a process squatting the pipe never receives the token, and the manager refuses it', T, async () => {
  const dir = path.join(tmp('squat'), 'TERMINALS');
  fs.mkdirSync(dir, { recursive: true });
  const { pipe, token } = hostPaths(dir);
  const SECRET = 'ab'.repeat(32);
  fs.writeFileSync(token, SECRET);
  const received = [];
  const squatter = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (d) => {
      received.push(d.toString('utf8'));
      // Pretends to be a host, with a proof it cannot actually compute.
      sock.write(encode({ type: 'challenge', nonce: 'cd'.repeat(32), proof: '00'.repeat(32) }));
    });
  });
  await new Promise((r) => squatter.listen(pipe, r));
  try {
    const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
    await assert.rejects(mgr.configure({ terminalsDir: dir }), /proof/i);
    assert.ok(received.length > 0, 'the squatter was reached (the instrument can see a leak)');
    assert.ok(!received.join('').includes(SECRET), 'the token never crossed the pipe');
  } finally {
    squatter.close();
  }
});

test('H4 the real host proves the token and refuses a client that cannot; the token never crosses the pipe', T, async () => {
  const root = tmp('proof');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const { pipe, token } = hostPaths(dir);
    const realToken = fs.readFileSync(token, 'utf8').trim();
    const crypto = await import('crypto');
    const hmac = (label, nonce, key = realToken) => crypto.createHmac('sha256', key).update(`exsecai-terminal-host:${label}:${nonce}`).digest('hex');
    const talk = (proofFor) => new Promise((resolve, reject) => {
      const sock = net.connect(pipe);
      const msgs = [];
      const raw = [];
      const clientNonce = crypto.randomBytes(32).toString('hex');
      sock.on('error', reject);
      sock.on('data', (d) => raw.push(d.toString('utf8')));
      sock.on('data', createLineDecoder((m) => {
        msgs.push(m);
        if (m.type === 'challenge') sock.write(encode({ type: 'auth', proof: proofFor(m.nonce) }));
        if (m.type === 'hello_ok') sock.destroy();
      }, reject));
      sock.on('close', () => resolve({ msgs, raw: raw.join(''), clientNonce }));
      sock.on('connect', () => sock.write(encode({ type: 'hello', version: protocol.PROTOCOL_VERSION, nonce: clientNonce })));
      setTimeout(() => sock.destroy(), 8000).unref();
    });
    const good = await talk((n) => hmac('client', n));
    assert.strictEqual(good.msgs[0].type, 'challenge');
    assert.strictEqual(good.msgs[0].proof, hmac('host', good.clientNonce), 'the host proves it holds the token');
    assert.strictEqual(good.msgs.at(-1).type, 'hello_ok', 'a right proof is accepted (the instrument can pass)');
    assert.ok(!good.raw.includes(realToken), 'the host never sends the token');
    const bad = await talk((n) => hmac('client', n, 'f'.repeat(64)));
    assert.strictEqual(bad.msgs.at(-1).code, 'bad_token', 'a wrong proof is refused');
    assert.ok(!bad.msgs.some((m) => m.type === 'hello_ok'));
  } finally {
    await stop(mgr);
  }
});

test('H4 on Windows the token file grants the current user only, nothing inherited', { ...T, skip: process.platform !== 'win32' }, async () => {
  const root = tmp('acl');
  const dir = path.join(root, 'TERMINALS');
  let mgr = null;
  try {
    mgr = await newManager(dir);
    const { token } = hostPaths(dir);
    const out = execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [token], { encoding: 'utf8' });
    const aces = out.split(/\r?\n/).map((l) => l.replace(token, '').trim()).filter((l) => /:\(/.test(l));
    assert.strictEqual(aces.length, 1, `one entry: ${out}`);
    assert.ok(!/\(I\)/.test(out), `nothing inherited: ${out}`);
    assert.ok(aces[0].toLowerCase().includes(os.userInfo().username.toLowerCase()), `the current user: ${out}`);
    assert.match(aces[0], /\(F\)/);
  } finally {
    await stop(mgr);
  }
});

// ---------------------------------------------------------------------------
// H5 -- the code hash covers what the host actually loads
// ---------------------------------------------------------------------------

test('H5 the host code hash covers every file the host imports and the versions of its packages', async () => {
  const graph = await protocol.hostSourceGraph();
  const names = graph.files.map((f) => path.relative(path.resolve('scripts'), f).replace(/\\/g, '/'));
  for (const f of [
    'dashboard/terminal-host/host.js', 'dashboard/terminal-host/protocol.js', 'dashboard/terminal-host/pty-sessions.js',
    'dashboard/server/lib/terminal-emulator.js', 'dashboard/server/lib/terminal-shell-integration.js',
    'dashboard/server/lib/terminal-checkpoint.js', 'dashboard/server/lib/terminal-read.js',
    'core/file-ops.js', 'core/default-settings.js', 'core/agent-activity.js',
  ]) assert.ok(names.includes(f), `${f} is hashed: ${names.join(', ')}`);
  for (const pkg of ['node-pty', '@xterm/headless', '@xterm/addon-serialize']) {
    const version = JSON.parse(fs.readFileSync(path.resolve('node_modules', pkg, 'package.json'), 'utf8')).version;
    assert.ok(graph.packages.includes(`${pkg}@${version}`), `${pkg}@${version} is hashed: ${graph.packages.join(', ')}`);
  }
  assert.match(await protocol.computeCodeHash(), /^[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------------------
// H6 -- closing a shell never blocks the host
// ---------------------------------------------------------------------------

const CLOSE_FIXTURE = fileURLToPath(new URL('./fixtures/close-backed-up-shell.js', import.meta.url));

test('H6 closing a shell whose output is backed up returns and ends the shell; the host thread never blocks', { ...T, skip: process.platform !== 'win32' }, async () => {
  // In a child process: the bug blocks the WHOLE thread inside node-pty's close, so only an outside watcher sees it.
  const child = spawn(process.execPath, [CLOSE_FIXTURE, tmp('backed-up'), tmp('claude')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('hung'), 40_000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  if (code === 'hung') execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
  assert.strictEqual(code, 0, `the close must return and end the shell; child output:\n${out.slice(-3000)}`);
  assert.match(out, /CLOSED/);
});

// ---------------------------------------------------------------------------
// H7 -- a host that is running but stuck
// ---------------------------------------------------------------------------

const STUCK_FIXTURE = fileURLToPath(new URL('./fixtures/stuck-host.js', import.meta.url));

test('H7 requests that get no reply three times in a row mark the host stuck, once; any message from the host resets the count', async () => {
  const client = new HostClient({ terminalsDir: tmp('stuck-count') });
  const sock = { write: () => {} };
  client._sock = sock;
  const stuck = [];
  client.on('stuck', (e) => stuck.push(e));
  const timeout = () => client.request('lines', { id: 't' }, { timeoutMs: 20 }).catch((e) => e.code);
  assert.deepStrictEqual([await timeout(), await timeout()], ['host_timeout', 'host_timeout']);
  client._onMessage(sock, { type: 'event', event: 'output', id: 't', seq: 1, data: 'x' }); // the host's thread runs
  await timeout();
  await timeout();
  assert.strictEqual(stuck.length, 0, 'two in a row after a message is not stuck');
  await timeout();
  assert.strictEqual(stuck.length, 1, 'the third in a row is');
  await timeout();
  assert.strictEqual(stuck.length, 1, 'reported once');
});

test('H7 a process that holds the pipe but never answers: the dashboard boots, terminals answer 503, and that process is NOT ended (not the host)', T, async () => {
  const root = tmp('silent');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir, { recursive: true });
  const { pipe, token, info } = hostPaths(dir);
  fs.writeFileSync(token, 'ab'.repeat(32));
  const silent = spawn(process.execPath, ['-e', `require('net').createServer((s) => s.on('error', () => {})).listen(${JSON.stringify(pipe)}, () => console.log('ready'))`], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = '';
    silent.stdout.on('data', (d) => { out += d; });
    assert.ok(await waitFor(() => out.includes('ready')), 'the silent process holds the pipe');
    fs.writeFileSync(info, JSON.stringify({ pid: silent.pid, version: protocol.PROTOCOL_VERSION }));
    const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
    await mgr.configure({ terminalsDir: dir }); // rejected, and so crashed the dashboard boot, before
    assert.strictEqual((await mgr.getHostInfo()).running, false);
    await assert.rejects(mgr.createTerminal({ workspaceId: null, cwd: root, name: 'x' }), (e) => e.status === 503);
    assert.ok(alive(silent.pid), 'a process that is not this directory\'s host.js is never ended');
  } finally {
    silent.kill();
  }
});

test('H7 a connected host that gets stuck: its terminals stay registered as stopped, the host and its shells are ended, a fresh host serves', T, async () => {
  const root = tmp('stuck-live');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir, { recursive: true });
  const trigger = path.join(root, 'WEDGE');
  const stuck = spawn(process.execPath, [STUCK_FIXTURE, protocol.HOST_ENTRY, `--terminals-dir=${dir}`, `--claude-projects-dir=${tmp('claude')}`, `--wedge-when=${trigger}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  hostPids.add(/** @type {number} */ (stuck.pid));
  let out = '';
  stuck.stdout.on('data', (d) => { out += d; });
  stuck.stderr.on('data', (d) => { out += d; });
  let mgr = null;
  try {
    assert.ok(await waitFor(() => fs.existsSync(hostPaths(dir).info)), `the fixture host is serving: ${out}`);
    mgr = await newManager(dir);
    assert.strictEqual((await mgr.getHostInfo()).pid, stuck.pid, 'the manager runs on the fixture host');
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'live' });
    assert.ok(await idle(mgr, row.id));
    const shellPid = mgr.sessions.get(row.id).pid;
    fs.writeFileSync(trigger, '');
    assert.ok(await waitFor(() => out.includes('WEDGED')), `the fixture host wedged: ${out}`);
    mgr._host.emit('stuck', { timeouts: 3 }); // what three unanswered requests raise (counted in the test above)
    assert.ok(await waitFor(async () => (await mgr.getHostInfo()).running, 30000), 'a fresh host is connected');
    assert.notStrictEqual((await mgr.getHostInfo()).pid, stuck.pid);
    assert.ok(await waitFor(() => !alive(/** @type {number} */ (stuck.pid)) && !alive(shellPid), 10000), 'the stuck host and its shell are gone');
    assert.ok(mgr.getTerminalRow(row.id), 'the terminal is still registered');
    assert.strictEqual(mgr.isStopped(row.id), true, 'as a stopped row (cold restore)');
  } finally {
    await stop(mgr);
  }
});

test('H7 a REAL host that is stuck is ended at boot with every process under it, and a fresh host serves terminals', T, async () => {
  const root = tmp('stuck');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir, { recursive: true });
  const stuck = spawn(process.execPath, [STUCK_FIXTURE, protocol.HOST_ENTRY, `--terminals-dir=${dir}`, `--claude-projects-dir=${tmp('claude')}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  hostPids.add(/** @type {number} */ (stuck.pid));
  let out = '';
  stuck.stdout.on('data', (d) => { out += d; });
  stuck.stderr.on('data', (d) => { out += d; });
  let mgr = null;
  try {
    assert.ok(await waitFor(() => out.includes('WEDGED')), `the fixture host wedged: ${out}`);
    const childPid = Number(/CHILD (\d+)/.exec(out)?.[1]);
    hostPids.add(childPid);
    assert.ok(alive(childPid), 'the stuck host has a live child');
    mgr = await newManager(dir); // rejected, and so crashed the dashboard boot, before
    const info = await mgr.getHostInfo();
    assert.strictEqual(info.running, true);
    assert.notStrictEqual(info.pid, stuck.pid, 'a fresh host');
    assert.ok(await waitFor(() => !alive(/** @type {number} */ (stuck.pid)), 10000), 'the stuck host was ended');
    assert.ok(await waitFor(() => !alive(childPid), 10000), 'and the process under it (a plain kill left a stuck conhost running)');
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'after' });
    assert.ok(await idle(mgr, row.id), 'the fresh host runs a shell');
  } finally {
    await stop(mgr);
  }
});

test('H7 POST /host/restart on a connected host that is stuck ends it (no 60 s shutdown wait) and starts a fresh one', T, async () => {
  const root = tmp('stuck-restart');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir, { recursive: true });
  const trigger = path.join(root, 'WEDGE');
  const stuck = spawn(process.execPath, [STUCK_FIXTURE, protocol.HOST_ENTRY, `--terminals-dir=${dir}`, `--claude-projects-dir=${tmp('claude')}`, `--wedge-when=${trigger}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  hostPids.add(/** @type {number} */ (stuck.pid));
  let out = '';
  stuck.stdout.on('data', (d) => { out += d; });
  let mgr = null;
  try {
    assert.ok(await waitFor(() => fs.existsSync(hostPaths(dir).info)), 'the fixture host is serving');
    mgr = await newManager(dir);
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'live' });
    assert.ok(await idle(mgr, row.id));
    fs.writeFileSync(trigger, '');
    assert.ok(await waitFor(() => out.includes('WEDGED')), 'the fixture host wedged');
    const t0 = Date.now();
    const info = await mgr.restartHost(); // timed out in shutdownHost (60 s) and left the host stuck before
    hostPids.add(info.pid);
    assert.ok(Date.now() - t0 < 30000, `restarted in ${Date.now() - t0} ms`);
    assert.notStrictEqual(info.pid, stuck.pid, 'a fresh host');
    assert.ok(await waitFor(() => !alive(/** @type {number} */ (stuck.pid)), 10000), 'the stuck host is gone');
    assert.strictEqual(mgr.isStopped(row.id), true, 'its terminal is a stopped row');
  } finally {
    await stop(mgr);
  }
});

test('H7 a host that completes the hello but never answers the boot cleanup does not stop the dashboard boot', T, async () => {
  const dir = path.join(tmp('boot-stuck'), 'TERMINALS');
  const proto = HostClient.prototype;
  const saved = { connect: proto.connect, request: proto.request, startEvents: proto.startEvents };
  const hello = { hostPid: 999999, version: protocol.PROTOCOL_VERSION, codeHash: 'x'.repeat(64), sessions: [{ id: 'orphan', pid: 1, cwd: '.', cols: 80, rows: 24, activity: null, seq: 0 }] };
  proto.connect = async function connect() { this._sock = { end() {} }; this.hello = hello; return hello; };
  proto.request = async function request(op) {
    if (op === 'kill') throw new HostRequestError('host_timeout', 'terminal host did not answer kill within 30000 ms');
    return {};
  };
  try {
    const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
    await mgr.configure({ terminalsDir: dir }); // rejected the dashboard boot before
    assert.strictEqual((await mgr.getHostInfo()).running, false, 'no host adopted');
    assert.strictEqual(mgr.hasSession('orphan'), false);
  } finally {
    Object.assign(proto, saved);
  }
});
