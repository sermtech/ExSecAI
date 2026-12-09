/**
 * Unit tests for the PURE parts of command-runner: validateCommandDef and
 * resolveLaunch. No processes are spawned here -- the spawn/kill machinery is
 * exercised only via live smoke (cannot unit-test launching real trading bots).
 *
 * Run with: node scripts/dashboard/server/lib/command-runner.test.js
 * Zero test dependencies -- matches the tts-cache.test.js pattern.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { validateCommandDef, resolveLaunch, parsePidFile, CommandRunner } from './command-runner.js';

function listenOnEphemeral() {
  const srv = net.createServer();
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}
const closeServer = (srv) => new Promise((r) => srv.close(r));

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

// ---- validateCommandDef -------------------------------------------------

await test('validateCommandDef: null for a valid bat definition', () => {
  const err = validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a\\run.bat' });
  assert.equal(err, null);
});

await test('validateCommandDef: null for a valid generic command', () => {
  const err = validateCommandDef({ id: 'x', name: 'X', command: 'node', args: ['a.js'] });
  assert.equal(err, null);
});

await test('validateCommandDef: rejects missing name', () => {
  const err = validateCommandDef({ id: 'x', bat: 'C:\\a\\run.bat' });
  assert.match(err, /name/i);
});

await test('validateCommandDef: rejects missing id', () => {
  const err = validateCommandDef({ name: 'X', bat: 'C:\\a\\run.bat' });
  assert.match(err, /id/i);
});

await test('validateCommandDef: rejects neither bat nor command', () => {
  const err = validateCommandDef({ id: 'x', name: 'X' });
  assert.match(err, /bat.*command|command.*bat/i);
});

await test('validateCommandDef: rejects non-array args', () => {
  const err = validateCommandDef({ id: 'x', name: 'X', command: 'node', args: 'a.js' });
  assert.match(err, /args/i);
});

await test('validateCommandDef: rejects non-string bat', () => {
  const err = validateCommandDef({ id: 'x', name: 'X', bat: 42 });
  assert.match(err, /bat/i);
});

await test('validateCommandDef: rejects a bat path with shell metacharacters', () => {
  const err = validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a\\run.bat & calc.exe' });
  assert.match(err, /disallowed|bat/i);
});

await test('validateCommandDef: accepts a valid port', () => {
  assert.equal(validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a.bat', port: 8077 }), null);
});

await test('validateCommandDef: rejects an out-of-range or non-numeric port', () => {
  assert.match(validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a.bat', port: 99999 }), /port/i);
  assert.match(validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a.bat', port: 'abc' }), /port/i);
});

await test('validateCommandDef: accepts a boolean autoStart', () => {
  assert.equal(validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a.bat', autoStart: true }), null);
  assert.equal(validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a.bat', autoStart: false }), null);
});

await test('validateCommandDef: rejects a non-boolean autoStart', () => {
  assert.match(validateCommandDef({ id: 'x', name: 'X', bat: 'C:\\a.bat', autoStart: 'yes' }), /autoStart/i);
});

// ---- isPortUp / computeStatus (adopt-by-port) ---------------------------

await test('isPortUp: true for a listening port, false once closed', async () => {
  const runner = new CommandRunner(os.tmpdir());
  const { srv, port } = await listenOnEphemeral();
  assert.equal(await runner.isPortUp(port), true);
  await closeServer(srv);
  assert.equal(await runner.isPortUp(port), false);
});

await test('isPortUp: returns false for a malformed port without throwing', async () => {
  const runner = new CommandRunner(os.tmpdir());
  assert.equal(await runner.isPortUp('not-a-number'), false);
  assert.equal(await runner.isPortUp(0), false);
  assert.equal(await runner.isPortUp(99999), false);
  assert.equal(await runner.isPortUp(undefined), false);
});

await test('pidsOnPort: returns the listening owner pid; empty when closed or invalid', async () => {
  const runner = new CommandRunner(os.tmpdir());
  const { srv, port } = await listenOnEphemeral();
  try {
    const pids = runner.pidsOnPort(port);
    assert.ok(pids.includes(process.pid), `owner pid ${process.pid} present in ${JSON.stringify(pids)}`);
  } finally {
    await closeServer(srv);
  }
  assert.deepEqual(runner.pidsOnPort(port), []);   // no longer listening
  assert.deepEqual(runner.pidsOnPort('bad'), []);  // malformed -> []
});

await test('computeStatus: adopted when the port is up and there is no pidfile', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-adopt-'));
  const runner = new CommandRunner(dir);
  const { srv, port } = await listenOnEphemeral();
  try {
    const s = await runner.computeStatus({ id: 'x', name: 'X', bat: 'C:\\a.bat', port });
    assert.equal(s.running, true);
    assert.equal(s.adopted, true);
    assert.equal(s.pid, null);
  } finally {
    await closeServer(srv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('start(): captures grandchild (node) output to the logfile [real spawn]', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-cap-'));
  const batPath = path.join(dir, 'app.bat');
  // Grandchild = node launched by the bat -- the exact case detached spawn lost.
  fs.writeFileSync(batPath, '@echo off\r\nnode -e "console.log(\'GC_OUT\'); console.error(\'GC_ERR\')"\r\n', 'utf8');
  const runner = new CommandRunner(dir);
  const id = 'cap';
  try {
    await runner.start({ id, name: 'Cap', bat: batPath });
    const logPath = path.join(dir, '.command-logs', `${id}.log`);
    let log = '';
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try { log = fs.readFileSync(logPath, 'utf8'); } catch { /* not written yet */ }
      if (log.includes('GC_OUT') && log.includes('GC_ERR')) break;
    }
    assert.ok(log.includes('GC_OUT'), 'grandchild stdout captured');
    assert.ok(log.includes('GC_ERR'), 'grandchild stderr captured');
  } finally {
    runner.stop(id);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test('computeStatus: not running when no pidfile and no port configured', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-adopt-'));
  const runner = new CommandRunner(dir);
  const s = await runner.computeStatus({ id: 'x', name: 'X', bat: 'C:\\a.bat' });
  assert.equal(s.running, false);
  assert.equal(s.adopted, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- parsePidFile -------------------------------------------------------

await test('parsePidFile: parses the JSON record form', () => {
  assert.deepEqual(parsePidFile('{"pid":1234,"startedAt":"999"}'), { pid: 1234, startedAt: '999' });
});

await test('parsePidFile: JSON without startedAt yields startedAt null', () => {
  assert.deepEqual(parsePidFile('{"pid":1234}'), { pid: 1234, startedAt: null });
});

await test('parsePidFile: tolerates a bare integer (legacy) as startedAt null', () => {
  assert.deepEqual(parsePidFile('4321'), { pid: 4321, startedAt: null });
});

await test('parsePidFile: returns null for empty or garbage input', () => {
  assert.equal(parsePidFile(''), null);
  assert.equal(parsePidFile('   '), null);
  assert.equal(parsePidFile('not-a-pid'), null);
});

// ---- resolveLaunch ------------------------------------------------------

await test('resolveLaunch: bat launches via cmd /c with cwd = bat dir', () => {
  const { file, args, cwd } = resolveLaunch({ id: 'x', name: 'X', bat: 'C:\\proj\\sub\\run.bat' });
  assert.match(file, /cmd(\.exe)?$/i);
  assert.deepEqual(args, ['/c', 'C:\\proj\\sub\\run.bat']);
  assert.equal(cwd, path.dirname('C:\\proj\\sub\\run.bat'));
});

await test('resolveLaunch: explicit cwd overrides the bat dir', () => {
  const { cwd } = resolveLaunch({ id: 'x', name: 'X', bat: 'C:\\proj\\run.bat', cwd: 'D:\\work' });
  assert.equal(cwd, 'D:\\work');
});

await test('resolveLaunch: generic command passes file + args through', () => {
  const { file, args, cwd } = resolveLaunch({ id: 'x', name: 'X', command: 'node', args: ['server.js'], cwd: 'D:\\app' });
  assert.equal(file, 'node');
  assert.deepEqual(args, ['server.js']);
  assert.equal(cwd, 'D:\\app');
});

await test('resolveLaunch: generic command defaults args to []', () => {
  const { args } = resolveLaunch({ id: 'x', name: 'X', command: 'llama-swap' });
  assert.deepEqual(args, []);
});
