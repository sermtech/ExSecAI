import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logFatal } from '../scripts/dashboard/server/lib/crash-log.js';

test('logFatal appends kind, message, stack and memory to the crash log', () => {
  const tmp = path.join(os.tmpdir(), `crash-test-${process.pid}.log`);
  try { fs.unlinkSync(tmp); } catch {}
  process.env.CRASH_LOG_PATH = tmp;
  try {
    logFatal('uncaughtException', new Error('boom-xyz'));
    const text = fs.readFileSync(tmp, 'utf8');
    assert.match(text, /\[uncaughtException\] boom-xyz/);
    assert.match(text, /rss=\d+MB heapUsed=\d+MB/);
    assert.match(text, /boom-xyz/);
  } finally {
    delete process.env.CRASH_LOG_PATH;
    try { fs.unlinkSync(tmp); } catch {}
  }
});

test('logFatal never throws on a bad path', () => {
  process.env.CRASH_LOG_PATH = path.join(os.tmpdir(), 'no-such-dir-xyz', 'x.log');
  try {
    assert.doesNotThrow(() => logFatal('unhandledRejection', 'a string reason'));
  } finally {
    delete process.env.CRASH_LOG_PATH;
  }
});
