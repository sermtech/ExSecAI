import { test } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

/** Boots the real server entry in a child with a throwaway data root and free ports. */
async function boot(env, { waitMs }) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-boot-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['scripts/dashboard/server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HTTPS_PORT: String(await freePort()), DASHBOARD_PASS: '', EXSECAI_ALLOW_OPEN_NETWORK: '', HOST: '', HTTP_HOST: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exit = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  let timer;
  const code = await Promise.race([exit, new Promise((r) => { timer = setTimeout(() => r('running'), waitMs); })]);
  clearTimeout(timer);
  if (code === 'running') { child.kill(); await exit; }
  return { code, output, dataRoot };
}

test('a non-loopback bind with no password exits non-zero before any boot side effect', { timeout: 120000 }, async () => {
  const r = await boot({ HOST: '0.0.0.0' }, { waitMs: 100000 });
  assert.ok(typeof r.code === 'number' && r.code !== 0, 'exit code ' + r.code + '\n' + r.output.slice(-1500));
  assert.match(r.output, /Refusing to listen on 0\.0\.0\.0/);
  // The memory index (a child process and a .index/ store beside MEMORY/) is the first
  // side effect index.js used to start; a refused boot must not have reached it.
  assert.strictEqual(fs.existsSync(path.join(r.dataRoot, '.index')), false, 'memory index store was created before the refusal');
  assert.doesNotMatch(r.output, /\[Server\]|Terminal|STT|Memory index/i);
  const cfg = path.join(r.dataRoot, 'CONFIG');
  const tokens = fs.existsSync(cfg) ? fs.readdirSync(cfg).filter((f) => /token/i.test(f)) : [];
  assert.deepStrictEqual(tokens, [], 'local token written for a refused boot');
});

// ---- the running server: guard, auth and local token wired in the real index.js ----

const LIVE = [];

/** Kill the child and its process tree by PID. */
function killTree(child) {
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* already gone */ }
}

/** Last resort: a detached helper (terminal host) that outlived its tree and names a throwaway data root. One slow WMI scan, run once. */
function sweepLeftovers(dataRoots) {
  const names = dataRoots.map((r) => path.basename(r));
  if (!names.length) return [];
  const ps = "$n = @(" + names.map((n) => "'" + n + "'").join(',') + "); "
    + "Get-CimInstance Win32_Process | Where-Object { $c = $_.CommandLine; $c -and $_.ProcessId -ne " + process.pid + " -and $_.ProcessId -ne $PID -and ($n | Where-Object { $c -like ('*' + $_ + '*') }) } | ForEach-Object { (\"{0} {1}\" -f $_.ProcessId, $_.CommandLine.Substring(0, [Math]::Min(120, $_.CommandLine.Length))); Stop-Process -Id $_.ProcessId -Force }";
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  return out.split(/\r?\n/).filter(Boolean);
}

function startServer(env = {}, { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-boot-')), port } = {}) {
  return (async () => {
    port = port || await freePort();
    const child = spawn(process.execPath, ['scripts/dashboard/server/index.js'], {
      cwd: ROOT,
      env: { ...process.env, EXSECAI_DATA_DIR: dataRoot, PORT: String(port), HTTPS_PORT: String(await freePort()), DASHBOARD_PASS: '', EXSECAI_ALLOW_OPEN_NETWORK: '', EXSECAI_ALLOWED_HOSTS: '', HOST: '', HTTP_HOST: '', SSL_KEY_PATH: '', SSL_CERT_PATH: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    const exit = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    const server = { child, port, dataRoot, exit, output: () => output, stop: () => killTree(child) };
    LIVE.push(server);
    return server;
  })();
}

const tokenFile = (root) => path.join(root, 'CONFIG', '.local-token');

/** Resolves once the server answers HTTP on its port and has written its token; rejects if it exits first. */
async function ready(s, timeoutMs = 90000) {
  const end = Date.now() + timeoutMs;
  let exited = null;
  s.exit.then((c) => { exited = c; });
  while (Date.now() < end) {
    if (exited !== null) throw new Error('server exited ' + exited + '\n' + s.output().slice(-1500));
    const up = await new Promise((r) => { const c = net.connect(s.port, '127.0.0.1', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });
    if (up && fs.existsSync(tokenFile(s.dataRoot))) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('server not ready\n' + s.output().slice(-1500));
}

function req(s, { method = 'GET', path: p = '/api/status', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, method, path: p, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject);
    r.end();
  });
}

function wsStatus(s, headers = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + s.port + '/ws/terminal', { headers });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (r, res) => resolve(res.statusCode));
    ws.on('error', () => {});
  });
}

test.after(() => {
  for (const s of LIVE) s.stop();
  const left = sweepLeftovers(LIVE.map((s) => s.dataRoot));
  if (left.length) console.error('boot test killed leftover pids: ' + left.join(','));
});

test('a second start on a busy port dies without touching the running instance token', { timeout: 120000 }, async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-boot-'));
  fs.mkdirSync(path.join(dataRoot, 'CONFIG'));
  fs.writeFileSync(tokenFile(dataRoot), 'running-instance-token\n');
  const port = await freePort();
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(port, '127.0.0.1', r));
  const s = await startServer({}, { dataRoot, port });
  try {
    let timer;
    const code = await Promise.race([s.exit, new Promise((r) => { timer = setTimeout(() => r('running'), 100000); })]);
    clearTimeout(timer);
    assert.ok(typeof code === 'number' && code !== 0, 'exit code ' + code + '\n' + s.output().slice(-1500));
    assert.match(s.output(), /EADDRINUSE/);
    assert.strictEqual(fs.readFileSync(tokenFile(dataRoot), 'utf8'), 'running-instance-token\n', 'a failed listen overwrote the token');
  } finally { blocker.close(); s.stop(); }
});

test('no password: a cross-origin POST and a Host of 127.evil.example get 403, a plain request 200', { timeout: 120000 }, async () => {
  const s = await startServer();
  try {
    await ready(s);
    assert.strictEqual(await req(s), 200);
    assert.strictEqual(await req(s, { method: 'POST', headers: { Origin: 'http://evil.example' } }), 403);
    assert.strictEqual(await req(s, { headers: { Host: '127.evil.example:' + s.port } }), 403);
    assert.strictEqual(await req(s, { headers: { Host: 'evil.example:' + s.port } }), 403);
    assert.strictEqual(await wsStatus(s, { Origin: 'http://evil.example' }), 403);
  } finally { s.stop(); }
});

test('with DASHBOARD_PASS: no creds 401, Basic 200, the data root local token 200, a wrong token 401, a WebSocket without creds refused', { timeout: 120000 }, async () => {
  const s = await startServer({ DASHBOARD_PASS: 'pw-boot-test' });
  try {
    await ready(s);
    const token = fs.readFileSync(tokenFile(s.dataRoot), 'utf8').trim();
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.strictEqual(await req(s), 401);
    assert.strictEqual(await req(s, { headers: { Authorization: 'Basic ' + Buffer.from('admin:pw-boot-test').toString('base64') } }), 200);
    assert.strictEqual(await req(s, { headers: { Authorization: 'Basic ' + Buffer.from('admin:wrong').toString('base64') } }), 401);
    assert.strictEqual(await req(s, { headers: { 'x-exsecai-local-token': token } }), 200);
    assert.strictEqual(await req(s, { headers: { 'x-exsecai-local-token': '0'.repeat(64) } }), 401);
    assert.strictEqual(await req(s, { method: 'POST', headers: { Origin: 'http://evil.example', 'x-exsecai-local-token': token } }), 403);
    assert.strictEqual(await wsStatus(s), 401);
    assert.strictEqual(await wsStatus(s, { 'x-exsecai-local-token': '0'.repeat(64) }), 401);
  } finally { s.stop(); }
});
