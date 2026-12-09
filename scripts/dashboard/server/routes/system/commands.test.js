/**
 * Tests for the commands router (managed .bat launchers). A FAKE runner is
 * injected so no real processes are ever spawned -- the tests assert routing,
 * validation, CRUD persistence to commands.json, and that start/stop/restart
 * delegate to the runner.
 *
 * Run with: node scripts/dashboard/server/routes/system/commands.test.js
 * Zero test dependencies -- matches the tts-cache.test.js pattern.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import commandsRouter from './commands.js';

function test(name, fn) {
  return (async () => {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (err) {
      console.error(`FAIL - ${name}`);
      console.error(err && err.stack ? err.stack : err);
      process.exitCode = 1;
    }
  })();
}

// A fake runner matching the interface the route depends on. Records calls and
// tracks state in memory. `running` = dashboard-owned (id -> pid); `ports` =
// externally-listening ports (port -> true) used to exercise adopt-by-port.
function makeFakeRunner({ running: initialRunning = {}, ports = {} } = {}) {
  const running = { ...initialRunning }; // id -> pid
  const calls = [];
  let seq = 0;
  return {
    calls,
    running,
    ports,
    isRunning: (id) => running[id] != null,
    getPid: (id) => (running[id] != null ? running[id] : null),
    isPortUp: async (port) => Boolean(ports[port]),
    computeStatus: async (cmd) => {
      if (running[cmd.id] != null) return { running: true, pid: running[cmd.id], adopted: false };
      if (cmd.port && ports[cmd.port]) return { running: true, pid: null, adopted: true };
      return { running: false, pid: null, adopted: false };
    },
    start: (cmd) => { seq += 1; running[cmd.id] = 1000 + seq; calls.push(['start', cmd.id]); return running[cmd.id]; },
    stop: (cmd) => { const id = typeof cmd === 'string' ? cmd : cmd.id; delete running[id]; if (cmd && cmd.port) delete ports[cmd.port]; calls.push(['stop', id]); },
    restart: async (cmd) => { seq += 1; if (cmd.port) delete ports[cmd.port]; running[cmd.id] = 2000 + seq; calls.push(['restart', cmd.id]); return running[cmd.id]; },
  };
}

function makeConfigDir(seedCommands = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commands-test-'));
  // A real .bat on disk so create/update existence checks can pass.
  const batPath = path.join(dir, 'demo.bat');
  fs.writeFileSync(batPath, '@echo off\r\necho hi\r\n', 'utf8');
  const seeded = seedCommands.map(c => (c.bat === '__DEMO__' ? { ...c, bat: batPath } : c));
  fs.writeFileSync(path.join(dir, 'commands.json'), JSON.stringify(seeded, null, 2), 'utf8');
  return { dir, batPath };
}

function startApp(configDir, runner) {
  const app = express();
  app.use(express.json());
  app.use('/api/commands', commandsRouter(configDir, { runner }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

const closeServer = (server) => new Promise((resolve) => server.close(resolve));

async function req(method, url, body) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, text };
}

function readCommands(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'commands.json'), 'utf8'));
}

const SEED = [{ id: 'demo', name: 'Demo', bat: '__DEMO__' }];

await test('GET / returns commands with live running status from the runner', async () => {
  const { dir } = makeConfigDir(SEED);
  const runner = makeFakeRunner({ running: { demo: 4242 } });
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('GET', `${baseUrl}/api/commands/`);
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].id, 'demo');
    assert.equal(res.body[0].running, true);
    assert.equal(res.body[0].pid, 4242);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /:id/start delegates to runner.start and returns the pid', async () => {
  const { dir } = makeConfigDir(SEED);
  const runner = makeFakeRunner();
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('POST', `${baseUrl}/api/commands/demo/start`);
    assert.equal(res.status, 200);
    assert.ok(res.body.pid > 0);
    assert.deepEqual(runner.calls, [['start', 'demo']]);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('GET / marks a port-only (externally-started) command as adopted', async () => {
  const { dir } = makeConfigDir([{ id: 'demo', name: 'Demo', bat: '__DEMO__', port: 9876 }]);
  const runner = makeFakeRunner({ ports: { 9876: true } });
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('GET', `${baseUrl}/api/commands/`);
    assert.equal(res.status, 200);
    assert.equal(res.body[0].running, true);
    assert.equal(res.body[0].adopted, true);
    assert.equal(res.body[0].pid, null);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /:id/stop stops an adopted (externally-started) command via its port owner', async () => {
  const { dir } = makeConfigDir([{ id: 'demo', name: 'Demo', bat: '__DEMO__', port: 9876 }]);
  const runner = makeFakeRunner({ ports: { 9876: true } });
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('POST', `${baseUrl}/api/commands/demo/stop`);
    assert.equal(res.status, 200);
    assert.deepEqual(runner.calls, [['stop', 'demo']]);
    const list = await req('GET', `${baseUrl}/api/commands/`);
    assert.equal(list.body[0].running, false); // port owner cleared
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /:id/restart restarts an adopted (externally-started) command', async () => {
  const { dir } = makeConfigDir([{ id: 'demo', name: 'Demo', bat: '__DEMO__', port: 9876 }]);
  const runner = makeFakeRunner({ ports: { 9876: true } });
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('POST', `${baseUrl}/api/commands/demo/restart`);
    assert.equal(res.status, 200);
    assert.ok(res.body.pid > 0);
    assert.deepEqual(runner.calls, [['restart', 'demo']]);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('GET / does not 500 when a persisted port is malformed (real runner)', async () => {
  const { dir } = makeConfigDir([{ id: 'bad', name: 'Bad', bat: '__DEMO__', port: 'not-a-number' }]);
  const app = express();
  app.use(express.json());
  app.use('/api/commands', commandsRouter(dir)); // real CommandRunner, no injection
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await req('GET', `${baseUrl}/api/commands/`);
    assert.equal(res.status, 200);
    assert.equal(res.body[0].running, false);
    assert.equal(res.body[0].adopted, false);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /:id/start returns 404 for an unknown command', async () => {
  const { dir } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/nope/start`);
    assert.equal(res.status, 404);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /:id/restart delegates to runner.restart', async () => {
  const { dir } = makeConfigDir(SEED);
  const runner = makeFakeRunner({ running: { demo: 111 } });
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('POST', `${baseUrl}/api/commands/demo/restart`);
    assert.equal(res.status, 200);
    assert.ok(res.body.pid > 0);
    assert.deepEqual(runner.calls, [['restart', 'demo']]);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST /:id/stop delegates to runner.stop', async () => {
  const { dir } = makeConfigDir(SEED);
  const runner = makeFakeRunner({ running: { demo: 999 } });
  const { server, baseUrl } = await startApp(dir, runner);
  try {
    const res = await req('POST', `${baseUrl}/api/commands/demo/stop`);
    assert.equal(res.status, 200);
    assert.equal(runner.isRunning('demo'), false);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / rejects a definition with neither bat nor command (400)', async () => {
  const { dir } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { name: 'Bad' });
    assert.equal(res.status, 400);
    assert.equal(readCommands(dir).length, 1); // nothing added
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / rejects non-array args (400)', async () => {
  const { dir } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { name: 'Bad', command: 'node', args: 'x.js' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /args/i);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / rejects a bat path that does not exist (400)', async () => {
  const { dir } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { name: 'Ghost', bat: 'C:\\nope\\missing.bat' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /not found|exist/i);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / creates a valid command and persists it (auto-derives id from name)', async () => {
  const { dir, batPath } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { name: 'My Server', bat: batPath });
    assert.equal(res.status, 201);
    assert.ok(res.body.id, 'response has an id');
    const all = readCommands(dir);
    assert.equal(all.length, 2);
    assert.ok(all.some(c => c.name === 'My Server'));
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / persists autoStart:true and it round-trips', async () => {
  const { dir, batPath } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { name: 'Auto App', bat: batPath, autoStart: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.autoStart, true);
    const saved = readCommands(dir).find(c => c.name === 'Auto App');
    assert.equal(saved.autoStart, true);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('PUT /:id can turn autoStart off (false persists)', async () => {
  const { dir, batPath } = makeConfigDir([{ id: 'demo', name: 'Demo', bat: '__DEMO__', autoStart: true }]);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('PUT', `${baseUrl}/api/commands/demo`, { name: 'Demo', bat: batPath, autoStart: false });
    assert.equal(res.status, 200);
    assert.equal(readCommands(dir).find(c => c.id === 'demo').autoStart, false);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / rejects a non-boolean autoStart (400)', async () => {
  const { dir, batPath } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { name: 'Bad', bat: batPath, autoStart: 'yes' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /autoStart/i);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('POST / rejects a duplicate id (409)', async () => {
  const { dir, batPath } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('POST', `${baseUrl}/api/commands/`, { id: 'demo', name: 'Dupe', bat: batPath });
    assert.equal(res.status, 409);
    assert.equal(readCommands(dir).length, 1);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('PUT /:id updates and persists', async () => {
  const { dir, batPath } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('PUT', `${baseUrl}/api/commands/demo`, { name: 'Renamed', bat: batPath });
    assert.equal(res.status, 200);
    const all = readCommands(dir);
    assert.equal(all.find(c => c.id === 'demo').name, 'Renamed');
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('DELETE /:id is blocked (409) while the command is running', async () => {
  const { dir } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner({ running: { demo: 5 } }));
  try {
    const res = await req('DELETE', `${baseUrl}/api/commands/demo`);
    assert.equal(res.status, 409);
    assert.equal(readCommands(dir).length, 1);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('DELETE /:id removes a stopped command', async () => {
  const { dir } = makeConfigDir(SEED);
  const { server, baseUrl } = await startApp(dir, makeFakeRunner());
  try {
    const res = await req('DELETE', `${baseUrl}/api/commands/demo`);
    assert.equal(res.status, 200);
    assert.equal(readCommands(dir).length, 0);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
