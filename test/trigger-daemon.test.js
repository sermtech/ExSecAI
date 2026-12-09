import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  buildEventPayload,
  evaluateEmailTrigger,
  timeoutDue,
  createTriggerDaemon,
} from '../scripts/dashboard/server/lib/trigger-daemon.js';
import { fireTriggerTask } from '../scripts/core/task-fire.js';
import { getTaskOutputDir } from '../scripts/core/task-scanner.js';
import { triggerInputPath } from '../scripts/core/trigger-parser.js';

function tmpTasksDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'trig-daemon-'));
}

// --- buildEventPayload ---

test('buildEventPayload: email payload carries source + messages', () => {
  const p = buildEventPayload('email', [{ id: 'm1', subject: 'Hi' }], '2026-06-10T00:00:00Z');
  assert.equal(p.type, 'email');
  assert.equal(p.count, 1);
  assert.equal(p.messages[0].subject, 'Hi');
  assert.equal(p.firedAt, '2026-06-10T00:00:00Z');
});

test('buildEventPayload: webhook payload carries the posted body', () => {
  const p = buildEventPayload('webhook', [{ amount: 99 }], '2026-06-10T00:00:00Z');
  assert.equal(p.type, 'webhook');
  assert.equal(p.messages[0].amount, 99);
});

// --- evaluateEmailTrigger (poll + dedup) ---

test('evaluateEmailTrigger: returns fresh messages and next seen set', async () => {
  const pollSource = async () => [{ id: 'a' }, { id: 'b' }];
  const r = await evaluateEmailTrigger({ config: { account: 'x', query: 'y' }, seenIds: ['a'], pollSource });
  assert.deepEqual(r.fresh.map(m => m.id), ['b']);
  assert.deepEqual(r.nextSeen, ['a', 'b']);
});

test('evaluateEmailTrigger: no fresh when everything already seen', async () => {
  const pollSource = async () => [{ id: 'a' }];
  const r = await evaluateEmailTrigger({ config: {}, seenIds: ['a'], pollSource });
  assert.equal(r.fresh.length, 0);
});

// --- fireTriggerTask ---

test('fireTriggerTask: writes event.json, flips Status to Pending, sets Last Run, spawns', () => {
  const tasksDir = tmpTasksDir();
  const taskName = 'watch-inbox.md';
  const taskPath = path.join(tasksDir, taskName);
  fs.writeFileSync(taskPath, 'Status: Completed\nAgent: x\nTrigger: email\n\n# Watch\n');

  let spawnedWith = null;
  const spawnFn = (name) => { spawnedWith = name; return new EventEmitter(); };

  const payload = buildEventPayload('email', [{ id: 'm1' }], '2026-06-10T12:00:00Z');
  const result = fireTriggerTask({
    taskName, taskPath, tasksDir, payload,
    spawnFn, now: '2026-06-10T12:00:00Z',
  });

  assert.equal(spawnedWith, taskName);

  // event.json written to the canonical output dir
  const evPath = triggerInputPath(getTaskOutputDir(tasksDir, taskName));
  assert.ok(fs.existsSync(evPath), 'event.json should exist');
  assert.equal(JSON.parse(fs.readFileSync(evPath, 'utf8')).messages[0].id, 'm1');

  // task file re-armed
  const updated = fs.readFileSync(taskPath, 'utf8');
  assert.match(updated, /Status: Pending/);
  assert.match(updated, /Last Run: 2026-06-10T12:00:00Z/);
  assert.ok(result.eventPath);
});

test('fireTriggerTask: skips when task is already In Progress', () => {
  const tasksDir = tmpTasksDir();
  const taskName = 'busy.md';
  const taskPath = path.join(tasksDir, taskName);
  fs.writeFileSync(taskPath, 'Status: In Progress\nTrigger: email\n');

  let spawned = false;
  const spawnFn = () => { spawned = true; return new EventEmitter(); };
  const result = fireTriggerTask({
    taskName, taskPath, tasksDir,
    payload: buildEventPayload('email', [{ id: 'm1' }], 'now'),
    spawnFn, now: 'now',
  });

  assert.equal(spawned, false, 'should not spawn while In Progress');
  assert.equal(result.skipped, 'in-progress');
});

// --- timeoutDue (waitpoint sweep) ---

test('timeoutDue: due only when quiet longer than timeoutMs', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.parse('2026-06-12T12:00:00Z');
  assert.equal(timeoutDue({ timeoutMs: 2 * HOUR, armedAt: '2026-06-12T09:00:00Z', lastFired: null, now }), true);
  assert.equal(timeoutDue({ timeoutMs: 2 * HOUR, armedAt: '2026-06-12T09:00:00Z', lastFired: '2026-06-12T11:30:00Z', now }), false);
  assert.equal(timeoutDue({ timeoutMs: undefined, armedAt: '2026-06-12T00:00:00Z', lastFired: null, now }), false);
  assert.equal(timeoutDue({ timeoutMs: HOUR, armedAt: null, lastFired: null, now }), false);
});

// --- Status: Paused arms/disarms trigger tasks (visibility-first) ---
//
// A trigger task with `Status: Paused` (or Cancelled) must register as an inert
// entry: the UI still sees it (getStatus lists it with paused:true), but the
// daemon does NOT poll Gmail, does NOT register the webhook token, and the
// timeout sweep skips it. This mirrors scheduler.js's Paused/Cancelled handling.

function projectWithTask(taskFileName, content) {
  // A throwaway project root holding TASKS/<file> + MEMORY/triggers state dir.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trig-proj-'));
  const tasksDir = path.join(root, 'TASKS');
  fs.mkdirSync(tasksDir, { recursive: true });
  fs.writeFileSync(path.join(tasksDir, taskFileName), content);
  // configDir points at a dir with no projects-config.json so the scanner uses
  // its default ("General" enabled) -- top-level .md files are picked up.
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(configDir, { recursive: true });
  return { root, tasksDir, configDir };
}

test('Status: Paused webhook -> registered as paused, token NOT armed', () => {
  const { root, tasksDir, configDir } = projectWithTask(
    'paused-hook.md',
    'Status: Paused\nAgent: x\nTrigger: webhook\nTrigger Token: secret-abc-1234\n\n# Paused hook\n'
  );
  const daemon = createTriggerDaemon(root, tasksDir, configDir);
  daemon.start();
  try {
    const status = daemon.getStatus();
    const entry = status.triggers.find(t => t.taskName === 'paused-hook.md');
    assert.ok(entry, 'paused webhook trigger should be listed in getStatus');
    assert.equal(entry.paused, true, 'entry should be flagged paused');

    // Token must NOT be armed: firing by its token is rejected as unknown.
    const fired = daemon.fireByToken('secret-abc-1234', { hello: 'world' });
    assert.equal(fired.ok, false);
    assert.equal(fired.reason, 'unknown-token');
  } finally {
    daemon.stop();
  }
});

test('Status: Paused email -> registered as paused, no poll timer started', () => {
  const { root, tasksDir, configDir } = projectWithTask(
    'paused-mail.md',
    'Status: Paused\nAgent: x\nTrigger: email\nTrigger Account: a@b.com\nTrigger Match: is:unread\nTrigger Poll: 5m\n\n# Paused mail\n'
  );
  const daemon = createTriggerDaemon(root, tasksDir, configDir);
  // If a poll timer were started it would invoke the real gmail CLI via
  // pollEmailSource. A paused entry must not arm any timer at all, so no state
  // file with a lastPoll should ever be written for it.
  daemon.start();
  try {
    const status = daemon.getStatus();
    const entry = status.triggers.find(t => t.taskName === 'paused-mail.md');
    assert.ok(entry, 'paused email trigger should be listed in getStatus');
    assert.equal(entry.paused, true, 'entry should be flagged paused');
    assert.equal(entry.isRunning, false);

    // No dedup/arm state file should have been created for a paused trigger.
    const stateFile = path.join(root, 'MEMORY', 'triggers', 'paused-mail.md.state.json');
    assert.equal(fs.existsSync(stateFile), false, 'paused email must not arm (no state file)');
  } finally {
    daemon.stop();
  }
});

test('Status: Cancelled trigger -> registered as paused too (mirrors scheduler)', () => {
  const { root, tasksDir, configDir } = projectWithTask(
    'cancelled-hook.md',
    'Status: Cancelled\nAgent: x\nTrigger: webhook\nTrigger Token: tok-cancel-9999\n\n# Cancelled\n'
  );
  const daemon = createTriggerDaemon(root, tasksDir, configDir);
  daemon.start();
  try {
    const entry = daemon.getStatus().triggers.find(t => t.taskName === 'cancelled-hook.md');
    assert.ok(entry, 'cancelled trigger should be listed');
    assert.equal(entry.paused, true);
    assert.equal(daemon.fireByToken('tok-cancel-9999', {}).reason, 'unknown-token');
  } finally {
    daemon.stop();
  }
});

test('active webhook (Status not paused) still arms its token', () => {
  const { root, tasksDir, configDir } = projectWithTask(
    'active-hook.md',
    'Status: Completed\nAgent: x\nTrigger: webhook\nTrigger Token: live-token-5678\n\n# Active hook\n'
  );
  const daemon = createTriggerDaemon(root, tasksDir, configDir);
  daemon.start();
  try {
    const entry = daemon.getStatus().triggers.find(t => t.taskName === 'active-hook.md');
    assert.ok(entry);
    assert.notEqual(entry.paused, true, 'active trigger must not be flagged paused');
    // Token is armed: fireByToken matches it (it will then try to spawn; the
    // task is Completed so fireTriggerTask re-arms it -- ok is true).
    const fired = daemon.fireByToken('live-token-5678', { x: 1 });
    assert.equal(fired.ok, true);
    assert.equal(fired.taskName, 'active-hook.md');
  } finally {
    daemon.stop();
  }
});

test('overlapping async reloads register each trigger once and drop a task removed meanwhile', async () => {
  const { root, tasksDir, configDir } = projectWithTask(
    'keep-hook.md',
    'Status: Pending\nAgent: x\nTrigger: webhook\nTrigger Token: keep-token-1111\n\n# Keep\n'
  );
  const goneFile = path.join(tasksDir, 'gone-hook.md');
  fs.writeFileSync(goneFile, 'Status: Pending\nAgent: x\nTrigger: webhook\nTrigger Token: gone-token-2222\n\n# Gone\n');
  const daemon = createTriggerDaemon(root, tasksDir, configDir);
  daemon.start();
  try {
    assert.equal(daemon.getStatus().triggers.length, 2);
    const first = daemon.reloadAllAsync();
    const second = daemon.reloadAllAsync();
    const third = daemon.reloadAllAsync();
    fs.rmSync(goneFile); // removed after the first reload began, before the queued one scans
    await Promise.all([first, second, third]);
    const names = daemon.getStatus().triggers.map(t => t.taskName);
    assert.deepEqual(names, ['keep-hook.md'], 'registered once, the removed task is gone');
    assert.equal(daemon.fireByToken('gone-token-2222', {}).reason, 'unknown-token');
    assert.equal(daemon.fireByToken('keep-token-1111', {}).taskName, 'keep-hook.md');
  } finally {
    daemon.stop();
  }
});
