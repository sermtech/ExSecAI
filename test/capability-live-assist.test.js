/**
 * capabilities/live-assist.js -- against the REAL live-assist REST router.
 *
 * Mounts `routes/realtime/live-assist.js` on a throwaway express app. There is
 * no route that CREATES a session (see the header of capabilities/live-assist.js
 * for why), so fixtures write session files directly, in the exact shape
 * `LiveAssistSession#_save` produces
 * (`test/fixtures/capabilities/seed-live-assist.js`).
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import liveAssistRouter from '../scripts/dashboard/server/routes/realtime/live-assist.js';
import liveAssist from '../scripts/dashboard/server/lib/capabilities/live-assist.js';
import { makeApi } from './fixtures/capabilities/make-api.js';
import { seedLiveAssistSession } from './fixtures/capabilities/seed-live-assist.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

/** A fresh dataRoot/LIVE-ASSIST-SESSIONS pair per test, with the real router
 *  mounted and a ctx matching the frozen `{ api, projectRoot, dataRoot }` shape. */
function harness() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-liveassist-'));
  const sessionsDir = path.join(dataRoot, 'LIVE-ASSIST-SESSIONS');

  const app = express();
  app.use(express.json());
  app.use('/api/live-assist', liveAssistRouter(dataRoot));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;

  const ctx = { api: makeApi(base), projectRoot: dataRoot, dataRoot };
  return { sessionsDir, ctx };
}

// --- module shape ------------------------------------------------------------

test('live_assist: declares risk tiers, a job adapter and a clientAction', () => {
  assert.equal(liveAssist.id, 'live_assist');
  assert.deepEqual(liveAssist.clientAction, { type: 'open_live_assist', label: 'Open live assist' });
  assert.equal(liveAssist.actions.open.risk, 'write');
  assert.equal(liveAssist.actions.list.risk, 'read');
  assert.equal(liveAssist.actions.get.risk, 'read');
  assert.equal(typeof liveAssist.job.snapshot, 'function');
  assert.equal(typeof liveAssist.job.watch, 'function');
  // Static page: unlike recording, live-assist has no history route by id.
  assert.equal(liveAssist.page('anything'), '/live-assist');
});

test('live_assist.open never runs -- the registry must divert it to a client_action card', async () => {
  await assert.rejects(
    () => liveAssist.actions.open.run({ agent: 'researcher' }, harness().ctx),
    /client_action card/,
  );
});

// --- list -----------------------------------------------------------------

test('live_assist.list on an empty root says so', async () => {
  const { ctx } = harness();
  const { text } = await liveAssist.actions.list.run({}, ctx);
  assert.match(text, /No live-assist sessions yet/);
});

test('live_assist.list summarizes every session and respects limit', async () => {
  const { sessionsDir, ctx } = harness();
  const activeId = seedLiveAssistSession(sessionsDir, { id: 'session-active', status: 'active', now: 1000 });
  const stoppedId = seedLiveAssistSession(sessionsDir, { id: 'session-stopped', status: 'stopped', now: 2000 });

  const all = await liveAssist.actions.list.run({}, ctx);
  assert.match(all.text, /2 session\(s\), showing 2/);
  assert.match(all.text, new RegExp(activeId));
  assert.match(all.text, new RegExp(stoppedId));

  const limited = await liveAssist.actions.list.run({ limit: 1 }, ctx);
  assert.match(limited.text, /2 session\(s\), showing 1/);
});

// --- get --------------------------------------------------------------------

test('live_assist.get reports status and recent cards', async () => {
  const { sessionsDir, ctx } = harness();
  const id = seedLiveAssistSession(sessionsDir, { id: 'session-get', status: 'active', now: 3000 });

  const { text } = await liveAssist.actions.get.run({ id }, ctx);
  assert.match(text, new RegExp(id));
  assert.match(text, /active/);
  assert.match(text, /Capital of France/);
});

test('live_assist.get on an unknown id throws with the route\'s own text', async () => {
  const { ctx } = harness();
  await assert.rejects(
    () => liveAssist.actions.get.run({ id: 'session-missing' }, ctx),
    /Session not found/,
  );
});

test('live_assist.get requires an id', async () => {
  const { ctx } = harness();
  await assert.rejects(() => liveAssist.actions.get.run({}, ctx), /id is required/);
});

// --- job.snapshot: status mapping -------------------------------------------

test('job.snapshot: an active session is "working" with no controls', async () => {
  const { sessionsDir, ctx } = harness();
  const id = seedLiveAssistSession(sessionsDir, { id: 'session-snap-active', status: 'active', now: 4000 });

  const snap = await liveAssist.job.snapshot(id, ctx);
  assert.equal(snap.capability, 'live_assist');
  assert.equal(snap.id, id);
  assert.equal(snap.status, 'working');
  assert.deepEqual(snap.controls, []);
  assert.equal(snap.page, '/live-assist');
  // The card prints "label: done", so the number must be what the label names.
  // Found in journey J5: "1 run(s), 2 card(s): 8" -- the 8 was transcript chunks.
  assert.deepEqual(snap.progress, { done: 1, label: 'cards' });
});

test('job.snapshot: a paused session is still "working", flagged by progress.label', async () => {
  const { sessionsDir, ctx } = harness();
  const id = seedLiveAssistSession(sessionsDir, { id: 'session-snap-paused', status: 'paused', now: 5000 });

  const snap = await liveAssist.job.snapshot(id, ctx);
  assert.equal(snap.status, 'working');
  assert.equal(snap.progress.label, 'paused (cards)');
});

test('job.snapshot: a stopped session is "completed"', async () => {
  const { sessionsDir, ctx } = harness();
  const id = seedLiveAssistSession(sessionsDir, { id: 'session-snap-stopped', status: 'stopped', now: 6000 });

  const snap = await liveAssist.job.snapshot(id, ctx);
  assert.equal(snap.status, 'completed');
  assert.ok(snap.endedAt);
});

// --- job.snapshot: feed -----------------------------------------------------

test('job.snapshot feed: one entry per action card, title + summary, newest last', async () => {
  const { sessionsDir, ctx } = harness();
  const id = seedLiveAssistSession(sessionsDir, { id: 'session-snap-feed', status: 'active', now: 7000 });

  const snap = await liveAssist.job.snapshot(id, ctx);
  assert.equal(snap.feed.length, 1);
  assert.equal(snap.feed[0].who, 'card');
  assert.match(snap.feed[0].text, /Capital of France: Paris is the capital of France\./);
  assert.equal(snap.feed[0].ts, new Date(7000 + 2000).getTime());
});

// --- job.watch ---------------------------------------------------------------

test('job.watch points at the LIVE-ASSIST-SESSIONS directory', () => {
  const { sessionsDir, ctx } = harness();
  seedLiveAssistSession(sessionsDir, { id: 'session-watch', now: 8000 });

  const paths = liveAssist.job.watch('session-watch', ctx);
  assert.deepEqual(paths, [path.join(ctx.dataRoot, 'LIVE-ASSIST-SESSIONS')]);
  assert.ok(fs.existsSync(paths[0]), 'the watched directory must actually exist');
});
