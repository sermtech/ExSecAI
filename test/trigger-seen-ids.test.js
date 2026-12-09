/**
 * REGRESSION GATE: an email that arrives while its task is already running
 * must NOT be marked seen.
 *
 * The poll used to discard fire()'s return value and commit `nextSeen`
 * unconditionally. fire() returns { skipped: 'already-running' } when the task
 * is mid-run -- reachable because evaluateEmailTrigger is awaited, so the task
 * can start during the Gmail round trip. The message was then recorded as seen
 * and never fired: silent, permanent loss, in production.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createTriggerDaemon,
  mayAdvanceSeenIds,
} from '../scripts/dashboard/server/lib/trigger-daemon.js';

const TASK = 'mail-trigger.md';
const FRONTMATTER =
  'Status: Pending\nAgent: x\nTrigger: email\nTrigger Account: a@b.com\n'
  + 'Trigger Match: is:unread\nTrigger Poll: 5m\n\n# Mail trigger\n';

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trig-seen-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, TASK), FRONTMATTER);
  return { root, tasksDir, configDir };
}

function readState(root) {
  const p = path.join(root, 'MEMORY', 'triggers', `${TASK}.state.json`);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}

test('mayAdvanceSeenIds: only a real fire retires its messages', () => {
  assert.strictEqual(mayAdvanceSeenIds({ ok: true }), true);
  assert.strictEqual(mayAdvanceSeenIds(undefined), true);
  assert.strictEqual(mayAdvanceSeenIds({ skipped: 'already-running' }), false);
  assert.strictEqual(mayAdvanceSeenIds({ skipped: 'unknown-task' }), false);
});

test('a message arriving while the task runs stays unseen and fires later', async () => {
  const { root, tasksDir, configDir } = project();
  // Reproduce the REAL race: pollEmailTask checks isRunning, then AWAITS the
  // Gmail round trip. The task can start during that await, so by the time
  // fire() is reached it skips. Driving it from the stub is the only faithful
  // way to hit that window -- setting isRunning before the poll would just make
  // pollEmailTask return early and prove nothing.
  // start() ARMS the trigger by priming seenIds with whatever is already in the
  // mailbox, so the new message must arrive only AFTER arming.
  let phase = 'arm';
  const holder = {};
  let seq = 0;
  const daemon = createTriggerDaemon(root, tasksDir, configDir, {
    // The store always reports new mail, so every poll reaches the live query
    // this test is about (store gating: test/trigger-store-detect.test.js).
    pollStoreSeq: async () => ({ count: 1, maxSeq: ++seq }),
    pollEmailSource: async () => {
      if (phase === 'arm') return [{ id: 'msg-0', subject: 'Old' }];
      if (phase === 'race') holder.daemon.setRunningForTest(TASK, true);
      return [{ id: 'msg-0', subject: 'Old' }, { id: 'msg-1', subject: 'Invoice' }];
    },
  });
  holder.daemon = daemon;
  daemon.start();
  try {
    phase = 'race';
    await daemon.pollNow(TASK);

    const busy = readState(root);
    assert.ok(busy, 'a poll must persist state');
    assert.ok(
      !(busy.seenIds || []).includes('msg-1'),
      `a skipped fire must NOT retire the message; seenIds=${JSON.stringify(busy.seenIds)}`,
    );

    // The run finishes; the next poll re-presents the SAME message and fires it.
    phase = 'settle';
    daemon.setRunningForTest(TASK, false);
    await daemon.pollNow(TASK);

    const after = readState(root);
    assert.ok(
      (after.seenIds || []).includes('msg-1'),
      'once actually fired, the message is retired',
    );
    assert.ok(after.lastFired, 'a real fire records lastFired');
  } finally {
    daemon.stop();
  }
});
