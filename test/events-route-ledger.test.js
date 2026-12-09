/**
 * GET /api/events, /api/events/costs/daily and /api/events/analytics answer
 * through the shared ledger projection, and answer exactly what the old
 * full-read code did (docs/plans/2026-10-07-read-model.md, phase 2).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import eventsRouter from '../scripts/dashboard/server/routes/content/events.js';
import { createLedgerProjection } from '../scripts/core/ledger-projection.js';
import { ledgerPath } from '../scripts/core/cost-tracking.js';
import { readEvents, filterEvents, aggregateDailyCosts, computeAnalytics } from '../scripts/core/parse-events.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'events-route-'));
  const memoryDir = path.join(root, 'MEMORY');
  const configDir = path.join(root, 'CONFIG');
  const tasksDir = path.join(root, 'TASKS');
  for (const d of [memoryDir, configDir, tasksDir]) fs.mkdirSync(d);
  const ts = new Date().toISOString();
  fs.writeFileSync(ledgerPath(memoryDir), [
    { type: 'stats', task: 'a.md', cost: 0.5, tokens: { input: 1, output: 2 }, ts },
    { type: 'audit', action: 'bash', input: { command: 'ls' }, task: 'a.md', ts },
  ].map((r) => JSON.stringify(r) + '\n').join(''));
  return { memoryDir, configDir, tasksDir };
}

test('the three ledger routes answer what a fresh full read answers', async () => {
  const { memoryDir, configDir, tasksDir } = fixture();
  const ledger = createLedgerProjection(ledgerPath(memoryDir));
  const app = express();
  app.use('/api/events', eventsRouter(memoryDir, configDir, tasksDir, ledger));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/events`;
  try {
    const fresh = () => readEvents(ledgerPath(memoryDir));
    assert.deepEqual(await (await fetch(`${base}?limit=100`)).json(),
      JSON.parse(JSON.stringify(filterEvents(fresh(), { limit: 100 }))));
    assert.deepEqual(await (await fetch(`${base}/costs/daily?days=30`)).json(),
      JSON.parse(JSON.stringify(aggregateDailyCosts(fresh(), 30))));
    assert.deepEqual(await (await fetch(`${base}/analytics?days=30`)).json(),
      JSON.parse(JSON.stringify(computeAnalytics(fresh(), 30))));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the router refuses to be built without the ledger projection', () => {
  const { memoryDir, configDir, tasksDir } = fixture();
  assert.throws(() => eventsRouter(memoryDir, configDir, tasksDir), /ledger/);
});
