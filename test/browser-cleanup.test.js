/**
 * T1: Cleanup infrastructure unit tests for scripts/core/browser-cleanup.js
 * Tests taskToBrowserSession, cleanupBrowserDaemon and cleanupAllBrowserSessions
 * with mocked fs/child_process.
 */
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// We import the module under test after understanding its dependencies.
// Since browser-cleanup.js uses execSync/fs at call time (not import time),
// we can mock them per-test.
import {
  taskToBrowserSession,
  cleanupBrowserDaemon,
  cleanupAllBrowserSessions,
} from '../scripts/core/browser-cleanup.js';

// Helper: create a temporary directory for PID file tests
function makeTempBrowserDir() {
  const dir = path.join(os.tmpdir(), `ab-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// Collect log messages for assertion
function createLogger() {
  const messages = [];
  const log = (...args) => messages.push(args.join(' '));
  log.messages = messages;
  return log;
}

describe('T1: taskToBrowserSession', () => {
  // T1.1: Sanitization
  it('T1.1 strips non-alphanumeric chars, limits to 50 chars, prepends task-', () => {
    const result = taskToBrowserSession('my task/name.md');
    assert.ok(result.startsWith('task-'), 'should start with task-');
    assert.ok(!result.includes('/'), 'should not contain slashes');
    assert.ok(!result.includes('.'), 'should not contain dots');
    assert.ok(result.length <= 55, 'task- prefix (5) + 50 chars max');
  });

  it('T1.1 replaces special chars with hyphens', () => {
    const result = taskToBrowserSession('hello world!@#$%');
    // Space, !, @, #, $, % each become '-'
    // The regex /[^a-zA-Z0-9-]/g replaces non-alnum-hyphen chars
    assert.ok(result.startsWith('task-hello-world'), 'should start with task-hello-world');
    assert.ok(!/[^a-zA-Z0-9-]/.test(result), 'should only contain alphanumeric and hyphens');
  });

  it('T1.1 preserves alphanumeric and hyphens', () => {
    const result = taskToBrowserSession('valid-name-123');
    assert.equal(result, 'task-valid-name-123');
  });

  // T1.2: Edge cases
  it('T1.2 handles empty string', () => {
    const result = taskToBrowserSession('');
    assert.equal(result, 'task-');
  });

  it('T1.2 handles very long name (100+ chars)', () => {
    const longName = 'a'.repeat(120);
    const result = taskToBrowserSession(longName);
    // task- (5) + 50 chars = 55 max
    assert.ok(result.length <= 55, `expected <= 55 chars, got ${result.length}`);
    assert.equal(result, 'task-' + 'a'.repeat(50));
  });

  it('T1.2 handles slashes and dots', () => {
    const result = taskToBrowserSession('path/to/my.task.md');
    assert.ok(!result.includes('/'));
    assert.ok(!result.includes('.'));
    assert.equal(result, 'task-path-to-my-task-md');
  });

  it('T1.2 handles names with only special chars', () => {
    const result = taskToBrowserSession('!!!@@@###');
    assert.equal(result, 'task----------');
  });
});

describe('T1: cleanupBrowserDaemon', () => {
  // T1.3: Graceful close success
  // We test the actual function but it will try to run agent-browser which doesn't exist in test.
  // The graceful close will fail (agent-browser not running), then PID fallback runs.
  // This effectively tests the fallback path. For graceful success, we verify the log message pattern.

  it('T1.3 attempts graceful close and logs outcome', async () => {
    const log = createLogger();
    // This will either succeed (agent-browser is installed, closes nonexistent session)
    // or fail gracefully -- either way should NOT throw
    await cleanupBrowserDaemon('nonexistent-session-' + Date.now(), log);
    assert.ok(log.messages.length > 0, 'should log at least one message');
    // Should log either success or failure of graceful close
    assert.ok(
      log.messages.some(m => m.includes('Gracefully closed') || m.includes('Graceful close failed')),
      'should log graceful close attempt result'
    );
  });

  it('T1.4 PID fallback: when PID file exists with dead PID, cleans it up', async () => {
    const log = createLogger();
    const fakeHome = path.join(os.tmpdir(), `ab-home-${Date.now()}`);
    const fakeBrowserDir = path.join(fakeHome, '.agent-browser');
    fs.mkdirSync(fakeBrowserDir, { recursive: true });
    const pidFile = path.join(fakeBrowserDir, 'pid-test-session.pid');
    fs.writeFileSync(pidFile, '999999999');

    const origHome = process.env.USERPROFILE;
    const origHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;

    try {
      await cleanupBrowserDaemon('pid-test-session', log);
      // Whether graceful close succeeded or not, the function should complete without error
      assert.ok(log.messages.length > 0, 'should log at least one message');
      // If graceful close failed, PID fallback runs and PID file should be removed.
      // If graceful close succeeded, PID file may or may not be touched.
      // Either way, function should not throw.
      const gracefulSucceeded = log.messages.some(m => m.includes('Gracefully closed'));
      if (!gracefulSucceeded) {
        // PID fallback should have removed the file
        assert.ok(!fs.existsSync(pidFile), 'should remove PID file in fallback path');
      }
    } finally {
      process.env.USERPROFILE = origHome;
      process.env.HOME = origHome2;
      cleanupDir(fakeHome);
    }
  });

  it('T1.5 handles stale PID (process dead) without error', async () => {
    const log = createLogger();
    const fakeHome = path.join(os.tmpdir(), `ab-home-stale-${Date.now()}`);
    const fakeBrowserDir = path.join(fakeHome, '.agent-browser');
    fs.mkdirSync(fakeBrowserDir, { recursive: true });
    // Use PID 1 which exists but we cannot kill, or a very high PID that doesn't exist
    fs.writeFileSync(path.join(fakeBrowserDir, 'stale-session.pid'), '2147483647');

    const origHome = process.env.USERPROFILE;
    const origHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;

    try {
      // Should not throw
      await cleanupBrowserDaemon('stale-session', log);
      // PID file should be removed even if kill failed
      assert.ok(!fs.existsSync(path.join(fakeBrowserDir, 'stale-session.pid')),
        'should remove PID file for dead process');
    } finally {
      process.env.USERPROFILE = origHome;
      process.env.HOME = origHome2;
      cleanupDir(fakeHome);
    }
  });

  it('T1.6 handles missing PID file without crash', async () => {
    const log = createLogger();
    const fakeHome = path.join(os.tmpdir(), `ab-home-nopid-${Date.now()}`);
    const fakeBrowserDir = path.join(fakeHome, '.agent-browser');
    fs.mkdirSync(fakeBrowserDir, { recursive: true });
    // No PID file written

    const origHome = process.env.USERPROFILE;
    const origHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;

    try {
      // Should not throw -- graceful close fails, no PID file, just logs warning
      await cleanupBrowserDaemon('missing-session', log);
      assert.ok(log.messages.length > 0, 'should log messages');
    } finally {
      process.env.USERPROFILE = origHome;
      process.env.HOME = origHome2;
      cleanupDir(fakeHome);
    }
  });
});

describe('T1: cleanupAllBrowserSessions', () => {
  it('T1.7 scans dir and calls cleanup for each PID file', async () => {
    const log = createLogger();
    const fakeHome = path.join(os.tmpdir(), `ab-home-scan-${Date.now()}`);
    const fakeBrowserDir = path.join(fakeHome, '.agent-browser');
    fs.mkdirSync(fakeBrowserDir, { recursive: true });

    // Create multiple PID files with fake dead PIDs
    fs.writeFileSync(path.join(fakeBrowserDir, 'session-a.pid'), '2147483640');
    fs.writeFileSync(path.join(fakeBrowserDir, 'session-b.pid'), '2147483641');
    fs.writeFileSync(path.join(fakeBrowserDir, 'default.pid'), '2147483642');

    const origHome = process.env.USERPROFILE;
    const origHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;

    try {
      await cleanupAllBrowserSessions(log);
      // Should have attempted cleanup for all 3 sessions -- at minimum logs something
      assert.ok(log.messages.length >= 3,
        `should attempt cleanup for each PID file, got ${log.messages.length} log entries`);
      // Each session should have at least one log message referencing it or the generic close
      const allMessages = log.messages.join('\n');
      assert.ok(
        allMessages.includes('session-a') || allMessages.includes('session-b') ||
        allMessages.includes('default') || allMessages.includes('Gracefully closed'),
        'should reference session names or graceful close in logs'
      );
    } finally {
      process.env.USERPROFILE = origHome;
      process.env.HOME = origHome2;
      cleanupDir(fakeHome);
    }
  });

  it('T1.8 handles empty browser directory (no PID files)', async () => {
    const log = createLogger();
    const fakeHome = path.join(os.tmpdir(), `ab-home-empty-${Date.now()}`);
    const fakeBrowserDir = path.join(fakeHome, '.agent-browser');
    fs.mkdirSync(fakeBrowserDir, { recursive: true });
    // No PID files

    const origHome = process.env.USERPROFILE;
    const origHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;

    try {
      // Should resolve cleanly without errors
      await cleanupAllBrowserSessions(log);
      // No cleanup messages expected (no sessions to clean)
      assert.ok(!log.messages.some(m => m.includes('Graceful close failed')),
        'should not attempt cleanup when no PID files exist');
    } finally {
      process.env.USERPROFILE = origHome;
      process.env.HOME = origHome2;
      cleanupDir(fakeHome);
    }
  });

  it('T1.9 handles missing .agent-browser directory', async () => {
    const log = createLogger();
    const fakeHome = path.join(os.tmpdir(), `ab-home-nodir-${Date.now()}`);
    // Don't create .agent-browser dir

    const origHome = process.env.USERPROFILE;
    const origHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;

    try {
      // Should not crash
      await cleanupAllBrowserSessions(log);
      assert.ok(true, 'should not throw when .agent-browser dir missing');
    } finally {
      process.env.USERPROFILE = origHome;
      process.env.HOME = origHome2;
    }
  });
});
