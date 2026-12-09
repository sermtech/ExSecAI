/**
 * capture-summary.js -- the bounded view of every capture.
 *
 * This is what the `captures` stream topic carries and what the Captures inbox
 * lists. It exists because the full record does not fit the job: `capture.json`
 * grows a segment entry every time a segment rolls, and the topic is recomputed
 * on the chunk heartbeat, so streaming whole records would put every segment of
 * every capture on the wire every few seconds -- on the ONE multiplexed SSE
 * connection the whole app shares (six per origin, and they are also what a
 * lazy route chunk has to queue behind).
 *
 * So a summary row is FLAT and DERIVED: no `tracks`, no `segments`, and every
 * question a surface actually asks -- is this live, how far behind is
 * transcription, has a lane been interrupted, has the audio expired, are there
 * notes yet -- answered here rather than by a follow-up request per capture. The
 * detail view reads the full record by id.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { listCaptures, listCapturesAsync } from './capture-store.js';
import { organizeCeilingMs } from './capture-organizer.js';

const LIVE = new Set(['recording', 'ending']);

/**
 * How long this capture's timeline is.
 *
 * A live one is as long as it has been running -- the wall clock is the only
 * honest answer while audio is still arriving. An ended one is measured from the
 * AUDIO (`endedAtMs` per track, which is capture-relative), not from the clock:
 * reading it off `endedAt` would be the same number today and would keep growing
 * for a capture whose device died before the record was finalized.
 */
function durationMs(capture, nowMs) {
  if (LIVE.has(capture.status)) return Math.max(0, nowMs - (capture.startedAtMs ?? 0));
  const ends = (capture.tracks || []).map(t => t.endedAtMs ?? 0);
  return ends.length ? Math.max(...ends) : 0;
}

function notesPath(capturesDir, capture) {
  return path.join(capturesDir, capture.id, 'notes.md');
}

/**
 * One row. Kept deliberately small -- see the header before adding a field, and
 * add it to the detail record instead if it is per-track or per-segment.
 */
function summarize(capture, nowMs, hasNotes) {
  const tracks = capture.tracks || [];
  const lanes = [];
  for (const t of tracks) if (!lanes.includes(t.lane)) lanes.push(t.lane);

  // Only segments that ever took a byte can expire: a rolled-but-empty one is
  // never stamped `audioDeletedAt`, so counting it would keep every capture that
  // has one permanently un-expired.
  const segments = tracks.flatMap(t => t.segments || []).filter(s => s.lastSeq >= 0);
  const total = durationMs(capture, nowMs);
  const transcribed = capture.transcribedThroughMs ?? 0;

  return {
    id: capture.id,
    deviceId: capture.deviceId,
    deviceName: capture.deviceName,
    groupId: capture.groupId ?? null,
    sources: capture.sources,
    status: capture.status,
    endReason: capture.endReason ?? null,
    keep: !!capture.keep,
    title: capture.title ?? null,
    engine: capture.engine ?? null,
    language: capture.language ?? null,
    startedAt: capture.startedAt,
    startedAtMs: capture.startedAtMs ?? 0,
    endedAtMs: capture.endedAtMs ?? null,

    live: LIVE.has(capture.status),
    lanes,
    recordingLanes: tracks.filter(t => t.status === 'recording').length,
    // Lanes whose device has gone quiet while the server still waits for it
    // (non-terminal, up to the offline window). `live` with `recordingLanes: 0`
    // and `stalledLanes > 0` means "this device is offline, holding audio".
    stalledLanes: tracks.filter(t => t.status === 'stalled').length,
    // A hole in the audio is a fact about the RECORDING, not an error state, so
    // it travels with the row and the page can warn without fetching the record.
    interrupted: tracks.some(t => t.status === 'interrupted'),

    durationMs: total,
    transcribedThroughMs: transcribed,
    lagMs: Math.max(0, total - transcribed),
    // How many windows the model refused. A capture can be fully "transcribed"
    // and completely blank -- a failed window still advances the watermark --
    // so this is the only thing that tells the difference between a silent room
    // and a broken engine.
    failedWindows: capture.failedWindows ?? 0,

    organizedThroughMs: capture.organizedThroughMs ?? 0,
    organizedAt: capture.organizedAt ?? null,
    organizeCeilingMs: organizeCeilingMs(capture),
    hasNotes,

    // False when there was never any audio: a capture that recorded nothing has
    // had nothing deleted, and saying "audio expired" would report a loss that
    // did not happen.
    audioExpired: segments.length > 0 && segments.every(s => !!s.audioDeletedAt),
  };
}

/**
 * Every capture as a summary row, newest first.
 *
 * @param {string} capturesDir
 * @param {{now?: number}} [opts]
 * @returns {object[]}
 */
export function summarizeCaptures(capturesDir, opts = {}) {
  const nowMs = opts.now ?? Date.now();
  // listCaptures already sorts newest-first and skips a corrupt record rather
  // than throwing, which is what keeps one bad file from blanking the page.
  return listCaptures(capturesDir).map(c =>
    summarize(c, nowMs, fs.existsSync(notesPath(capturesDir, c))));
}

/** summarizeCaptures with no synchronous fs call, for request and stream paths. */
export async function summarizeCapturesAsync(capturesDir, opts = {}) {
  const nowMs = opts.now ?? Date.now();
  const captures = await listCapturesAsync(capturesDir);
  return Promise.all(captures.map(async c =>
    summarize(c, nowMs, await fsp.access(notesPath(capturesDir, c)).then(() => true, () => false))));
}
