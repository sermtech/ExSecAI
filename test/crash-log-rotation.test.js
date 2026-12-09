import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logFatal, CRASH_LOG_MAX_BYTES } from '../scripts/dashboard/server/lib/crash-log.js';

function cleanup(...files) {
  for (const f of files) {
    try { fs.unlinkSync(f); } catch {}
  }
}

test('logFatal rotates the crash log once it would exceed the max size cap', () => {
  const tmp = path.join(os.tmpdir(), `crash-rotation-test-${process.pid}.log`);
  const rotated = `${tmp}.1`;
  cleanup(tmp, rotated);
  process.env.CRASH_LOG_PATH = tmp;
  try {
    // Pre-fill the log past the cap, simulating an unbounded EADDRINUSE crash loop.
    fs.writeFileSync(tmp, 'x'.repeat(CRASH_LOG_MAX_BYTES + 1000));

    logFatal('uncaughtException', new Error('after-rotation'));

    const mainSize = fs.statSync(tmp).size;
    assert.ok(
      mainSize <= CRASH_LOG_MAX_BYTES,
      `expected rotated main log to stay <= ${CRASH_LOG_MAX_BYTES} bytes, got ${mainSize}`
    );
    const mainText = fs.readFileSync(tmp, 'utf8');
    assert.match(mainText, /after-rotation/);
    assert.doesNotMatch(mainText, /^x+/);

    assert.ok(fs.existsSync(rotated), 'expected the old oversized log to be rotated to a .1 file');
    const rotatedSize = fs.statSync(rotated).size;
    assert.ok(
      rotatedSize >= CRASH_LOG_MAX_BYTES,
      `expected the rotated file to retain the old oversized content, got ${rotatedSize} bytes`
    );
  } finally {
    delete process.env.CRASH_LOG_PATH;
    cleanup(tmp, rotated);
  }
});

test('logFatal does not rotate a crash log that is under the max size cap', () => {
  const tmp = path.join(os.tmpdir(), `crash-rotation-test-small-${process.pid}.log`);
  const rotated = `${tmp}.1`;
  cleanup(tmp, rotated);
  process.env.CRASH_LOG_PATH = tmp;
  try {
    logFatal('uncaughtException', new Error('first-record'));
    logFatal('uncaughtException', new Error('second-record'));

    const text = fs.readFileSync(tmp, 'utf8');
    assert.match(text, /first-record/);
    assert.match(text, /second-record/);
    assert.ok(!fs.existsSync(rotated), 'did not expect a .1 rotation file for a small log');
  } finally {
    delete process.env.CRASH_LOG_PATH;
    cleanup(tmp, rotated);
  }
});

test('the crash log stays bounded across many records that individually stay under the cap', () => {
  const tmp = path.join(os.tmpdir(), `crash-rotation-test-many-${process.pid}.log`);
  const rotated = `${tmp}.1`;
  cleanup(tmp, rotated);
  process.env.CRASH_LOG_PATH = tmp;
  try {
    // Simulate the real EADDRINUSE crash loop: thousands of small identical records.
    for (let i = 0; i < 20000; i++) {
      logFatal('uncaughtException', new Error('listen EADDRINUSE 0.0.0.0:3001'));
    }
    const mainSize = fs.statSync(tmp).size;
    assert.ok(
      mainSize <= CRASH_LOG_MAX_BYTES,
      `expected the log to stay capped at ${CRASH_LOG_MAX_BYTES} bytes after many writes, got ${mainSize}`
    );
  } finally {
    delete process.env.CRASH_LOG_PATH;
    cleanup(tmp, rotated);
  }
});
