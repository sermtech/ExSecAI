import { test, after } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { TerminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { writeCheckpoint, readCheckpoint } from '../scripts/dashboard/server/lib/terminal-checkpoint.js';
import { REGISTRY_FILE } from '../scripts/dashboard/server/lib/terminal-registry.js';
import { claudeProjectSlug } from '../scripts/dashboard/server/lib/terminal-shell-integration.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import { PtySessionTable } from '../scripts/dashboard/terminal-host/pty-sessions.js';
import { VIEW_RESET } from '../scripts/dashboard/server/lib/terminal-emulator.js';
import { validateSettings } from '../scripts/dashboard/server/routes/system/settings.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';
import { computedEcho, prependPath, writeFakeAgent, readLine, sleepMs, changeDir, PROMPT_RE } from './fixtures/shell-commands.js';

/**
 * Terminal survival, Phase B (docs/plans/2026-10-16-terminal-survival-plan.md):
 * restore properly after the shell dies. REAL PTYs (powershell.exe with the
 * OSC 133 bootstrap), the repo's convention; every manager runs over its own
 * temp dir (so its own terminal host) and a temp Claude projects dir, never
 * ~/.claude. `stop` ends each host, so no shell outlives a test.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RM = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 };
const DIVIDER = /--- restored from .+; the previous shell ended ---/;

/** Every temp dir made here, removed once the file is done (a test may already have). */
const temps = [];
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `terminal-survival-${prefix}-`));
  temps.push(d);
  return d;
}
after(async () => {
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

const screen = async (mgr, id) => (await mgr.getRenderedLines(id)).join('\n');
const idle = (mgr, id) => waitFor(() => ['idle', 'failed'].includes(mgr.getTerminalRow(id).activity.status));

function seedRegistry(dir, terminals) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, REGISTRY_FILE), JSON.stringify({ version: 1, terminals, layouts: {} }));
}

const entry = (id, cwd) => ({ id, workspaceId: null, name: id, color: null, cwd, createdAt: 1 });

/** End a manager's host (its shells end with final checkpoints) and disconnect. Idempotent. */
async function stop(mgr) {
  await mgr.shutdownHost();
  await mgr.shutdownAll();
}

test('restore after the shell ended: saved history ABOVE a divider, a fresh prompt below, and the next checkpoint keeps it', async () => {
  const root = tmp('restore');
  const dir = path.join(root, 'TERMINALS');
  const mgr1 = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  await mgr1.configure({ terminalsDir: dir });
  const mgr2 = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  try {
    const row = await mgr1.createTerminal({ workspaceId: null, cwd: root, name: 'keep' });
    await idle(mgr1, row.id);
    mgr1.writeToSession(row.id, computedEcho('SURV', 'IVED') + '\r');
    assert.ok(await waitFor(async () => (await screen(mgr1, row.id)).includes('SURVIVED')));
    // A host restart ends the shell and writes its final checkpoint.
    await stop(mgr1);

    const cp = readCheckpoint(dir, row.id);
    assert.strictEqual(typeof cp.snapshotAnsi, 'string');
    assert.ok(cp.snapshotAnsi.includes('SURVIVED'));
    assert.strictEqual(cp.scrollbackBase64, undefined, 'the raw ring is no longer written');
    assert.strictEqual(cp.resume, null);
    assert.strictEqual(typeof cp.savedAt, 'number');

    await mgr2.configure({ terminalsDir: dir });
    await mgr2.startTerminal(row.id);
    await idle(mgr2, row.id);
    // The A marker that makes it idle can arrive a chunk before the prompt text.
    const belowDivider = (ls) => ls.slice(ls.findIndex((l) => DIVIDER.test(l)) + 1);
    await waitFor(async () => belowDivider(await mgr2.getRenderedLines(row.id)).some((l) => PROMPT_RE.test(l)));
    const lines = await mgr2.getRenderedLines(row.id);
    const div = lines.findIndex((l) => DIVIDER.test(l));
    assert.ok(div > 0, `divider shown: ${JSON.stringify(lines)}`);
    assert.ok(lines.slice(0, div).some((l) => l.includes('SURVIVED')), 'history is ABOVE the divider');
    assert.ok(lines.slice(div + 1).some((l) => PROMPT_RE.test(l)), 'a fresh prompt BELOW it');

    await mgr2.flushAllCheckpoints();
    const next = readCheckpoint(dir, row.id);
    assert.match(next.snapshotAnsi, DIVIDER, 'the divider survives the next checkpoint');
    assert.ok(next.snapshotAnsi.includes('SURVIVED'), 'and so does the history');
  } finally {
    await stop(mgr1);
    await stop(mgr2);
    await fs.promises.rm(root, RM);
  }
});

test('a seeded shell (the host session table, in process) never receives the restored bytes', async () => {
  const root = tmp('seed-spy');
  const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir: tmp('claude'), onEvent: () => {} });
  let restore = null;
  try {
    // node-pty's terminal prototype, from a throwaway shell.
    table.spawn({ id: 'probe', cwd: root, cols: 80, rows: 24 });
    const proto = Object.getPrototypeOf(table.sessions.get('probe').pty);
    await table.kill({ id: 'probe' });
    // Every byte the seeded PTY receives, from the moment it exists.
    const sent = [];
    const origWrite = proto.write;
    proto.write = function spy(data) { sent.push(String(data)); return origWrite.call(this, data); };
    restore = () => { proto.write = origWrite; };
    table.spawn({ id: 's1', cwd: root, cols: 80, rows: 24, seed: { ansi: 'SEEDED-HISTORY\r\n', savedAt: Date.now() } });
    table.write({ id: 's1', data: computedEcho('A', 'B') + '\r' });
    assert.ok(await waitFor(async () => (await table.lines({ id: 's1' })).lines.some((l) => l.includes('SEEDED-HISTORY'))), 'the screen shows the seed');
    assert.ok(sent.length > 0, 'the spy sees writes (the instrument can fire)');
    assert.ok(!sent.some((d) => d.includes('restored from') || d.includes('SEEDED-HISTORY')), 'the PTY never receives the restored bytes');
  } finally {
    restore?.();
    await table.shutdown();
    await fs.promises.rm(root, RM);
  }
});

test('an OLD checkpoint (only scrollbackBase64) still restores under the divider', async () => {
  const root = tmp('legacy');
  const dir = path.join(root, 'TERMINALS');
  seedRegistry(dir, { L1: entry('L1', root) });
  writeCheckpoint(dir, 'L1', {
    name: 'L1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: null, savedAt: Date.now(),
    scrollbackBase64: Buffer.from('\x1b[32mlegacy-green\x1b[0m\r\nPS> \x1b[?1049h\x1b[?25l', 'utf8').toString('base64'),
  });
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  try {
    await mgr.configure({ terminalsDir: dir });
    const saved = await mgr.getStoppedCheckpoint('L1');
    assert.ok(saved.ansi.includes('legacy-green'));
    await mgr.startTerminal('L1');
    await idle(mgr, 'L1');
    const lines = await mgr.getRenderedLines('L1');
    const div = lines.findIndex((l) => DIVIDER.test(l));
    assert.ok(div > 0 && lines.slice(0, div).includes('legacy-green'), JSON.stringify(lines));
  } finally {
    await stop(mgr);
    await fs.promises.rm(root, RM);
  }
});

test('lastCommandLine records the command the shell accepted, never text typed into the running program', async () => {
  const root = tmp('lastcmd');
  const dir = path.join(root, 'TERMINALS');
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  await mgr.configure({ terminalsDir: dir });
  try {
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'rl' });
    await idle(mgr, row.id);
    // Read-Host reads its line WITHOUT PSReadLine, so the answer gets no C:
    // exactly what typing into Claude Code looks like to the shell.
    mgr.writeToSession(row.id, `${readLine()}\r`);
    assert.ok(await waitFor(() => mgr.getTerminalRow(row.id).activity.status === 'running'));
    await sleep(300);
    mgr.writeToSession(row.id, 'typed-into-the-program\r');
    assert.ok(await waitFor(() => mgr.getTerminalRow(row.id).activity.status === 'idle'), 'the command finished');
    await mgr.flushAllCheckpoints();
    assert.strictEqual(readCheckpoint(dir, row.id).lastCommandLine, readLine());
  } finally {
    await stop(mgr);
    await fs.promises.rm(root, RM);
  }
});

test('Claude running at checkpoint time records resume with the one session file it wrote; its D marker clears it', async () => {
  const root = tmp('claude-e2e');
  const dir = path.join(root, 'TERMINALS');
  const bin = tmp('bin');
  const projectsDir = tmp('claude');
  // A stand-in `claude` that runs ~5 s and exits by itself.
  writeFakeAgent(bin, 'claude', { seconds: 6 });
  const oldPath = process.env.PATH;
  process.env.PATH = prependPath(bin, oldPath);
  const mgr = new TerminalSessionManager({ claudeProjectsDir: projectsDir });
  await mgr.configure({ terminalsDir: dir });
  try {
    const row = await mgr.createTerminal({ workspaceId: null, cwd: root, name: 'cc' });
    await idle(mgr, row.id);
    mgr.writeToSession(row.id, 'claude --model opus\r');
    assert.ok(await waitFor(async () => (await screen(mgr, row.id)).includes('fake-claude-running')));
    // The transcript Claude would write, AFTER its start.
    const sid = '1b2c3d4e-0000-4000-8000-00000000abcd';
    const pdir = path.join(projectsDir, claudeProjectSlug(root));
    fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, `${sid}.jsonl`), '{}\n');
    await mgr.flushAllCheckpoints();
    const cp = readCheckpoint(dir, row.id);
    assert.strictEqual(cp.lastCommandLine, 'claude --model opus');
    assert.deepStrictEqual(cp.resume, { kind: 'claude', command: `claude --resume ${sid}`, cwd: root }, 'with the folder claude runs in');

    assert.ok(await waitFor(() => mgr.getTerminalRow(row.id).activity.status === 'idle', 15000), 'fake claude ended');
    await mgr.flushAllCheckpoints();
    assert.strictEqual(readCheckpoint(dir, row.id).resume, null, 'ended: nothing to resume');
  } finally {
    process.env.PATH = oldPath;
    await stop(mgr);
    await fs.promises.rm(root, RM);
    await fs.promises.rm(bin, RM);
    await fs.promises.rm(projectsDir, RM);
  }
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.sent = [];
  ws.send = (data) => ws.sent.push(JSON.parse(data));
  return ws;
}

async function harness(seed, setupOpts = {}) {
  const root = tmp('root');
  const dir = path.join(root, 'TERMINALS');
  fs.mkdirSync(dir);
  seed(dir, root);
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  const { router, wss, ready } = setupTerminal(root, { terminalsDir: dir, manager: mgr, ...setupOpts });
  await ready;
  const app = express();
  app.use(express.json());
  app.use('/api/terminal', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/terminal`;
  async function api(method, p, body) {
    const res = await fetch(`${base}${p}`, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  return {
    mgr, wss, api, dir,
    async close() { server.close(); await stop(mgr); await fs.promises.rm(root, RM); },
  };
}

test('GET checkpoint adds resume and savedAt; POST start {resume:true} types the resume command; 400 no_resume without one', async () => {
  const savedAt = Date.now() - 1000;
  const h = await harness((dir, root) => {
    seedRegistry(dir, { r1: entry('r1', root), n1: entry('n1', root) });
    writeCheckpoint(dir, 'r1', {
      name: 'r1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: 'claude', savedAt,
      snapshotAnsi: 'PS> claude\r\n', resume: { kind: 'claude', command: computedEcho('RES', 'UMED') },
    });
    writeCheckpoint(dir, 'n1', { name: 'n1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: null, savedAt, snapshotAnsi: '' });
  });
  try {
    const g = await h.api('GET', '/terminals/r1/checkpoint');
    assert.strictEqual(g.status, 200);
    assert.deepStrictEqual(g.body.resume, { kind: 'claude', command: computedEcho('RES', 'UMED') });
    assert.strictEqual(g.body.savedAt, savedAt);
    assert.match(g.body.scrollback, /PS> claude/);
    const gn = await h.api('GET', '/terminals/n1/checkpoint');
    assert.strictEqual(gn.body.resume, null);

    const bad = await h.api('POST', '/terminals/n1/start', { resume: true });
    assert.strictEqual(bad.status, 400);
    assert.strictEqual(bad.body.code, 'no_resume');
    assert.strictEqual(h.mgr.hasSession('n1'), false, 'a refused resume starts nothing');

    const s = await h.api('POST', '/terminals/r1/start', { resume: true });
    assert.strictEqual(s.status, 200);
    assert.strictEqual(s.body.alive, true);
    assert.ok(await waitFor(async () => (await screen(h.mgr, 'r1')).includes('RESUMED')), 'the resume command ran');
  } finally {
    await h.close();
  }
});

test('WS attach replays the serialized screen (view reset + snapshot), with the restored history in it', async () => {
  const h = await harness((dir, root) => {
    seedRegistry(dir, { w1: entry('w1', root) });
    writeCheckpoint(dir, 'w1', { name: 'w1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: null, savedAt: Date.now(), snapshotAnsi: 'old-output-line\r\n' });
  });
  try {
    await h.api('POST', '/terminals/w1/start');
    await idle(h.mgr, 'w1');
    const ws = fakeSocket();
    h.wss.emit('connection', ws);
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'attach', sessionId: 'w1', cols: 80, rows: 24 })));
    const sb = await waitFor(() => ws.sent.find((m) => m.type === 'scrollback'));
    const connected = ws.sent.find((m) => m.type === 'connected');
    assert.ok(connected && ws.sent.indexOf(connected) < ws.sent.indexOf(sb), 'connected, then scrollback');
    assert.ok(sb.data.startsWith('\x18'), 'starts with the view reset');
    assert.ok(sb.data.includes('old-output-line'));
    assert.match(sb.data, DIVIDER);
    assert.strictEqual(connected.scrollbackBytes, sb.data.length - VIEW_RESET.length, 'the snapshot alone, not the view reset');
    // Live output after the replay still arrives.
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'input', data: computedEcho('LI', 'VE') + '\r' })));
    assert.ok(await waitFor(() => ws.sent.some((m) => m.type === 'output' && m.data.includes('LIVE'))));
  } finally {
    await h.close();
  }
});

test('the "Resumed session" byte count is the snapshot itself: 0 for an empty screen, never the view reset alone', async () => {
  const mgr = new TerminalSessionManager();
  mgr._registry.set({ id: 'e', workspaceId: null, name: 'e', color: null, cwd: '.', createdAt: 1 });
  mgr.sessions.set('e', mgr._mirror(1, '.', 80, 24));
  mgr._host = { connected: true, async request(op) { return op === 'snapshot' ? { ansi: '', cols: 80, rows: 24, seq: 0 } : {}; } };
  const { wss } = setupTerminal(tmp('r7'), { manager: mgr });
  const ws = fakeSocket();
  wss.emit('connection', ws);
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'attach', sessionId: 'e', cols: 80, rows: 24 })));
  const connected = await waitFor(() => ws.sent.find((m) => m.type === 'connected'));
  assert.strictEqual(connected.scrollbackBytes, 0);
});

// ---------------------------------------------------------------------------
// The command line and cwd come from the SHELL (OSC 633 E / P), not keystrokes
// (host session table in process, real PowerShell)
// ---------------------------------------------------------------------------

/** A table over a temp dir, with `bin` (if given) on the PATH its shells inherit. */
function tableWith(root, { bin = null, projectsDir = tmp('claude') } = {}) {
  const oldPath = process.env.PATH;
  if (bin) process.env.PATH = prependPath(bin, oldPath);
  const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir: projectsDir, onEvent: () => {} });
  return { table, projectsDir, restorePath: () => { process.env.PATH = oldPath; } };
}

const tStatus = (table, id) => table.sessions.get(id)?.activity.status;
const tLines = async (table, id) => (await table.lines({ id })).lines.join('\n');

test('Up-arrow recall records the RECALLED command, not the previous one', async () => {
  const root = tmp('recall');
  const { table, restorePath } = tableWith(root);
  try {
    table.spawn({ id: 'u', cwd: root, cols: 100, rows: 30 });
    assert.ok(await waitFor(() => tStatus(table, 'u') === 'idle'));
    table.write({ id: 'u', data: computedEcho('U', '1') + '\r' });
    assert.ok(await waitFor(() => table.sessions.get('u').lastCommandLine === computedEcho('U', '1') && tStatus(table, 'u') === 'idle'));
    table.write({ id: 'u', data: computedEcho('U', '2') + '\r' });
    assert.ok(await waitFor(() => table.sessions.get('u').lastCommandLine === computedEcho('U', '2') && tStatus(table, 'u') === 'idle'));
    await sleep(300);
    table.write({ id: 'u', data: '\x1b[A\x1b[A' });
    await sleep(300);
    table.write({ id: 'u', data: '\r' });
    assert.ok(await waitFor(() => table.sessions.get('u').lastCommandLine === computedEcho('U', '1'), 10000),
      `recorded ${JSON.stringify(table.sessions.get('u').lastCommandLine)}`);
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('a pasted pair of lines records each line in turn', async () => {
  const root = tmp('paste2');
  const { table, restorePath } = tableWith(root);
  try {
    table.spawn({ id: 'p', cwd: root, cols: 100, rows: 30 });
    assert.ok(await waitFor(() => tStatus(table, 'p') === 'idle'));
    const first = `${computedEcho('P', '1')}; ${sleepMs(1500)}`;
    const second = computedEcho('P', '2');
    const seen = [];
    const timer = setInterval(() => {
      const l = table.sessions.get('p')?.lastCommandLine ?? null;
      if (l !== null && seen.at(-1) !== l) seen.push(l);
    }, 25);
    table.write({ id: 'p', data: `${first}\r${second}\r` });
    await waitFor(() => seen.includes(second), 15000);
    await sleep(200);
    clearInterval(timer);
    assert.deepStrictEqual(seen, [first, second]);
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('typed ahead into Claude: "claude, Enter, hello claude, Enter" records claude (resumable), not the chat line', async () => {
  const root = tmp('typeahead');
  const bin = tmp('bin');
  // PSReadLine holds the typed-ahead line for its NEXT prompt (measured: a
  // `set /p` in the program never receives it), so the fake only runs a while.
  writeFakeAgent(bin, 'claude', { seconds: 8 });
  const { table, restorePath } = tableWith(root, { bin });
  try {
    table.spawn({ id: 'c', cwd: root, cols: 100, rows: 30 });
    assert.ok(await waitFor(() => tStatus(table, 'c') === 'idle'));
    table.write({ id: 'c', data: 'claude\rhello claude\r' });
    assert.ok(await waitFor(async () => (await tLines(table, 'c')).includes('fake-claude-running')), 'the fake claude runs');
    assert.strictEqual(tStatus(table, 'c'), 'running');
    await table.checkpoint(true);
    const cp = readCheckpoint(root, 'c');
    assert.strictEqual(cp.lastCommandLine, 'claude');
    assert.strictEqual(cp.resume?.command, 'claude --resume');
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('after a cd, Claude resume looks in, and resumes into, the folder claude actually runs in', async () => {
  const root = tmp('cd');
  const sub = path.join(root, 'sub dir');
  fs.mkdirSync(sub);
  const bin = tmp('bin');
  writeFakeAgent(bin, 'claude', { seconds: 8 });
  const { table, projectsDir, restorePath } = tableWith(root, { bin });
  try {
    table.spawn({ id: 'd', cwd: root, cols: 100, rows: 30 });
    assert.ok(await waitFor(() => tStatus(table, 'd') === 'idle'));
    table.write({ id: 'd', data: `${changeDir('sub dir')}\r` });
    assert.ok(await waitFor(() => table.sessions.get('d').lastCommandLine === changeDir('sub dir') && tStatus(table, 'd') === 'idle'));
    await sleep(300);
    table.write({ id: 'd', data: 'claude\r' });
    assert.ok(await waitFor(async () => (await tLines(table, 'd')).includes('fake-claude-running')));
    const sid = '2b2c3d4e-0000-4000-8000-00000000abcd';
    const pdir = path.join(projectsDir, claudeProjectSlug(sub));
    fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, `${sid}.jsonl`), '{}\n');
    await table.checkpoint(true);
    const cp = readCheckpoint(root, 'd');
    assert.strictEqual(cp.resume?.command, `claude --resume ${sid}`, JSON.stringify(cp.resume));
    assert.strictEqual(path.resolve(cp.resume.cwd).toLowerCase(), path.resolve(sub).toLowerCase());
  } finally {
    restorePath();
    await table.shutdown();
  }
});

test('a plain start KEEPS the checkpoint resume and last command until a new command supersedes them', async () => {
  const root = tmp('carry');
  const dir = path.join(root, 'TERMINALS');
  seedRegistry(dir, { k1: entry('k1', root) });
  writeCheckpoint(dir, 'k1', {
    name: 'k1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: 'npm test', savedAt: Date.now(),
    snapshotAnsi: 'PS> claude\r\n', resume: { kind: 'claude', command: 'claude --resume 3b2c3d4e-0000-4000-8000-00000000abcd', cwd: root },
  });
  const mgr = new TerminalSessionManager({ claudeProjectsDir: tmp('claude') });
  try {
    await mgr.configure({ terminalsDir: dir });
    await mgr.startTerminal('k1');
    await idle(mgr, 'k1');
    await mgr.flushAllCheckpoints();
    const kept = readCheckpoint(dir, 'k1');
    assert.strictEqual(kept.lastCommandLine, 'npm test', 'a failed or skipped retype cannot lose it');
    assert.strictEqual(kept.resume?.command, 'claude --resume 3b2c3d4e-0000-4000-8000-00000000abcd');
    mgr.writeToSession('k1', computedEcho('NE', 'W') + '\r');
    assert.ok(await waitFor(async () => (await screen(mgr, 'k1')).includes('NEW')));
    await idle(mgr, 'k1');
    await mgr.flushAllCheckpoints();
    const next = readCheckpoint(dir, 'k1');
    assert.strictEqual(next.lastCommandLine, computedEcho('NE', 'W'));
    assert.strictEqual(next.resume, null, 'a new command supersedes the carried resume');
  } finally {
    await stop(mgr);
  }
});

test('POST start {resume:true} opens the new shell in the folder Claude ran in', async () => {
  const h = await harness((dir, root) => {
    const sub = path.join(root, 'claude-here');
    fs.mkdirSync(sub);
    seedRegistry(dir, { s1: entry('s1', root) });
    writeCheckpoint(dir, 's1', {
      name: 's1', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: 'claude', savedAt: Date.now(),
      snapshotAnsi: '', resume: { kind: 'claude', command: 'echo "cwd=$PWD"', cwd: sub },
    });
  });
  try {
    const s = await h.api('POST', '/terminals/s1/start', { resume: true });
    assert.strictEqual(s.status, 200);
    assert.ok(await waitFor(async () => /cwd=.*claude-here/.test(await screen(h.mgr, 's1'))), await screen(h.mgr, 's1'));
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// Auto-resume (docs/plans/2026-11-13-terminal-auto-resume-plan.md, Part B)
// ---------------------------------------------------------------------------

test('checkpoint endedBy: null while live, "exit" when the shell ends on its own, null for a kill and a host shutdown', async () => {
  const root = tmp('ended-by');
  const table = new PtySessionTable({ terminalsDir: root, claudeProjectsDir: tmp('claude'), onEvent: () => {} });
  try {
    table.spawn({ id: 'live', cwd: root, cols: 80, rows: 24 });
    table.spawn({ id: 'own', cwd: root, cols: 80, rows: 24 });
    table.spawn({ id: 'kept', cwd: root, cols: 80, rows: 24 });
    await table.checkpoint(true);
    for (const id of ['live', 'own', 'kept']) assert.strictEqual(readCheckpoint(root, id).endedBy, null, `periodic checkpoint of ${id}`);

    await table.kill({ id: 'kept', keep: true, reason: 'stop' });
    assert.strictEqual(readCheckpoint(root, 'kept').endedBy, null, 'a kill is an interruption');

    table.write({ id: 'own', data: 'exit\r' });
    assert.ok(await waitFor(() => !table.sessions.has('own')), 'the shell exited by itself');
    await table.kill({ id: 'own', keep: true }).catch(() => {}); // waits for the end in flight, if any
    assert.strictEqual(readCheckpoint(root, 'own').endedBy, 'exit');

    assert.strictEqual(readCheckpoint(root, 'live').endedBy, null);
    await table.shutdown();
    assert.strictEqual(readCheckpoint(root, 'live').endedBy, null, 'a host shutdown is an interruption');
  } finally {
    await table.shutdown();
    await fs.promises.rm(root, RM);
  }
});

const cpOf = (root, extra) => ({
  name: 'x', workspaceId: null, cwd: root, cols: 80, rows: 24, lastCommandLine: null, savedAt: Date.now(), snapshotAnsi: '', ...extra,
});

test('autoResume eligibility: endedBy null and setting visible only; "exit", a missing key and setting off are not', async () => {
  let setting = 'visible';
  const h = await harness((dir, root) => {
    seedRegistry(dir, { nul: entry('nul', root), ext: entry('ext', root), old: entry('old', root) });
    writeCheckpoint(dir, 'nul', cpOf(root, { endedBy: null }));
    writeCheckpoint(dir, 'ext', cpOf(root, { endedBy: 'exit' }));
    writeCheckpoint(dir, 'old', cpOf(root, {}));
  }, { getTerminalAutoResume: () => setting });
  try {
    const flag = async (id) => (await h.api('GET', `/terminals/${id}/checkpoint`)).body.autoResume;
    assert.strictEqual(await flag('nul'), true);
    assert.strictEqual(await flag('ext'), false);
    assert.strictEqual(await flag('old'), false, 'no endedBy key means unknown');
    setting = 'off';
    assert.strictEqual(await flag('nul'), false, 'setting off');
  } finally {
    await h.close();
  }
});

test('POST start {auto:true}: refused 409 not_eligible (nothing started), 409 terminal_alive when running; resumes only when eligible', async () => {
  let setting = 'visible';
  const h = await harness((dir, root) => {
    seedRegistry(dir, { ext: entry('ext', root), old: entry('old', root), res: entry('res', root), pln: entry('pln', root) });
    writeCheckpoint(dir, 'ext', cpOf(root, { endedBy: 'exit' }));
    writeCheckpoint(dir, 'old', cpOf(root, {}));
    writeCheckpoint(dir, 'res', cpOf(root, { endedBy: null, lastCommandLine: 'claude', resume: { kind: 'claude', command: computedEcho('AUTO', 'RES') } }));
    writeCheckpoint(dir, 'pln', cpOf(root, { endedBy: null, lastCommandLine: computedEcho('RE', 'RAN') }));
  }, { getTerminalAutoResume: () => setting });
  try {
    for (const id of ['ext', 'old']) {
      const r = await h.api('POST', `/terminals/${id}/start`, { auto: true });
      assert.strictEqual(r.status, 409, id);
      assert.strictEqual(r.body.code, 'not_eligible', id);
      assert.strictEqual(h.mgr.hasSession(id), false, `${id} started nothing`);
    }
    setting = 'off';
    const off = await h.api('POST', '/terminals/res/start', { auto: true });
    assert.strictEqual(off.body.code, 'not_eligible', 'setting off');
    assert.strictEqual(h.mgr.hasSession('res'), false);
    setting = 'visible';

    const ok = await h.api('POST', '/terminals/res/start', { auto: true });
    assert.strictEqual(ok.status, 200);
    assert.ok(await waitFor(async () => (await screen(h.mgr, 'res')).includes('AUTORES')), 'the resume command ran');
    const again = await h.api('POST', '/terminals/res/start', { auto: true });
    assert.strictEqual(again.status, 409);
    assert.strictEqual(again.body.code, 'terminal_alive');

    // A plain shell with a last command: just a fresh shell, the command is NOT re-run.
    const plain = await h.api('POST', '/terminals/pln/start', { auto: true });
    assert.strictEqual(plain.status, 200);
    await idle(h.mgr, 'pln');
    await sleep(1500);
    assert.ok(!(await screen(h.mgr, 'pln')).includes('RERAN'), 'lastCommandLine is never re-run');

    // After an auto start the next checkpoint is endedBy null again.
    await h.mgr.flushAllCheckpoints();
    assert.strictEqual(readCheckpoint(h.dir, 'res').endedBy, null);
  } finally {
    await h.close();
  }
});

test('two concurrent starts of one terminal give ONE shell; the second gets 409 terminal_alive', async () => {
  const h = await harness((dir, root) => {
    seedRegistry(dir, { c1: entry('c1', root) });
    writeCheckpoint(dir, 'c1', cpOf(root, { endedBy: null }));
  }, { getTerminalAutoResume: () => 'visible' });
  try {
    // Hold the spawn open: both requests are past every `sessions.has` check before the first shell is registered.
    const spawn = h.mgr._spawn.bind(h.mgr);
    h.mgr._spawn = async (...args) => { await sleep(400); return spawn(...args); };
    const rs = await Promise.all([
      h.api('POST', '/terminals/c1/start', { auto: true }),
      h.api('POST', '/terminals/c1/start', { auto: true }),
    ]);
    assert.deepStrictEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs));
    assert.strictEqual(rs.find((r) => r.status === 409).body.code, 'terminal_alive');
    const { sessions } = await h.mgr._host.request('list', {});
    assert.strictEqual(sessions.filter((x) => x.id === 'c1').length, 1, 'one shell in the host');
  } finally {
    await h.close();
  }
});

test('terminal_auto_resume: default visible; the settings validator rejects an unknown value', () => {
  assert.strictEqual(DEFAULT_SETTINGS.terminal_auto_resume, 'visible');
  assert.ok(!validateSettings({ terminal_auto_resume: 'off' }));
  assert.ok(!validateSettings({ terminal_auto_resume: 'visible' }));
  assert.match(validateSettings({ terminal_auto_resume: 'always' }), /terminal_auto_resume must be one of/);
  assert.match(validateSettings({ terminal_auto_resume: true }), /terminal_auto_resume must be one of/);
});
