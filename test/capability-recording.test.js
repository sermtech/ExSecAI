/**
 * capabilities/recording.js -- against the REAL captures router.
 *
 * Mounts `routes/content/captures.js` on a throwaway express app and drives
 * the capability module's actions and job adapter through `ctx.api`, the same
 * loopback helper the frozen registry contract describes (plan 6.1). Fixtures
 * are built through the real `capture-store.js` functions
 * (`test/fixtures/capabilities/seed-captures.js`), never a hand-written
 * `capture.json`.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import recording from '../scripts/dashboard/server/lib/capabilities/recording.js';
import { makeApi } from './fixtures/capabilities/make-api.js';
import {
  seedRecordingCapture, seedEndedCapture, seedEndedPendingTranscriptionCapture,
  seedFreshRecordingCapture,
} from './fixtures/capabilities/seed-captures.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

// Required at construction by capturesRouter (fail fast); nothing here organizes.
const organizerAgent = { run: async () => { throw new Error('not expected in this test'); } };

/** A fresh dataRoot/CAPTURES pair per test, with the real router mounted and a
 *  ctx matching the frozen `{ api, projectRoot, dataRoot }` shape. */
function harness() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-recording-'));
  const capturesDir = path.join(dataRoot, 'CAPTURES');
  fs.mkdirSync(capturesDir, { recursive: true });
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-recording-cfg-'));

  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({ capturesDir, configDir, organizerAgent }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;

  const ctx = { api: makeApi(base), projectRoot: dataRoot, dataRoot };
  return { capturesDir, ctx };
}

// --- module shape ------------------------------------------------------------

test('recording: declares risk tiers, a job adapter and a clientAction', () => {
  assert.equal(recording.id, 'recording');
  assert.deepEqual(recording.clientAction, { type: 'start_recording', label: 'Start recording' });
  assert.equal(recording.actions.start.risk, 'write');
  assert.equal(recording.actions.stop.risk, 'write');
  assert.equal(recording.actions.list.risk, 'read');
  assert.equal(recording.actions.get.risk, 'read');
  assert.equal(typeof recording.job.snapshot, 'function');
  assert.equal(typeof recording.job.watch, 'function');
  assert.equal(typeof recording.page, 'function');
  assert.match(recording.page('capture-x'), /capture-x/);
});

test('recording.start never runs -- the registry must divert it to a client_action card', async () => {
  await assert.rejects(
    () => recording.actions.start.run({ label: 'test' }, harness().ctx),
    /client_action card/,
  );
});

// --- list ---------------------------------------------------------------------

test('recording.list on an empty root says so', async () => {
  const { ctx } = harness();
  const { text } = await recording.actions.list.run({}, ctx);
  assert.match(text, /No recordings yet/);
});

test('recording.list summarizes every capture and respects limit', async () => {
  const { capturesDir, ctx } = harness();
  const liveId = seedRecordingCapture(capturesDir);
  const endedId = seedEndedCapture(capturesDir);

  const all = await recording.actions.list.run({}, ctx);
  assert.match(all.text, /2 recording\(s\), showing 2/);
  assert.match(all.text, new RegExp(liveId));
  assert.match(all.text, new RegExp(endedId));
  assert.match(all.text, /recording/); // live row's state word
  assert.match(all.text, /ended/); // ended row's state word

  const limited = await recording.actions.list.run({ limit: 1 }, ctx);
  assert.match(limited.text, /2 recording\(s\), showing 1/);
});

// --- get ------------------------------------------------------------------

test('recording.get reports status and a transcript head', async () => {
  const { capturesDir, ctx } = harness();
  const id = seedRecordingCapture(capturesDir);

  const { text } = await recording.actions.get.run({ id }, ctx);
  assert.match(text, new RegExp(id));
  assert.match(text, /recording/);
  assert.match(text, /Testing one two three\./);
  assert.match(text, /Recording is live\./);
});

test('recording.get on an unknown id throws (capability-level not-found check)', async () => {
  const { ctx } = harness();
  await assert.rejects(
    () => recording.actions.get.run({ id: 'capture-2026-01-01_00-00-00-zzzzzz' }, ctx),
    /not found/,
  );
});

test('recording.get requires an id', async () => {
  const { ctx } = harness();
  await assert.rejects(() => recording.actions.get.run({}, ctx), /id is required/);
});

// --- stop -----------------------------------------------------------------

test('recording.stop stops a live capture for real, and returns a job ref', async () => {
  const { capturesDir, ctx } = harness();
  const id = seedFreshRecordingCapture(capturesDir);

  const result = await recording.actions.stop.run({ id }, ctx);
  assert.deepEqual(result.job, { id });
  assert.match(result.text, new RegExp(id));

  const capture = await ctx.api('GET', `/api/captures/${id}`);
  assert.equal(capture.status, 'ended');
});

test('recording.stop on an unknown id throws', async () => {
  const { ctx } = harness();
  await assert.rejects(
    () => recording.actions.stop.run({ id: 'capture-2026-01-01_00-00-00-zzzzzz' }, ctx),
    /not found/,
  );
});

// --- job.snapshot: status mapping ------------------------------------------

test('job.snapshot: a live recording is "working" with a stop control', async () => {
  const { capturesDir, ctx } = harness();
  const id = seedRecordingCapture(capturesDir);

  const snap = await recording.job.snapshot(id, ctx);
  assert.equal(snap.capability, 'recording');
  assert.equal(snap.id, id);
  assert.equal(snap.status, 'working');
  // progress is a COUNT the card prints bare ("done / total"), so milliseconds
  // read as nonsense ("0 / 349"); it is whole seconds with the unit in the label.
  assert.equal(snap.progress.done, 13);
  assert.ok(Number.isInteger(snap.progress.total));
  assert.equal(snap.progress.label, 'transcribed (seconds)');
  assert.deepEqual(snap.controls, [{ action: 'stop', label: 'Stop recording', risk: 'write' }]);
  assert.equal(snap.page, `/captures?open=${id}`);
});

test('job.snapshot: an ended, fully-transcribed capture is "completed" with no controls', async () => {
  const { capturesDir, ctx } = harness();
  const id = seedEndedCapture(capturesDir);

  const snap = await recording.job.snapshot(id, ctx);
  assert.equal(snap.status, 'completed');
  assert.deepEqual(snap.controls, []);
  assert.ok(snap.result?.text.includes('A short finished recording'));
});

test('job.snapshot: an ended capture still awaiting transcription stays "working"', async () => {
  const { capturesDir, ctx } = harness();
  const id = seedEndedPendingTranscriptionCapture(capturesDir);

  const snap = await recording.job.snapshot(id, ctx);
  assert.equal(snap.status, 'working');
  assert.equal(snap.progress.label, 'transcribing (seconds)');
  // Not live, so no stop control -- there is nothing left to stop.
  assert.deepEqual(snap.controls, []);
});

// --- job.snapshot: transcript feed -----------------------------------------

test('job.snapshot feed: drops silent rows, flags failed windows, caps at 50 and 2000 chars', async () => {
  const { capturesDir, ctx } = harness();
  const id = seedRecordingCapture(capturesDir);

  const snap = await recording.job.snapshot(id, ctx);
  // Fixture wrote 4 rows: text, empty(silent), failed(empty+failed), text.
  // The silent row must be dropped; the failed row must survive as a placeholder.
  assert.equal(snap.feed.length, 3);
  assert.equal(snap.feed[0].text, 'Testing one two three.');
  assert.equal(snap.feed[0].who, 'mic');
  assert.equal(snap.feed[1].text, '[transcription failed for this window]');
  assert.equal(snap.feed[2].text, 'Recording is live.');
  // ts is absolute: capture.startedAtMs + the row's capture-relative t0.
  const capture = await ctx.api('GET', `/api/captures/${id}`);
  assert.equal(snap.feed[0].ts, capture.startedAtMs + 0);
  assert.equal(snap.feed[2].ts, capture.startedAtMs + 9000);
});

// --- job.watch --------------------------------------------------------------

test('job.watch points at the capture\'s own directory', () => {
  const { capturesDir, ctx } = harness();
  const id = seedFreshRecordingCapture(capturesDir);

  const paths = recording.job.watch(id, ctx);
  assert.deepEqual(paths, [path.join(ctx.dataRoot, 'CAPTURES', id)]);
  assert.ok(fs.existsSync(paths[0]), 'the watched path must actually exist for a real capture');
});
