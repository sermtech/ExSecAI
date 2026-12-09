/**
 * RED phase: "Transcribe now".
 *
 * The background tick runs every `transcribePeriodMin` (default 5). A capture
 * stopped a minute ago therefore reads "Nothing transcribed yet" for up to five
 * more, with no way to ask -- which is exactly what the owner hit on 2026-07-30:
 * a two-minute recording that was, on disk, fully transcribed a few minutes
 * after they gave up looking.
 *
 * Design section 5 already ranks an explicitly requested window ABOVE the
 * round-robin, so this is a control that was specified and never built.
 *
 * The thing that has to be right is that it CANNOT COLLIDE with the tick. Two
 * passes over one capture would each plan from the same watermark, decode the
 * same windows, and append both sets of rows -- doubling the transcript at the
 * overlap, which is the one thing the whole time-based dedup exists to prevent.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import capturesRouter from '../scripts/dashboard/server/routes/content/captures.js';
import { createCaptureLock } from '../scripts/dashboard/server/lib/capture-lock.js';
import {
  createCapture, rollSegment, appendChunk,
} from '../scripts/dashboard/server/lib/capture-store.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });
const organizerAgent = { run: async () => 'notes' };
const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);

function harness({ transcribeNow, transcribeLock } = {}) {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-now-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-now-cfg-'));
  const app = express();
  app.use(express.json());
  app.use('/api/captures', capturesRouter({
    capturesDir, configDir, organizerAgent, transcribeNow, transcribeLock,
  }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (m, p) => fetch(`${base}${p}`, { method: m });
  return { capturesDir, req };
}

function recorded(capturesDir) {
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'PC-laptopSm', sources: 'mic', now: T0,
  });
  const trackId = capture.tracks[0].trackId;
  const segId = rollSegment(capturesDir, capture.id, trackId);
  appendChunk(capturesDir, capture.id, trackId, segId, 0, Buffer.alloc(512, 1),
    { now: T0 + 10_000 });
  return capture;
}

test('POST /:id/transcribe runs a pass immediately and reports what it did', async () => {
  const calls = [];
  const h = harness({
    transcribeNow: async (id) => { calls.push(id); return { windows: 2, failed: 0, measured: 1 }; },
  });
  const capture = recorded(h.capturesDir);

  const res = await h.req('POST', `/api/captures/${capture.id}/transcribe`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { windows: 2, failed: 0, measured: 1 });
  assert.deepEqual(calls, [capture.id]);
});

test('a second request while one is running is refused, not queued', async () => {
  // Two passes plan from the SAME watermark and append both sets of rows, so the
  // transcript doubles at the overlap -- the one outcome the time-based dedup
  // exists to prevent.
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness({
    transcribeNow: async () => { await gate; return { windows: 1, failed: 0, measured: 0 }; },
  });
  const capture = recorded(h.capturesDir);

  const first = h.req('POST', `/api/captures/${capture.id}/transcribe`);
  await new Promise((r) => setTimeout(r, 40));
  const second = await h.req('POST', `/api/captures/${capture.id}/transcribe`);

  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, 'transcribe_running');
  release();
  assert.equal((await first).status, 200);
});

test('and it shares the lock with the BACKGROUND tick, not just with itself', async () => {
  // The tick and the button are two callers of one pass. A lock each leaves both
  // correct about themselves and blind to each other, which is precisely the
  // collision that doubles a transcript.
  const lock = createCaptureLock();
  const h = harness({
    transcribeLock: lock,
    transcribeNow: async () => ({ windows: 1, failed: 0, measured: 0 }),
  });
  const capture = recorded(h.capturesDir);

  // Stand in for the tick: hold the lock for this capture.
  let release;
  const held = lock.run(capture.id, () => new Promise((r) => { release = r; }));

  const res = await h.req('POST', `/api/captures/${capture.id}/transcribe`);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'transcribe_running');

  release();
  await held;
});

test('the lock is released when a pass throws, so one failure does not wedge it', async () => {
  const h = harness({
    transcribeNow: async () => { throw new Error('ffmpeg died'); },
  });
  const capture = recorded(h.capturesDir);

  const res = await h.req('POST', `/api/captures/${capture.id}/transcribe`);
  assert.equal(res.status, 500, 'the failure is reported, not swallowed');

  // And the capture is not stuck: a second attempt gets through to the pass.
  const again = await h.req('POST', `/api/captures/${capture.id}/transcribe`);
  assert.equal(again.status, 500);
});

test('a capture that does not exist is 404, before any pass is started', async () => {
  let started = false;
  const h = harness({ transcribeNow: async () => { started = true; return {}; } });
  const res = await h.req('POST', '/api/captures/capture-2026-01-01_00-00-00-aaaaaa/transcribe');
  assert.equal(res.status, 404);
  assert.equal(started, false);
});
