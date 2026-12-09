/**
 * PUT /api/heartbeat/config edits TASKS/SELF/heartbeat.md. The scheduler only
 * learns a task's new Schedule / Active Hours / Status through reloadTask, so a
 * save that skips it leaves the old cadence running until a restart. Runs
 * against a THROWAWAY tasks dir, never the live one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import heartbeatRouter from '../scripts/dashboard/server/routes/system/heartbeat.js';

test('saving heartbeat config reloads that task in the scheduler', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-heartbeat-'));
  const tasksDir = path.join(root, 'TASKS');
  fs.mkdirSync(path.join(tasksDir, 'SELF'), { recursive: true });
  fs.writeFileSync(path.join(tasksDir, 'SELF', 'heartbeat.md'),
    '# Task: Heartbeat\nStatus: Paused\nSchedule: every 15 minutes\nActive Hours: 07:00-22:00\n\n## Description\nbody\n');
  const reloaded = [];
  const scheduler = { reloadTask: (name) => reloaded.push(name) };

  const app = express();
  app.use(express.json());
  app.use('/api/heartbeat', heartbeatRouter(tasksDir, path.join(root, 'CONFIG'), scheduler));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/heartbeat/config`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ interval_minutes: 20 }),
    });
    assert.equal(res.status, 200);
    const saved = fs.readFileSync(path.join(tasksDir, 'SELF', 'heartbeat.md'), 'utf8');
    assert.match(saved, /^Schedule: every 20 minutes$/m);
    assert.deepEqual(reloaded, ['SELF/heartbeat.md']);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
