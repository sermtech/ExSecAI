// The supervisor's claim of a task UNDER its lock (scripts/core/task-claim.js): the task is
// re-read once the lock is held, and it runs only if it is still what was picked. Plus the
// lock helpers the claim and the wake rules read (scripts/core/locks.js, and the supervisor's
// liveTaskLockPid in scripts/supervisor/agent-wake-run.js). Temp dirs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claimProblem } from '../scripts/core/task-claim.js';
import { acquireTaskLock, taskLockPath } from '../scripts/core/locks.js';
import { liveTaskLockPid } from '../scripts/supervisor/agent-wake-run.js';
import { runNowTaskText, RUN_NOW_STATUS } from '../scripts/core/agent-wake.js';

const NOW = new Date('2026-11-18T10:00:00Z');
const plain = (status) => `# T\nStatus: ${status}\n\nbody\n`;
const wake = (status) => `# Wake a\nStatus: ${status}\nAgent: a\nAgent Wake: a\nSchedule: daily 07:00\n`;
const runNow = (status) => runNowTaskText('a', NOW).replace(`Status: ${RUN_NOW_STATUS}`, `Status: ${status}`);
const DEAD_PID = 2 ** 22 + 12345;

test('a task that is still what was picked, with the lock held, is claimed', () => {
  for (const text of [plain('Pending'), wake('Pending'), runNow('Queued')]) {
    assert.equal(claimProblem({ pickedContent: text, freshContent: text, lockAcquired: true }), null);
  }
});

test('H1: a Status that changed since the task was picked refuses the run (another supervisor took it)', () => {
  const p = claimProblem({ pickedContent: runNow('Queued'), freshContent: runNow('In Progress'), lockAcquired: true });
  assert.match(p.reason, /Status is "In Progress", not "Queued"/);
  assert.equal(p.cancelRunNow, false);
  assert.match(claimProblem({ pickedContent: plain('Pending'), freshContent: plain('Completed'), lockAcquired: true }).reason, /"Completed", not "Pending"/);
  assert.match(claimProblem({ pickedContent: plain('Pending'), freshContent: null, lockAcquired: true }).reason, /no longer exists/);
});

test('H1: an agent wake (scheduled or Run now) never runs without its lock; an ordinary task still may', () => {
  for (const text of [wake('Pending'), runNow('Queued')]) {
    const p = claimProblem({ pickedContent: text, freshContent: text, lockAcquired: false });
    assert.match(p.reason, /lock/);
    assert.equal(p.cancelRunNow, false, 'the holder of the lock is running it: the file is not ours to cancel');
  }
  assert.equal(claimProblem({ pickedContent: plain('Pending'), freshContent: plain('Pending'), lockAcquired: false }), null);
});

test('H2: a Run now task runs only from Queued -- one found Pending (a sweep, a hand edit) is refused AND cancelled', () => {
  const p = claimProblem({ pickedContent: runNow('Pending'), freshContent: runNow('Pending'), lockAcquired: true });
  assert.match(p.reason, /only when queued by the agent's Run now/);
  assert.equal(p.cancelRunNow, true);
});

test('acquireTaskLock: the release function says whether the lock was really taken', async () => {
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-claim-'));
  const taskPath = path.join(memoryDir, 'TASKS', 'AGENTS', 'run-now-a.md');
  assert.equal(taskLockPath(taskPath, memoryDir), path.join(memoryDir, 'locks', 'run-now-a.md.lock'));
  assert.equal(liveTaskLockPid(taskPath, memoryDir), null);
  const release = await acquireTaskLock(taskPath, memoryDir);
  assert.equal(release.acquired, true);
  assert.equal(liveTaskLockPid(taskPath, memoryDir), process.pid);
  // Held by a live process (this one): a second taker falls back after its retries, and says so.
  const second = await acquireTaskLock(taskPath, memoryDir);
  assert.equal(second.acquired, false);
  second();
  assert.equal(liveTaskLockPid(taskPath, memoryDir), process.pid, 'the fallback release does not remove the holder\'s lock');
  release();
  assert.equal(liveTaskLockPid(taskPath, memoryDir), null);
  fs.writeFileSync(taskLockPath(taskPath, memoryDir), `${DEAD_PID}:1`);
  assert.equal(liveTaskLockPid(taskPath, memoryDir), null, 'a lock whose PID is dead is not live');
});
