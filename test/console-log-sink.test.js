import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SINK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'console-log-sink.js');

function runSink(target, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SINK, target], { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'console-sink-'));
}

test('appends piped lines after existing content, in order', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'console.log');
    fs.writeFileSync(file, 'old line\n');
    const { code } = await runSink(file, 'a\nb\nc\n');
    assert.equal(code, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), 'old line\na\nb\nc\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a 5 MB burst arrives intact', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'console.log');
    const payload = 'x'.repeat(99) + '\n';
    const big = payload.repeat(Math.ceil((5 * 1024 * 1024) / payload.length));
    const { code } = await runSink(file, big);
    assert.equal(code, 0);
    assert.equal(fs.statSync(file).size, Buffer.byteLength(big));
    assert.equal(fs.readFileSync(file, 'utf8'), big);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an unwritable target fails fast with the error on stderr', async () => {
  const dir = tmpDir();
  try {
    const { code, stderr } = await runSink(dir, 'a\n');
    assert.notEqual(code, 0);
    assert.match(stderr, /console-log-sink/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
