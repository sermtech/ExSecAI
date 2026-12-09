/**
 * The health log is the READER for an instrument that already existed.
 *
 * `index.js` has printed `[EventLoop] p99=... max=...` every 60 seconds since
 * the TTS work -- the one number that says whether a wedge was a blocked event
 * loop or something else entirely. It went to stdout, and `run_dashboard.bat`
 * redirects stdout nowhere. Across the 2026-09 wedges the owner reported, the
 * server had measured its own cause every minute and discarded it every minute.
 *
 * These tests pin the three properties that make the record trustworthy after
 * the fact: it lands on disk, it is capped so a long uptime cannot fill the
 * volume, and it can never take the server down.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logHealth, healthLogPath, CRASH_LOG_MAX_BYTES } from '../scripts/dashboard/server/lib/crash-log.js';

function tempLog(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-log-'));
  return path.join(dir, name);
}

test('healthLogPath is a SEPARATE file from the crash log', () => {
  const root = path.join(os.tmpdir(), 'some-data-root');
  // They answer different questions: why the process died, versus how it was
  // behaving while alive. A wedge the owner ends with a restart writes no
  // crash record at all, so mixing them would bury the only surviving trace.
  assert.ok(healthLogPath(root).endsWith('dashboard-health.log'));
  assert.ok(healthLogPath(root).includes('CONFIG'));
});

test('healthLogPath honours HEALTH_LOG_PATH', () => {
  const prev = process.env.HEALTH_LOG_PATH;
  process.env.HEALTH_LOG_PATH = 'X:/somewhere/custom.log';
  try {
    assert.strictEqual(healthLogPath('/ignored'), 'X:/somewhere/custom.log');
  } finally {
    if (prev === undefined) delete process.env.HEALTH_LOG_PATH;
    else process.env.HEALTH_LOG_PATH = prev;
  }
});

test('logHealth appends a timestamped line per sample', async () => {
  const logPath = tempLog('h.log');
  const prev = process.env.HEALTH_LOG_PATH;
  process.env.HEALTH_LOG_PATH = logPath;
  try {
    await logHealth('[EventLoop] p99=1.2ms max=3.4ms mean=0.9ms rss=200MB heapUsed=90MB');
    await logHealth('[EventLoop] p99=980.0ms max=41000.0ms mean=120.0ms rss=900MB heapUsed=800MB');

    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 2, 'each sample is its own line');
    // An ISO timestamp is what makes a sample line up with "the UI froze at 2pm".
    assert.match(lines[0], /^\[\d{4}-\d{2}-\d{2}T[\d:.]+Z\] \[EventLoop\] p99=1\.2ms/);
    assert.match(lines[1], /max=41000\.0ms/, 'the wedge magnitude must survive verbatim');
  } finally {
    if (prev === undefined) delete process.env.HEALTH_LOG_PATH;
    else process.env.HEALTH_LOG_PATH = prev;
  }
});

test('logHealth rotates rather than growing without bound', async () => {
  const logPath = tempLog('rot.log');
  const prev = process.env.HEALTH_LOG_PATH;
  process.env.HEALTH_LOG_PATH = logPath;
  try {
    // A sample a minute runs forever on a machine that is always on; without a
    // cap the diagnostic becomes its own incident.
    fs.writeFileSync(logPath, 'x'.repeat(CRASH_LOG_MAX_BYTES - 10));
    await logHealth('[EventLoop] this write crosses the cap');

    assert.ok(fs.existsSync(`${logPath}.1`), 'the oversized log must be rotated aside');
    const fresh = fs.readFileSync(logPath, 'utf8');
    assert.ok(fresh.includes('crosses the cap'), 'the new sample lands in the fresh log');
    assert.ok(fresh.length < 1000, 'the fresh log starts empty, not appended to the old one');
  } finally {
    if (prev === undefined) delete process.env.HEALTH_LOG_PATH;
    else process.env.HEALTH_LOG_PATH = prev;
  }
});

test('logHealth never throws or rejects, whatever the filesystem says', async () => {
  const prev = process.env.HEALTH_LOG_PATH;
  // A directory that does not exist. Diagnostics run on the hot path of a
  // 60-second interval; one that can throw would turn a logging problem into
  // an outage, which is the opposite of the point.
  process.env.HEALTH_LOG_PATH = path.join(os.tmpdir(), 'no-such-dir-xyz', 'deeper', 'h.log');
  try {
    const origErr = console.error;
    console.error = () => {}; // the failure is reported there; silence it for this test
    try { await logHealth('[EventLoop] p99=1ms'); } finally { console.error = origErr; }
  } finally {
    if (prev === undefined) delete process.env.HEALTH_LOG_PATH;
    else process.env.HEALTH_LOG_PATH = prev;
  }
});
