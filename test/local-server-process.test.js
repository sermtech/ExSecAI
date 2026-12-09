// LocalServerProcess: the generic supervisor for "a local exe that serves HTTP on
// loopback" (layer L2). Fake seams drive every failure path; the last test spawns
// a REAL child through the REAL Windows seams (netstat, tasklist), because an
// instrument nobody has watched work is not evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { LocalServerProcess } from '../scripts/dashboard/server/lib/tts/local-server-process.js';
import { realServerSeams } from '../scripts/dashboard/server/lib/tts/local-server-seams.js';
import { TtsError } from '../scripts/core/tts-engines.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function fakeSeams(over = {}) {
  const log = [];
  let nextPid = 100;
  const pidFiles = new Map();
  const children = [];
  const seams = {
    log, pidFiles, children,
    spawn(command, args) {
      const child = Object.assign(new EventEmitter(), { pid: ++nextPid });
      children.push(child);
      log.push(`spawn ${command} ${args.join(' ')}`);
      return child;
    },
    async findFreePort() { return 5000 + children.length; },
    async probe() { return true; },
    async listeningPid() { return children.at(-1).pid; },
    async applyQos(pid) { log.push(`qos ${pid}`); return true; },
    async writePidFile(file, pid) { pidFiles.set(file, pid); },
    async readPidFile(file) { return pidFiles.get(file) ?? null; },
    async removePidFile(file) { pidFiles.delete(file); },
    async isOurExe(pid) { return pid < 1000; },
    killPid(pid) {
      log.push(`kill ${pid}`);
      const c = children.find((x) => x.pid === pid);
      if (c) setImmediate(() => c.emit('exit', 1, null));
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    ...over,
  };
  return seams;
}

const spec = (over = {}) => ({
  name: 'pocket-english', command: 'C:/x/pocket-tts.exe', args: (port) => ['serve', '--port', String(port)],
  pidFile: 'P', startTimeoutMs: 200, ...over,
});

test('ensure() starts once, coalesces concurrent callers, writes the pid file, applies QoS', async () => {
  const seams = fakeSeams();
  const p = new LocalServerProcess(spec(), seams);
  const [a, b] = await Promise.all([p.ensure(), p.ensure()]);
  assert.equal(a, 'http://127.0.0.1:5000');
  assert.equal(b, a);
  assert.equal(seams.children.length, 1, 'one spawn for two callers');
  assert.equal(seams.pidFiles.get('P'), seams.children[0].pid);
  assert.ok(seams.log.includes(`qos ${seams.children[0].pid}`));
  assert.equal(await p.ensure(), a, 'a healthy server is reused');
  assert.equal(seams.children.length, 1);
});

test('a port answered by ANOTHER process is refused, naming both pids, and ours is killed', async () => {
  const seams = fakeSeams({ async listeningPid() { return 777; } });
  const p = new LocalServerProcess(spec(), seams);
  await assert.rejects(p.ensure(), (e) => e instanceof TtsError && e.code === 'ENGINE_CRASHED'
    && /777/.test(e.message) && /101/.test(e.message));
  assert.ok(seams.log.includes('kill 101'));
});

test('a child that exits before it is healthy fails the start', async () => {
  const seams = fakeSeams({
    async probe() { return false; },
    spawn(command, args) {
      const child = Object.assign(new EventEmitter(), { pid: 200 });
      setTimeout(() => child.emit('exit', 3, null), 5);
      return child;
    },
  });
  await assert.rejects(new LocalServerProcess(spec(), seams).ensure(), (e) => e.code === 'ENGINE_CRASHED' && /exited/.test(e.message));
});

test('a server that never answers its health check times out and is killed', async () => {
  const seams = fakeSeams({ async probe() { return false; } });
  await assert.rejects(new LocalServerProcess(spec({ startTimeoutMs: 50 }), seams).ensure(), /did not answer/);
  assert.ok(seams.log.some((l) => l.startsWith('kill')));
});

test('a server that dies after start is replaced on the next ensure()', async () => {
  const seams = fakeSeams();
  const p = new LocalServerProcess(spec(), seams);
  await p.ensure();
  seams.children[0].emit('exit', 1, null);
  await p.ensure();
  assert.equal(seams.children.length, 2);
});

test('a crash loop trips the breaker: no more spawns, a named error', async () => {
  const seams = fakeSeams();
  const p = new LocalServerProcess(spec({ maxStarts: 3, startWindowMs: 60_000 }), seams);
  for (let i = 0; i < 3; i++) {
    await p.ensure();
    seams.children.at(-1).emit('exit', 1, null);
  }
  await assert.rejects(p.ensure(), (e) => e.code === 'ENGINE_CRASHED' && /3 times/.test(e.message));
  assert.equal(seams.children.length, 3, 'the breaker spawns nothing');
});

test('kill() stops the child by pid and removes the pid file', async () => {
  const seams = fakeSeams();
  const p = new LocalServerProcess(spec(), seams);
  await p.ensure();
  await p.kill('test');
  assert.ok(seams.log.includes('kill 101'));
  assert.equal(seams.pidFiles.has('P'), false);
});

test('reapStale() kills a survivor from the pid file only if it is still our exe', async () => {
  const ours = fakeSeams();
  ours.pidFiles.set('P', 555);
  await new LocalServerProcess(spec(), ours).reapStale();
  assert.ok(ours.log.includes('kill 555'));
  assert.equal(ours.pidFiles.has('P'), false);

  const foreign = fakeSeams();
  foreign.pidFiles.set('P', 5555); // pid reused by an unrelated program
  await new LocalServerProcess(spec(), foreign).reapStale();
  assert.ok(!foreign.log.some((l) => l.startsWith('kill')), 'a reused pid is left alone');
  assert.equal(foreign.pidFiles.has('P'), false);
});

test('REAL seams: spawns a real loopback server, verifies the owner via netstat, kills it', { skip: process.platform !== 'win32' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lsp-'));
  const p = new LocalServerProcess({
    name: 'fake-pocket', command: process.execPath,
    args: (port) => [path.join(HERE, 'fixtures', 'fake-pocket-server.mjs'), `--port=${port}`],
    pidFile: path.join(dir, 'fake.pid'), logFile: path.join(dir, 'fake.log'), startTimeoutMs: 20_000,
  }, realServerSeams({ applyQos: async () => true }));
  try {
    const url = await p.ensure();
    const res = await fetch(`${url}/`);
    assert.equal(res.status, 200);
    const pid = Number(await fs.readFile(path.join(dir, 'fake.pid'), 'utf8'));
    assert.equal(await realServerSeams().listeningPid(Number(new URL(url).port)), pid, 'netstat names our child');
    assert.equal(await realServerSeams().isOurExe(pid, process.execPath), true, 'tasklist names our exe');
    await p.kill('test');
    await assert.rejects(fetch(`${url}/`, { signal: AbortSignal.timeout(3000) }));
  } finally {
    await p.kill('cleanup');
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---- found by the independent review, 2026-10-30 ---------------------------

test('a spawn that fails ("error", e.g. the exe was replaced or quarantined) is ENGINE_CRASHED, not an uncaught throw', async () => {
  const seams = fakeSeams({
    async probe() { return false; },
    spawn() {
      const child = Object.assign(new EventEmitter(), { pid: undefined });
      setImmediate(() => child.emit('error', Object.assign(new Error('spawn EBUSY'), { code: 'EBUSY' })));
      return child;
    },
  });
  await assert.rejects(new LocalServerProcess(spec(), seams).ensure(), (e) => e.code === 'ENGINE_CRASHED' && /EBUSY/.test(e.message));
});

test('a kill during start (after health, before the owner check) never hands out a dead URL', async () => {
  let p;
  const seams = fakeSeams({ async listeningPid() { await p.kill('released mid-start'); return 101; } });
  p = new LocalServerProcess(spec(), seams);
  await assert.rejects(p.ensure(), (e) => e.code === 'ENGINE_CRASHED' && /stopped while starting/.test(e.message));
});

test('reapStale does not delete a pid file rewritten by a server started meanwhile', async () => {
  const seams = fakeSeams();
  seams.pidFiles.set('P', 555);
  const realKill = seams.killPid;
  seams.killPid = (pid) => { realKill(pid); seams.pidFiles.set('P', 777); }; // a new server wrote its pid
  await new LocalServerProcess(spec(), seams).reapStale();
  assert.equal(seams.pidFiles.get('P'), 777);
});

test('the breaker says when it will try again', async () => {
  const seams = fakeSeams();
  const p = new LocalServerProcess(spec({ maxStarts: 1, startWindowMs: 60_000 }), seams);
  await p.ensure();
  seams.children[0].emit('exit', 1, null);
  await assert.rejects(p.ensure(), /60s/);
  await assert.rejects(p.ensure(), (e) => !/until it is released/.test(e.message));
});
