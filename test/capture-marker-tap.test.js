/**
 * RED phase: the Phoenix marker tap.
 *
 * The tap is the only place the LIVE voice path and a CAPTURE meet, and the
 * meeting is deliberately one-way and lossy: the live path tells the capture
 * what was said at the microphone, and a capture that is not there simply does
 * not hear about it. Nothing here may throw into the voice path -- an exception
 * on this seam would cost a user their Phoenix turn to annotate a recording,
 * which is exactly backwards.
 *
 * The routing question this answers is "which capture?", and the answer is the
 * DEVICE the socket declared. A socket that declared none contributes nothing,
 * because guessing would attribute one room's conversation to another room's
 * recording.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';

import {
  createCapture, updateCapture, readCaptureEvents,
} from '../scripts/dashboard/server/lib/capture-store.js';
import { createCaptureMarkerTap } from '../scripts/dashboard/server/lib/capture-marker-tap.js';

function dir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tap-'));
}

const QUIET = { log: () => {}, warn: () => {}, error: () => {} };

test('a final from a device with a live capture becomes a user-turn marker', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onSttResult({ type: 'stt_final', text: 'what is on my calendar' });

  const events = readCaptureEvents(capturesDir, capture.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'phoenix_user_turn');
  assert.equal(events[0].text, 'what is on my calendar');
});

test('a PARTIAL is not a marker -- only the settled turn is', () => {
  // Partials are revised as the model hears more. Writing them would fill
  // events.jsonl with half-heard fragments of the same sentence.
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onSttResult({ type: 'stt_partial', text: 'what is on my' });

  assert.deepEqual(readCaptureEvents(capturesDir, capture.id), []);
});

test('an EMPTY final is not a marker either', () => {
  // A final is always emitted at a turn's end, even with no words (that is what
  // releases the microphone claim). An empty marker would say nothing and would
  // sit in the middle of the transcript saying it.
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onSttResult({ type: 'stt_final', text: '   ' });

  assert.deepEqual(readCaptureEvents(capturesDir, capture.id), []);
});

test('what this socket asked to SPEAK becomes a reply marker', () => {
  // Attributed by construction: the text this connection is reading aloud is
  // what this device's speaker plays, and therefore what this device's capture
  // mic will pick up. No guessing which client a broadcast reply belonged to.
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onOutgoing({ type: 'tts_speak', text: 'you have two meetings' });

  const events = readCaptureEvents(capturesDir, capture.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'phoenix_reply');
  assert.equal(events[0].text, 'you have two meetings');
});

test('a reply spoken AS IT IS WRITTEN marks each pushed piece, and only the pushes', () => {
  // tts_stream (2026-10-07) speaks a reply sentence by sentence, so each push is
  // what the speaker plays at that moment. open and end carry no words.
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onOutgoing({ type: 'tts_stream', op: 'open', ttsSessionId: 's' });
  tap.onOutgoing({ type: 'tts_stream', op: 'push', ttsSessionId: 's', text: 'let me check' });
  tap.onOutgoing({ type: 'tts_stream', op: 'push', ttsSessionId: 's', text: '  ' });
  tap.onOutgoing({ type: 'tts_stream', op: 'push', ttsSessionId: 's', text: 'two meetings' });
  tap.onOutgoing({ type: 'tts_stream', op: 'end', ttsSessionId: 's' });

  const events = readCaptureEvents(capturesDir, capture.id);
  assert.deepEqual(events.map((e) => [e.type, e.text]),
    [['phoenix_reply', 'let me check'], ['phoenix_reply', 'two meetings']]);
});

test('a message that is not a speak request is ignored', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onOutgoing({ type: 'tts_stop' });
  tap.onOutgoing({ type: 'prompt', text: 'typed, not spoken' });

  assert.deepEqual(readCaptureEvents(capturesDir, capture.id), []);
});

test('a device with no live capture drops markers silently', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });
  updateCapture(capturesDir, capture.id, { status: 'ended', endReason: 'user' });

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  tap.onSttResult({ type: 'stt_final', text: 'nobody is recording this' });

  assert.deepEqual(readCaptureEvents(capturesDir, capture.id), [],
    'an ended capture is not annotated after the fact');
});

test('a socket that declared no device contributes nothing, and says so ONCE', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });

  const logged = [];
  const tap = createCaptureMarkerTap({
    capturesDir, deviceId: null, log: { ...QUIET, log: (m) => logged.push(m) },
  });
  tap.onSttResult({ type: 'stt_final', text: 'whose room is this' });
  tap.onSttResult({ type: 'stt_final', text: 'still nobody knows' });
  tap.onOutgoing({ type: 'tts_speak', text: 'and nor do i' });

  assert.deepEqual(readCaptureEvents(capturesDir, capture.id), [],
    'guessing would attribute one room to another room recording');
  assert.equal(logged.length, 1, 'noted once per connection, not once per turn');
});

test('a corrupt capture record drops the marker, it does not raise', () => {
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });
  fs.writeFileSync(path.join(capturesDir, capture.id, 'capture.json'), '{ torn');

  const tap = createCaptureMarkerTap({ capturesDir, deviceId: 'dev-desk', log: QUIET });
  assert.doesNotThrow(() => tap.onSttResult({ type: 'stt_final', text: 'still fine' }));
});

test('a failed WRITE never escapes into the voice path, and is reported', () => {
  // This runs inside the live socket's own handlers. An exception here would
  // cost the user their Phoenix turn in order to annotate a recording, which is
  // exactly backwards -- the capture is the passenger, not the driver.
  const capturesDir = dir();
  const capture = createCapture(capturesDir,
    { deviceId: 'dev-desk', deviceName: 'Desk PC', sources: 'mic' });
  // A directory where the append expects a file: the write throws EISDIR, which
  // stands in for the real cases (a full disk, EACCES, a lost network share).
  fs.mkdirSync(path.join(capturesDir, capture.id, 'events.jsonl'));

  const errors = [];
  const tap = createCaptureMarkerTap({
    capturesDir, deviceId: 'dev-desk', log: { ...QUIET, error: (m) => errors.push(m) },
  });

  assert.doesNotThrow(() => tap.onSttResult({ type: 'stt_final', text: 'still fine' }));
  assert.equal(errors.length, 1, 'reported rather than swallowed silently');
});
