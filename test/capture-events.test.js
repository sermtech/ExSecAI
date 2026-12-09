/**
 * RED phase: capture EVENTS -- the Phoenix marker tap's storage half.
 *
 * A capture records the room. When the user talks to Phoenix IN that room, the
 * mic lane hears it as far-field audio and the transcript gets a muddy version
 * of a question the live path already transcribed cleanly at the microphone.
 * Physics is not fought here, it is ANNOTATED: the live path writes a marker
 * with SERVER timestamps and the merged view labels both, so the raw record
 * stays honest and the organizer is told which one to trust.
 *
 * What is pinned here is that the markers are placed on the CAPTURE's timeline
 * (not a wall clock), that one bad line cannot lose the rest, and that the
 * merged view interleaves them in time rather than appending them.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';

import {
  createCapture, readCapture, appendCaptureEvent, readCaptureEvents, readTranscriptRows,
} from '../scripts/dashboard/server/lib/capture-store.js';

const T0 = Date.UTC(2026, 6, 30, 9, 0, 0);

function harness() {
  const capturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-events-'));
  const capture = createCapture(capturesDir, {
    deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic', now: T0,
  });
  const trackId = capture.tracks[0].trackId;
  const writeRows = (rows) => fs.writeFileSync(
    path.join(capturesDir, capture.id, 'transcript', `${trackId}.jsonl`),
    rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return { capturesDir, capture, trackId, writeRows };
}

test('an event is stamped with the SERVER clock and placed on the capture timeline', () => {
  const { capturesDir, capture } = harness();

  const written = appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_user_turn', text: 'what is on my calendar' }, { now: T0 + 65_000 });

  assert.equal(written.at, T0 + 65_000);
  assert.equal(written.t0, 65_000, 'the offset into THIS capture, not a wall clock');

  const [event] = readCaptureEvents(capturesDir, capture.id);
  assert.equal(event.type, 'phoenix_user_turn');
  assert.equal(event.text, 'what is on my calendar');
  assert.equal(event.t0, 65_000);
});

test('an event before the capture started is clamped to zero, not made negative', () => {
  // Clock skew between processes is ordinary; a marker at -4s would sort before
  // every transcript row and read as the first thing that happened.
  const { capturesDir, capture } = harness();
  const written = appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_reply', text: 'nothing today' }, { now: T0 - 4000 });
  assert.equal(written.t0, 0);
});

test('an event with no type or no text is refused -- a blank marker says nothing', () => {
  const { capturesDir, capture } = harness();
  assert.throws(() => appendCaptureEvent(capturesDir, capture.id, { text: 'x' }, { now: T0 }));
  assert.throws(() => appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_reply', text: '  ' }, { now: T0 }));
});

test('one unparseable line does not lose the rest of the markers', () => {
  const { capturesDir, capture } = harness();
  appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_user_turn', text: 'first' }, { now: T0 + 1000 });
  fs.appendFileSync(path.join(capturesDir, capture.id, 'events.jsonl'), '{ torn\n');
  appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_reply', text: 'second' }, { now: T0 + 2000 });

  const events = readCaptureEvents(capturesDir, capture.id);
  assert.deepEqual(events.map(e => e.text), ['first', 'second']);
});

test('a capture with no events reads as empty, not as an error', () => {
  const { capturesDir, capture } = harness();
  assert.deepEqual(readCaptureEvents(capturesDir, capture.id), []);
});

test('the merged transcript interleaves markers by time, labelled phoenix', () => {
  const { capturesDir, capture, writeRows } = harness();
  writeRows([
    { t0: 10_000, t1: 14_000, text: 'talking about the roadmap' },
    // The mic lane's own far-field version of the question asked at 30s.
    { t0: 30_000, t1: 33_000, text: 'hey phoenix what is on my calendar' },
    { t0: 50_000, t1: 54_000, text: 'back to the roadmap' },
  ]);
  appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_user_turn', text: 'what is on my calendar' }, { now: T0 + 30_500 });
  appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_reply', text: 'two meetings' }, { now: T0 + 33_000 });

  const rows = readTranscriptRows(capturesDir, readCapture(capturesDir, capture.id),
    { includeEvents: true });

  assert.deepEqual(rows.map(r => r.lane),
    ['mic', 'mic', 'phoenix', 'phoenix', 'mic'],
    'markers land where they happened, not appended at the end');
  assert.deepEqual(rows.filter(r => r.lane === 'phoenix').map(r => r.text),
    ['what is on my calendar', 'two meetings']);

  // BOTH survive in the RAW view, deliberately. The lane heard it and that is
  // what the room sounded like; the organizer is told which to prefer. Deleting
  // the lane's copy here would be editing the record of what was said.
  assert.ok(rows.some(r => r.lane === 'mic' && /hey phoenix/.test(r.text)));
});

test('markers are omitted unless asked for, so the lane views stay clean', () => {
  const { capturesDir, capture, writeRows } = harness();
  writeRows([{ t0: 1000, t1: 2000, text: 'a line' }]);
  appendCaptureEvent(capturesDir, capture.id,
    { type: 'phoenix_reply', text: 'a marker' }, { now: T0 + 1500 });

  const rows = readTranscriptRows(capturesDir, readCapture(capturesDir, capture.id));
  assert.deepEqual(rows.map(r => r.lane), ['mic']);
});
