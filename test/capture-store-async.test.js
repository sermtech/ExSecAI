/**
 * The async capture listing and summary return exactly what the sync ones do
 * (same rows, same order, same skips) without a synchronous fs call, so a slow
 * disk stalls an await instead of the dashboard's event loop.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listCaptures, listCapturesAsync } from '../scripts/dashboard/server/lib/capture-store.js';
import { summarizeCaptures, summarizeCapturesAsync } from '../scripts/dashboard/server/lib/capture-summary.js';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-async-'));
  const put = (id, body) => {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    if (body !== undefined) fs.writeFileSync(path.join(dir, id, 'capture.json'), body);
  };
  const rec = (id, startedAtMs, status) => JSON.stringify({
    id, deviceId: 'dev-1', deviceName: 'Desk', sources: 'mic', status, startedAtMs,
    startedAt: new Date(startedAtMs).toISOString(),
    tracks: [{ trackId: 'mic-1', lane: 'mic', status: 'stopped', endedAtMs: 5000, segments: [] }],
  });
  const a = 'capture-2026-01-01_10-00-00-aaaaaa';
  const b = 'capture-2026-01-02_10-00-00-bbbbbb';
  const c = 'capture-2026-01-03_10-00-00-cccccc';
  put(a, rec(a, 1000, 'ended'));
  put(b, rec(b, 3000, 'recording'));
  put(c, rec(c, 2000, 'ended'));
  fs.writeFileSync(path.join(dir, c, 'notes.md'), 'notes');
  put('capture-2026-01-04_10-00-00-dddddd', '{ not json');
  put('capture-2026-01-05_10-00-00-eeeeee');
  put('not-a-capture', rec('not-a-capture', 9000, 'ended'));
  return dir;
}

test('listCapturesAsync matches listCaptures, skipping corrupt, empty and misnamed dirs', async () => {
  const dir = fixture();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const sync = listCaptures(dir);
    assert.equal(sync.length, 3);
    assert.deepEqual(await listCapturesAsync(dir), sync);
  } finally {
    console.warn = warn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listCapturesAsync returns [] for a missing directory', async () => {
  assert.deepEqual(await listCapturesAsync(path.join(os.tmpdir(), 'capture-async-missing-xyz')), []);
});

test('summarizeCapturesAsync matches summarizeCaptures, including hasNotes', async () => {
  const dir = fixture();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const sync = summarizeCaptures(dir, { now: 10_000 });
    assert.ok(sync.some(s => s.hasNotes) && sync.some(s => !s.hasNotes));
    assert.deepEqual(await summarizeCapturesAsync(dir, { now: 10_000 }), sync);
  } finally {
    console.warn = warn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
