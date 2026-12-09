/**
 * The heartbeat header showed "Next Run -290925m" for a PAUSED task: the route
 * computed nextRun = lastRun + interval whatever the Status, so a task paused
 * 202 days ago had a next run 202 days in the past. A paused task has no next run.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { heartbeatTiming } from '../scripts/dashboard/server/routes/system/heartbeat.js';

const NOW = Date.parse('2026-09-29T12:00:00Z');

test('paused task has no next run and reports paused, however old Last Run is', () => {
  const t = heartbeatTiming({ status: 'Paused', lastRun: '2026-03-11T01:35:26.634Z', schedule: 'every 60 Minutes', now: NOW });
  assert.strictEqual(t.nextRun, null);
  assert.strictEqual(t.minutesUntilNext, null);
  assert.strictEqual(t.status, 'paused');
});

test('enabled task past its interval is overdue with a negative minute count', () => {
  const t = heartbeatTiming({ status: 'Completed', lastRun: '2026-09-29T10:00:00Z', schedule: 'every 60 Minutes', now: NOW });
  assert.strictEqual(t.status, 'overdue');
  assert.strictEqual(t.minutesUntilNext, -60);
});

test('enabled task inside its interval is active', () => {
  const t = heartbeatTiming({ status: 'Completed', lastRun: '2026-09-29T11:30:00Z', schedule: 'every 60 Minutes', now: NOW });
  assert.strictEqual(t.status, 'active');
  assert.strictEqual(t.minutesUntilNext, 30);
});

test('no Last Run means no next run, and active', () => {
  const t = heartbeatTiming({ status: 'Pending', lastRun: null, schedule: 'every 60 Minutes', now: NOW });
  assert.strictEqual(t.nextRun, null);
  assert.strictEqual(t.status, 'active');
});
