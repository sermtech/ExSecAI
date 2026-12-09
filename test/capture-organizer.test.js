/**
 * RED phase for Captures -- the incremental organizer and the digest.
 * Covers AC12 from docs/plans/2026-07-30-captures-acceptance.md.
 *
 * The agent is INJECTED. Nothing here calls a model: what is being pinned is
 * that the pass is bounded (a 16-hour transcript is ~190k tokens and must never
 * become one call), that it cannot run ahead of transcription, and that running
 * it twice does not duplicate or destroy notes.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { updateCapture, updateTrack, readCapture, appendCaptureEvent }
  from '../scripts/dashboard/server/lib/capture-store.js';
import {
  organizeCeilingMs, planOrganizeChunks, organizeCapture, buildDigest,
} from '../scripts/dashboard/server/lib/capture-organizer.js';
import { tmpDir, mkCapture as mk } from './helpers/capture-fixtures.js';

const MIN = 60_000;

/** Write transcript rows for a track: one row per minute of `minutes`. */
function seedTranscript(dir, id, trackId, minutes) {
  const tDir = path.join(dir, id, 'transcript');
  fs.mkdirSync(tDir, { recursive: true });
  const rows = [];
  for (let i = 0; i < minutes; i++) {
    rows.push(JSON.stringify({ t0: i * MIN, t1: (i + 1) * MIN, text: `minute ${i}` }));
  }
  fs.writeFileSync(path.join(tDir, `${trackId}.jsonl`), rows.join('\n') + '\n');
}

/** An agent that records what it was asked and answers with a note block. */
function recordingAgent() {
  const calls = [];
  return {
    calls,
    run: async (prompt) => {
      calls.push(prompt);
      return `## block ${calls.length}\n- an idea`;
    },
  };
}

// --- the ceiling: never organize past transcription ------------------------

test('AC12 the ceiling is the MINIMUM transcribedThroughMs across lanes', () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  updateTrack(dir, c.id, mic.trackId, { transcribedThroughMs: 60 * MIN });
  updateTrack(dir, c.id, sys.trackId, { transcribedThroughMs: 20 * MIN });
  assert.equal(organizeCeilingMs(readCapture(dir, c.id)), 20 * MIN,
    'organizing past a lane would silently omit one side of the conversation');
});

test('AC12 an ENDED, fully transcribed lane stops capping the ceiling', () => {
  // The screen share stops at 30 minutes; the microphone runs to 60. The system
  // lane's watermark can NEVER advance past 30 again, so a plain
  // min(transcribedThroughMs) would pin the ceiling at 30 minutes forever and
  // the last half hour of the meeting would never be organized. A finished,
  // fully-transcribed lane has nothing left to contribute and stops voting.
  const dir = tmpDir('cap-org-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  updateTrack(dir, c.id, mic.trackId, { transcribedThroughMs: 60 * MIN });
  updateTrack(dir, c.id, sys.trackId, {
    status: 'stopped', endedAtMs: 30 * MIN, transcribedThroughMs: 30 * MIN,
  });
  assert.equal(organizeCeilingMs(readCapture(dir, c.id)), 60 * MIN);
});

test('AC12 an ended lane that is NOT fully transcribed still caps the ceiling', () => {
  // The distinction the test above turns on: ended is not the same as done. The
  // 25-30 minute stretch of that lane exists and has not been transcribed, so
  // organizing past 25 minutes would omit it.
  const dir = tmpDir('cap-org-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  updateTrack(dir, c.id, mic.trackId, { transcribedThroughMs: 60 * MIN });
  updateTrack(dir, c.id, sys.trackId, {
    status: 'stopped', endedAtMs: 30 * MIN, transcribedThroughMs: 25 * MIN,
  });
  assert.equal(organizeCeilingMs(readCapture(dir, c.id)), 25 * MIN);
});

// --- bounding: no single call may carry the whole day ----------------------

test('AC12 planOrganizeChunks bounds each call and the number of calls', () => {
  const rows = [];
  for (let i = 0; i < 360; i++) rows.push({ t0: i * MIN, t1: (i + 1) * MIN, text: `m${i}` });
  const chunks = planOrganizeChunks(rows, {
    fromMs: 0, toMs: 360 * MIN, chunkMs: 30 * MIN, maxCalls: 4,
  });
  assert.equal(chunks.length, 4, 'a 6-hour backlog is drained over ticks, not in one go');
  for (const ch of chunks) {
    assert.ok(ch.toMs - ch.fromMs <= 30 * MIN);
    assert.ok(ch.rows.length <= 30);
  }
  assert.equal(chunks[0].fromMs, 0);
  assert.equal(chunks[3].toMs, 120 * MIN, 'the tick stops at 4 chunks; the rest waits');
});

test('AC12 planOrganizeChunks returns nothing when there is nothing new', () => {
  const rows = [{ t0: 0, t1: MIN, text: 'a' }];
  assert.deepEqual(planOrganizeChunks(rows, {
    fromMs: MIN, toMs: MIN, chunkMs: 30 * MIN, maxCalls: 4,
  }), []);
});

// --- the pass itself -------------------------------------------------------

test('AC12 organizeCapture appends time-headed blocks and advances the watermark', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 60);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 60 * MIN });
  const agent = recordingAgent();

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });

  const notes = fs.readFileSync(path.join(dir, c.id, 'notes.md'), 'utf8');
  assert.match(notes, /## block 1/);
  assert.equal(agent.calls.length, 2, '60 minutes at 30-minute chunks');
  assert.equal(readCapture(dir, c.id).organizedThroughMs, 60 * MIN);
});

test('AC12 organizing never runs past the slower lane', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir, { sources: 'both' });
  const [mic, sys] = c.tracks;
  seedTranscript(dir, c.id, mic.trackId, 60);
  seedTranscript(dir, c.id, sys.trackId, 20);
  updateTrack(dir, c.id, mic.trackId, { transcribedThroughMs: 60 * MIN });
  updateTrack(dir, c.id, sys.trackId, { transcribedThroughMs: 20 * MIN });
  const agent = recordingAgent();

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });

  assert.equal(readCapture(dir, c.id).organizedThroughMs, 20 * MIN);
});

test('AC12 running it twice appends nothing and moves nothing', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 30);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 30 * MIN });
  const agent = recordingAgent();

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });
  const first = fs.readFileSync(path.join(dir, c.id, 'notes.md'), 'utf8');
  const callsAfterFirst = agent.calls.length;

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });

  assert.equal(fs.readFileSync(path.join(dir, c.id, 'notes.md'), 'utf8'), first);
  assert.equal(agent.calls.length, callsAfterFirst, 'no agent call for an empty span');
});

test('AC12 a crash between the note and the watermark DUPLICATES, never loses', async () => {
  // REWRITTEN. This previously asserted that notes.md did not exist when the
  // agent was called -- which is true under BOTH orderings on a fresh capture,
  // so it could not fail and proved nothing about ordering.
  //
  // Instead, reconstruct the exact post-crash state: notes were appended, the
  // process died before the watermark moved. The next run must re-organize that
  // span, producing a SECOND visible block rather than skipping it. A duplicate
  // a user can see and delete beats a hole they never learn about.
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 30);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 30 * MIN });
  const agent = recordingAgent();

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });
  const afterFirst = fs.readFileSync(path.join(dir, c.id, 'notes.md'), 'utf8');
  assert.equal(afterFirst.match(/## block/g).length, 1);
  assert.equal(readCapture(dir, c.id).organizedThroughMs, 30 * MIN);

  // The crash: notes on disk, watermark never advanced.
  updateCapture(dir, c.id, { organizedThroughMs: 0 });

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });

  const afterSecond = fs.readFileSync(path.join(dir, c.id, 'notes.md'), 'utf8');
  assert.equal(afterSecond.match(/## block/g).length, 2,
    'the span is organized again -- visibly duplicated, not silently skipped');
  assert.ok(afterSecond.startsWith(afterFirst),
    'the original block is intact; nothing was rewritten');
});

test('AC12 the agent is given the tail of existing notes, to continue a topic', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 60);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 60 * MIN });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), '## 09:00-09:30\n- an open topic\n');
  updateCapture(dir, c.id, { organizedThroughMs: 30 * MIN });
  const agent = recordingAgent();

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });

  assert.match(agent.calls[0], /an open topic/,
    'a topic spanning a chunk boundary must be extendable, not restarted');
});

test('the organizer SEES the Phoenix markers, or its [phoenix] prompt rule is dead', async () => {
  // buildPrompt instructs the model to prefer a [phoenix] line over the mic
  // lane's far-field copy of the same exchange -- but the rows were read without
  // includeEvents, so no [phoenix] line could ever reach the prompt and the
  // instruction was about input that did not exist. The notes then kept the
  // muddy far-field transcription of every Phoenix exchange.
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 10);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 10 * MIN });
  appendCaptureEvent(dir, c.id,
    { type: 'phoenix_user_turn', text: 'what is on my calendar' },
    { now: c.startedAtMs + 2 * MIN });
  const agent = recordingAgent();

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });

  assert.match(agent.calls[0], /\[phoenix\] what is on my calendar/);
});

// --- destructive vs non-destructive ---------------------------------------

test('AC12 re-organize from scratch ARCHIVES notes before resetting', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 30);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 30 * MIN });
  const agent = recordingAgent();
  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4 });
  const original = fs.readFileSync(path.join(dir, c.id, 'notes.md'), 'utf8');

  await organizeCapture(dir, c.id, { agent, chunkMs: 30 * MIN, maxCalls: 4, fromScratch: true });

  assert.equal(fs.readFileSync(path.join(dir, c.id, 'notes-1.md'), 'utf8'), original,
    'the default button must never destroy notes; this one archives first');
  assert.ok(fs.existsSync(path.join(dir, c.id, 'notes.md')));
});

// --- the digest ------------------------------------------------------------

test('AC12 the digest reads notes, NEVER raw transcript', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  seedTranscript(dir, c.id, c.tracks[0].trackId, 30);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 30 * MIN });
  updateCapture(dir, c.id, { organizedThroughMs: 30 * MIN });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), '## 09:00\n- the note\n');
  const agent = recordingAgent();

  // The range is REAL epoch time, selecting captures whose span overlaps it --
  // it was written as 0..60min, which as epoch ms is an hour in 1970 and would
  // have selected nothing, letting the assertions below pass vacuously against
  // an agent that was never called with anything.
  const around = { fromMs: c.startedAtMs - MIN, toMs: c.startedAtMs + 60 * MIN };
  await buildDigest(dir, { agent, ...around });

  assert.equal(agent.calls.length, 1, 'the capture really was selected');
  assert.match(agent.calls[0], /the note/);
  assert.doesNotMatch(agent.calls[0], /minute 3/, 'raw transcript must not reach the digest');
});

test('AC12 the digest ignores captures outside the range', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir);
  updateCapture(dir, c.id, { status: 'ended', endReason: 'user' });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), '## 09:00\n- the note\n');
  const agent = recordingAgent();

  const out = await buildDigest(dir, {
    agent, fromMs: c.startedAtMs - 10 * 24 * 60 * MIN, toMs: c.startedAtMs - 9 * 24 * 60 * MIN,
  });

  assert.deepEqual(out.captures, []);
  assert.doesNotMatch(agent.calls[0], /the note/);
});

test('AC12 the digest names a capture whose notes lag, rather than blocking', async () => {
  const dir = tmpDir('cap-org-');
  const c = mk(dir, { deviceName: 'Desk PC' });
  seedTranscript(dir, c.id, c.tracks[0].trackId, 60);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 60 * MIN });
  updateCapture(dir, c.id, { organizedThroughMs: 10 * MIN });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), '## 09:00\n- partial\n');

  const out = await buildDigest(dir, {
    agent: recordingAgent(),
    fromMs: c.startedAtMs - MIN, toMs: c.startedAtMs + 60 * MIN,
  });

  assert.ok(out.incomplete.length >= 1);
  assert.match(out.incomplete[0], /Desk PC/);
  assert.ok(out.text, 'the digest still ships');
});

test('the digest NEVER organizes as a side effect, whatever the caller forgot to pass', async () => {
  // buildDigest used to take a `catchUp` option DEFAULTING TO TRUE, and that
  // path called organizeCapture directly -- bypassing the shared organize lock
  // both real callers go through, so a scheduled digest could collide with a
  // user's Organize click and append the same span twice. Both shipped callers
  // passed `catchUp: false` explicitly; the default-true branch was reachable
  // only by a future caller omitting the option, which is exactly who this test
  // is for. A digest is a READ of what the notes already say; the lag is NAMED.
  const dir = tmpDir('cap-org-');
  const c = mk(dir, { deviceName: 'Desk PC' });
  seedTranscript(dir, c.id, c.tracks[0].trackId, 60);
  updateTrack(dir, c.id, c.tracks[0].trackId, { transcribedThroughMs: 60 * MIN });
  updateCapture(dir, c.id, { organizedThroughMs: 10 * MIN });
  fs.writeFileSync(path.join(dir, c.id, 'notes.md'), '## 09:00\n- partial\n');
  const agent = recordingAgent();

  const out = await buildDigest(dir, {
    agent, fromMs: c.startedAtMs - MIN, toMs: c.startedAtMs + 60 * MIN,
  });

  assert.equal(agent.calls.length, 1, 'one digest call, zero organize calls');
  assert.equal(readCapture(dir, c.id).organizedThroughMs, 10 * MIN,
    'the organize watermark did not move');
  assert.ok(out.incomplete.length >= 1, 'the lag is named instead of silently paid for');
});
