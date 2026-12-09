import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fetch-models.mjs');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const GOOD_A = Buffer.from('fixture model A bytes');
const GOOD_B = Buffer.from('fixture model B, a different length');
const SERVED = { '/a.bin': GOOD_A, '/b.bin': GOOD_B, '/tampered.bin': Buffer.from('xxxxxxxxxxxxxxxxxxxxx') };

function run(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function withEnv(fn) {
  const server = http.createServer((req, res) => {
    const body = SERVED[req.url];
    if (!body) { res.statusCode = 404; res.end('no'); return; }
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-models-'));
  try { return await fn({ base, dir }); } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const writeLock = (dir, entries) => {
  const file = path.join(dir, 'lock.json');
  fs.writeFileSync(file, JSON.stringify(entries));
  return file;
};

test('downloads missing files, verifies them, and a second run changes nothing', async () => {
  await withEnv(async ({ base, dir }) => {
    const lock = writeLock(dir, [
      { path: 'm/a.bin', url: `${base}/a.bin`, sha256: sha(GOOD_A), bytes: GOOD_A.length },
      { path: 'deep/er/b.bin', url: `${base}/b.bin`, sha256: sha(GOOD_B), bytes: GOOD_B.length },
    ]);
    const first = await run([`--lock=${lock}`, `--root=${dir}`]);
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'm/a.bin')), GOOD_A);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'deep/er/b.bin')), GOOD_B);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'm')), ['a.bin'], 'no temp file left behind');
    const check = await run(['--check', `--lock=${lock}`, `--root=${dir}`]);
    assert.equal(check.code, 0, check.stderr);
  });
});

test('replaces a file that has the wrong content', async () => {
  await withEnv(async ({ base, dir }) => {
    const lock = writeLock(dir, [{ path: 'a.bin', url: `${base}/a.bin`, sha256: sha(GOOD_A), bytes: GOOD_A.length }]);
    fs.writeFileSync(path.join(dir, 'a.bin'), 'corrupt');
    const r = await run([`--lock=${lock}`, `--root=${dir}`]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'a.bin')), GOOD_A);
  });
});

test('refuses a download whose hash does not match and leaves no file in place', async () => {
  await withEnv(async ({ base, dir }) => {
    const lock = writeLock(dir, [{ path: 'm/t.bin', url: `${base}/tampered.bin`, sha256: sha(GOOD_A), bytes: SERVED['/tampered.bin'].length }]);
    const r = await run([`--lock=${lock}`, `--root=${dir}`]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /sha256 mismatch/);
    assert.match(r.stderr, /m\/t\.bin/);
    const left = fs.existsSync(path.join(dir, 'm')) ? fs.readdirSync(path.join(dir, 'm')) : [];
    assert.deepEqual(left, [], 'nothing at the target path or as a temp file');
  });
});

test('refuses a wrong size and a 404', async () => {
  await withEnv(async ({ base, dir }) => {
    const sizeLock = writeLock(dir, [{ path: 'a.bin', url: `${base}/a.bin`, sha256: sha(GOOD_A), bytes: GOOD_A.length + 1 }]);
    const s = await run([`--lock=${sizeLock}`, `--root=${dir}`]);
    assert.equal(s.code, 1);
    assert.match(s.stderr, /size mismatch/);
    const missLock = writeLock(dir, [{ path: 'n.bin', url: `${base}/nope.bin`, sha256: sha(GOOD_A), bytes: 1 }]);
    const m = await run([`--lock=${missLock}`, `--root=${dir}`]);
    assert.equal(m.code, 1);
    assert.match(m.stderr, /HTTP 404/);
    assert.equal(fs.existsSync(path.join(dir, 'a.bin')), false);
    assert.equal(fs.existsSync(path.join(dir, 'n.bin')), false);
  });
});

test('--check exits 1 for a missing or wrong file without downloading, 0 when all are right', async () => {
  await withEnv(async ({ base, dir }) => {
    const lock = writeLock(dir, [{ path: 'a.bin', url: `${base}/a.bin`, sha256: sha(GOOD_A), bytes: GOOD_A.length }]);
    const missing = await run(['--check', `--lock=${lock}`, `--root=${dir}`]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /a\.bin/);
    assert.equal(fs.existsSync(path.join(dir, 'a.bin')), false, '--check must not download');
    fs.writeFileSync(path.join(dir, 'a.bin'), 'wrong');
    assert.equal((await run(['--check', `--lock=${lock}`, `--root=${dir}`])).code, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'a.bin'), 'utf8'), 'wrong', '--check must not rewrite');
    fs.writeFileSync(path.join(dir, 'a.bin'), GOOD_A);
    assert.equal((await run(['--check', `--lock=${lock}`, `--root=${dir}`])).code, 0);
  });
});

test('a bad argument is a usage error on stderr with exit 2', async () => {
  const r = await run(['--nope']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /usage:/i);
  assert.equal(r.stdout, '');
});

test('the shipped lock file is well formed', async () => {
  const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(SCRIPT), '..', 'install', 'models.lock.json'), 'utf8'));
  assert.ok(lock.length > 0);
  for (const e of lock) {
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
    assert.match(e.url, /^https:\/\//);
    assert.ok(e.license && e.source_page && e.bytes > 0, e.path);
  }
});
