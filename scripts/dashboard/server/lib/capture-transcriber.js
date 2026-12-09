/**
 * capture-transcriber.js -- deriving the transcription backlog, doing a bounded
 * amount of it, and moving the watermarks.
 *
 * THE QUEUE IS DERIVED, NEVER STORED. What needs transcribing is always
 * recomputed from what is on disk: the segments a track holds, how long each one
 * is, and how far that track's watermark has reached. A stored queue would have
 * to survive restarts, stay consistent with the record, and be repaired when it
 * did not -- and the record already knows the answer. A server restart therefore
 * costs nothing here: the next tick recomputes the same work.
 *
 * The ffprobe / ffmpeg / worker calls are INJECTED. The bookkeeping in this file
 * is where the silent failures live, and it must be testable without a model, a
 * GPU or a media file.
 *
 * WHY THE WATERMARKS ARE THE DANGEROUS PART. `transcribedThroughMs` is what
 * retention guard 3 keys on: audio beyond it is never deleted. Advance it past
 * audio that was not really transcribed and that audio becomes eligible for
 * deletion -- unrecoverable, because audio is the only source of truth and a
 * transcript can be regenerated from it but never the reverse. Leave it short
 * and the capture is never cleaned up and never finishes organizing. So it moves
 * exactly once per accepted window, and the capture-level figure is the MINIMUM
 * across lanes rather than the maximum.
 */
import fs from 'fs';
import path from 'path';
import {
  readCapture, listCaptures, updateCapture, resolveSegmentPath,
} from './capture-store.js';
import { planWindows, acceptSegments, WINDOW_SEC, OVERLAP_SEC } from './capture-transcribe.js';

/** MediaRecorder timeslice. The audio a chunk carries ENDS when it arrives. */
export const DEFAULT_CHUNK_MS = 10_000;

/** Windows per tick. Bounded so one capture cannot monopolize the worker. */
export const DEFAULT_MAX_WINDOWS = 6;

/**
 * Where a segment begins on the capture's timeline.
 *
 * The first segment of a track begins when the TRACK does. For a lane the
 * capture opened at create time that is time zero. For one opened later by
 * `addTrack` -- the recovery path a reaped track and `resume()` both take -- it
 * is `addedAtMs`, and anchoring it at zero instead is how a lane that came back
 * forty minutes into a meeting had its rows interleaved on top of what was said
 * at the beginning. The discriminator is `addedAtMs`, not the position of the
 * track in the array: `sources: 'both'` opens TWO tracks at create time and both
 * of them start at zero.
 *
 * A later segment of a track exists because something interrupted the recording
 * -- a sleep, a crash, a lost chunk -- and the size of that gap is genuinely
 * unknown, so it is measured rather than assumed: its first chunk ARRIVED at a
 * known server time and carries roughly the `chunkMs` of audio before that.
 *
 * A DEVICE-PLACED segment (`anchorSource: 'device'`, opened while the device was
 * offline) is measured the same way from `deviceStartAtMs` instead -- the server
 * time at which its first chunk ENDED recording, from the device clock
 * calibrated on the request that opened it. Its arrival time says only when the
 * network came back, so audio from minute 40 of an outage would otherwise land
 * wherever the upload did. A record without `anchorSource` is placed exactly as
 * it always was.
 *
 * Clamped to the previous segment's end. A late first chunk could otherwise
 * place a segment BEFORE the one it follows, and the merged transcript would
 * interleave into nonsense.
 *
 * @param {object} capture
 * @param {object} track
 * @param {number} index - position of the segment within the track
 * @param {{chunkMs?: number}} [opts]
 * @returns {number}
 */
export function anchorForSegment(capture, track, index, opts = {}) {
  const chunkMs = opts.chunkMs ?? DEFAULT_CHUNK_MS;
  const segment = track.segments[index];

  if (index === 0) {
    // An original lane runs from the top of the capture. Deliberately NOT
    // derived from its first chunk: that chunk can be minutes late (a device
    // that started offline, a slow first upload) and using it would push the
    // start of the recording forward by however long the network took.
    if (track.addedAtMs == null) return 0;
    // A track opened mid-capture begins when it was opened. `addedAtMs` rather
    // than the first chunk for the same reason -- the request that opened it is
    // the moment the new recorder started, and it is immune to upload latency.
    return Math.max(0, track.addedAtMs - (capture.startedAtMs ?? 0));
  }

  const prev = track.segments[index - 1];
  const prevEnd = (prev.anchorMs ?? 0) + (prev.durMs ?? 0);

  const firstAudioEndedAt = segment.anchorSource === 'device'
    ? segment.deviceStartAtMs
    : segment.firstChunkAt;
  if (firstAudioEndedAt == null) return prevEnd;
  const arrived = firstAudioEndedAt - (capture.startedAtMs ?? 0);
  return Math.max(prevEnd, Math.max(0, arrived - chunkMs));
}

/**
 * Every window still owed, across every lane of one capture.
 *
 * A segment whose duration has not been MEASURED yields nothing: its length is
 * not guessed at, because a wrong length would put every word in it at the wrong
 * time. transcribeCapture measures first, then re-plans.
 *
 * @param {object} capture
 * @param {{windowSec?: number, overlapSec?: number}} [opts]
 * @returns {Array<{trackId: string, segId: string, index: number, startMs: number,
 *   endMs: number, absStartMs: number, absEndMs: number, isFirst: boolean}>}
 *   `startMs`/`endMs` are offsets WITHIN the segment (what ffmpeg is asked to
 *   cut); `absStartMs`/`absEndMs` are the same window on the capture's timeline
 *   (what the transcript rows and the watermark use).
 */
export function planCaptureWork(capture, opts = {}) {
  const windowSec = opts.windowSec ?? WINDOW_SEC;
  const overlapSec = opts.overlapSec ?? OVERLAP_SEC;
  const out = [];

  for (const track of capture.tracks || []) {
    const through = track.transcribedThroughMs ?? 0;
    track.segments.forEach((segment, index) => {
      if (segment.audioDeletedAt) return;          // the audio is gone
      if (!segment.durMs) return;                  // not measured yet
      const anchor = segment.anchorMs ?? 0;

      // RESUME the grid where this lane's watermark reached, less one overlap,
      // instead of laying it out from zero and dropping what is already covered.
      // The two agree exactly in ordinary operation -- window k+1 begins at
      // `end_k - overlap`, which is what this computes -- and they differ in the
      // one case that matters: a segment that has GROWN since it was last
      // planned. Laid out from zero, its final window widens and re-claims the
      // span the narrower version committed, so those phrases appear twice.
      const pendingFrom = Math.max(0, through - anchor - overlapSec * 1000);

      for (const w of planWindows(segment.durMs, { windowSec, overlapSec, fromMs: pendingFrom })) {
        const absEnd = anchor + w.endMs;
        if (absEnd <= through) continue;           // already covered
        out.push({
          trackId: track.trackId,
          segId: segment.segId,
          index,
          startMs: w.startMs,
          endMs: w.endMs,
          absStartMs: anchor + w.startMs,
          absEndMs: absEnd,
          isFirst: w.isFirst,
        });
      }
    });
  }
  return out;
}

function transcriptPath(capturesDir, captureId, trackId) {
  return path.join(capturesDir, captureId, 'transcript', `${trackId}.jsonl`);
}

/**
 * Append accepted rows to a track's transcript.
 *
 * THE FILE IS APPEND-ORDERED, NOT TIME-ORDERED, and consumers must sort --
 * readTranscriptRows does. Ownership is decided by a segment's MIDPOINT, which
 * does not make `t0` monotonic across a window boundary: a phrase spanning the
 * boundary whose midpoint falls just past it belongs to the LATER window, yet
 * starts slightly before the earlier window's final phrase. Observed for real,
 * not theorised (test/manual/capture-pipeline-smoke.mjs). Append-only is what
 * keeps a committed row from ever being rewritten, so the ordering is the price
 * and sorting on read is the payment.
 */
function appendRows(capturesDir, captureId, trackId, rows) {
  if (!rows.length) return;
  const file = transcriptPath(capturesDir, captureId, trackId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

/** Recompute the capture-level watermark: the SLOWEST lane governs. */
function captureWatermark(capture) {
  const tracks = capture.tracks || [];
  if (!tracks.length) return 0;
  return Math.min(...tracks.map(t => t.transcribedThroughMs ?? 0));
}

/**
 * Persist a track's watermark and re-derive the capture's from every lane.
 *
 * Done in ONE write so the two can never disagree on disk -- and they must not,
 * because the capture-level figure is what guards deletion while the per-track
 * ones are what gate organizing.
 */
function advanceWatermark(capturesDir, captureId, trackId, throughMs) {
  // RE-READ. A tick holds its `capture` across ffprobe, ffmpeg and a model --
  // minutes of awaits -- and nextCaptureForTranscription deliberately prefers a
  // RECORDING capture, so the one being transcribed is usually the one still
  // receiving uploads. Writing back the snapshot's whole `tracks` array would
  // erase every appendChunk and rollSegment that landed meanwhile: the rolled
  // segment's .webm would stay on disk, counted against the disk ceiling,
  // referenced by nothing, never transcribed and unreachable by the retention
  // sweep; and a reverted lastSeq would make the device's next chunk look like a
  // gap. So this touches ONE field of ONE track on the CURRENT record.
  const fresh = readCapture(capturesDir, captureId);
  if (!fresh) return null;
  const track = fresh.tracks.find(t => t.trackId === trackId);
  if (!track) return fresh;
  track.transcribedThroughMs = Math.max(track.transcribedThroughMs ?? 0, throughMs);
  return updateCapture(capturesDir, captureId, {
    tracks: fresh.tracks,
    transcribedThroughMs: captureWatermark(fresh),
  });
}

/**
 * Copy the durations and anchors just measured onto the CURRENT record, matched
 * by segment id.
 *
 * Narrow on purpose. Only `durMs`, `durBytes` and `anchorMs` move across, so a
 * segment that appeared while the probes were running keeps everything about it,
 * and a `lastSeq` or `bytes` bumped meanwhile is not reverted. Anything not in
 * the fresh record is dropped rather than reinstated: if a segment vanished, the
 * record that says so is newer than the snapshot that says otherwise.
 *
 * A measurement may only ever REPLACE one taken from fewer bytes. Duration is
 * monotonic for an append-only file, so a shorter answer can only mean a stale
 * snapshot -- two passes overlapping, or a probe that read the file before a
 * chunk landed -- and accepting one would shorten a segment's known end, which
 * is the shape that lets retention delete audio nobody transcribed.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {object} snapshot - the measured, possibly stale capture
 * @returns {object} the persisted capture
 */
function persistMeasurements(capturesDir, id, snapshot) {
  const fresh = readCapture(capturesDir, id);
  if (!fresh) return snapshot;

  for (const track of fresh.tracks) {
    const from = snapshot.tracks.find(t => t.trackId === track.trackId);
    if (!from) continue;
    for (const segment of track.segments) {
      const measured = from.segments.find(s => s.segId === segment.segId);
      if (!measured || !measured.durMs) continue;
      if (segment.durMs && (measured.durBytes ?? 0) <= (segment.durBytes ?? 0)) continue;
      segment.durMs = measured.durMs;
      segment.durBytes = measured.durBytes;
      segment.anchorMs = measured.anchorMs;
      // BACKFILL the byte count a pre-`bytes` record never had, from what the
      // probe actually read. `max` rather than assignment because a record that
      // was still RECORDING when this code first ran has a live count that
      // started from zero and therefore UNDERSTATES the file -- taking the
      // larger of the two converges both cases in one tick, where assigning
      // either one alone would leave `bytes` and `durBytes` permanently apart
      // and re-probe the segment on every tick forever.
      if ((segment.bytes ?? 0) < (measured.durBytes ?? 0)) segment.bytes = measured.durBytes;
    }
    extendTerminalTrackEnd(track);
  }
  return updateCapture(capturesDir, id, { tracks: fresh.tracks });
}

/** Track statuses from which no further audio can arrive by the ordinary path. */
const TRACK_TERMINAL = new Set(['stopped', 'interrupted']);

/**
 * Does this segment's measurement still cover everything it holds?
 *
 * ONE statement of the rule, because two places act on it and they must not
 * drift: `measureSegments` decides what to probe, and `captureNeedsTranscription`
 * decides whether the capture is worth picking up at all. If the second said no
 * while the first would have said yes, the capture is never picked, never
 * re-measured, and the rest of the recording is never read. `durBytes` is what
 * the last probe saw and `bytes` is what has arrived since -- see the two call
 * sites for what each of them costs when it is wrong.
 *
 * A MISSING `bytes` IS NOT ZERO BYTES, and reading it as one was a defect in the
 * fix that introduced these fields. Records written before they existed have
 * neither, so `(bytes ?? 0) !== (durBytes ?? 0)` was `0 !== 0` -- "unchanged
 * forever" -- and the records that needed healing were precisely those old ones.
 * The owner's real 84-minute capture sat with `durMs` frozen at 3.7 minutes and
 * 80.8 minutes nothing had ever read: no tick would pick it up, Re-transcribe
 * only redid the 3.7, and retention counted it fully transcribed and eligible
 * for deletion. A segment that cannot SAY what it holds has to be measured.
 */
function needsMeasuring(segment) {
  if (!segment.durMs) return true;
  if (segment.bytes == null) return true;
  return segment.bytes !== (segment.durBytes ?? 0);
}

/**
 * A dead lane reaches as far as its audio does, not as far as its last on-time
 * chunk did.
 *
 * `endedAtMs` is derived by `updateTrack` from `lastChunkAt` -- the last chunk
 * that arrived BEFORE the track died. That is the honest measure at the moment
 * of death, and it stops being one when a device drains audio it was holding:
 * the file grows past that point, and `organizeCeilingMs` treats a terminal
 * track as finished only once transcription reaches `endedAtMs`, so leaving it
 * short makes organizing stop where the outage started and the drained tail is
 * never turned into notes.
 *
 * Only ever extended. Shortening it would let organizing run past audio that a
 * lane really does hold, which is the failure the ceiling exists to prevent.
 */
function extendTerminalTrackEnd(track) {
  if (!TRACK_TERMINAL.has(track.status)) return;
  const last = track.segments[track.segments.length - 1];
  if (!last || !last.durMs) return;
  const audioEnd = (last.anchorMs ?? 0) + last.durMs;
  if (audioEnd > (track.endedAtMs ?? 0)) track.endedAtMs = audioEnd;
}

/**
 * Give every segment whose length is not currently known a duration and an
 * anchor, in place.
 *
 * "Not currently known" rather than "never measured", and that distinction is
 * the whole function. A capture is transcribed WHILE it records -- see
 * nextCaptureForTranscription, which prefers a recording capture on purpose --
 * so the first tick measures an OPEN segment at whatever length it has reached,
 * typically five minutes. Skipping it thereafter froze that number forever: an
 * hour's recording was planned only to its first five minutes, then
 * captureNeedsTranscription went false and the capture was never picked again,
 * and retention guard 3 computed the segment's end from the stale figure and
 * deleted the whole file at day 7 with the untranscribed remainder in it.
 *
 * So a segment is re-measured exactly while `bytes` has moved past `durBytes` --
 * an open segment on every tick, a closed one never again.
 *
 * `durBytes` is stamped from the count read BEFORE the probe, not after. The
 * file keeps growing during the decode, so the probe's answer covers at least
 * that many bytes and possibly more; recording the smaller number can only cost
 * one extra probe next tick, while recording the larger one would claim the
 * probe had seen bytes it may not have.
 *
 * COST. The first measurement of this was WRONG BY 5x and the correction is why
 * `fromMs` exists. A synthetic 24 kbps sine decoded at 1442x realtime, from
 * which twelve hours looked like the ceiling; REAL SPEECH at 48 kHz decodes at
 * about 300x, and the owner's 84-minute recording takes 16,963 ms to probe --
 * so PROBE_TIMEOUT_MS (30 s, capture-media.js) is a wall at roughly two and a
 * half hours, past which a long recording could never be measured again. Never
 * benchmark this path on a tone.
 *
 * So a segment that already has a duration is re-probed only from that point
 * (`probeDurationMs(file, { fromMs })`), which makes the cost flat at about a
 * second however long the recording runs.
 *
 * Mutates `capture.tracks`; the caller persists what changed.
 *
 * @param {string} capturesDir
 * @param {object} capture
 * @param {{probeDurationMs: (file: string) => Promise<number>, chunkMs: number}} opts
 * @returns {Promise<number>} how many segments gained a duration
 */
async function measureSegments(capturesDir, capture, opts) {
  let measured = 0;
  for (const track of capture.tracks) {
    for (let i = 0; i < track.segments.length; i++) {
      const segment = track.segments[i];
      if (segment.audioDeletedAt) continue;
      if (!needsMeasuring(segment)) continue;
      if (segment.lastSeq < 0) continue;            // empty: nothing to measure
      const file = resolveSegmentPath(capturesDir, capture.id, track.trackId, segment.file);
      if (!file) {
        // The record's own ids failed resolveSegmentPath's checks, so there is
        // no provable path to measure. Said out loud: silently skipping here
        // means this segment is never planned, never transcribed and never
        // reclaimed, and the only symptom would be audio that quietly stays
        // forever.
        console.warn(`[captures] unsafe segment path in ${capture.id}, cannot measure ` +
          `${JSON.stringify(track.trackId)}/${JSON.stringify(segment.file)}`);
        continue;
      }
      if (!fs.existsSync(file)) break;      // bytes not on disk yet: see the break below
      // BACKFILLED from the file when the record cannot say. Only a pre-`bytes`
      // record reaches this, once: after the probe below it has a count and
      // joins the ordinary path. Read BEFORE the probe, like the count that
      // arrives through appendChunk, so it can only be conservative.
      const bytes = segment.bytes ?? fs.statSync(file).size;
      try {
        // MEASURE ONLY WHAT IS NEW. probeDurationMs is a full decode -- the
        // container has no duration to read -- and real speech decodes at about
        // 300x realtime, so re-probing a growing segment from zero costs 17s at
        // 84 minutes and hits PROBE_TIMEOUT_MS (30s) at roughly two and a half
        // hours, after which a long recording could never be measured again.
        // Decoding from the last known duration instead makes the cost flat
        // (~1s) whatever the length. Verified exact, not approximate, against a
        // real 84-minute recording: seeking to 4000s and to 5000s each
        // reproduced the full-decode total to the millisecond.
        const probed = await opts.probeDurationMs(file, { fromMs: segment.durMs || 0 });
        // MONOTONIC. An append-only file cannot get shorter, so a shorter answer
        // means the seek landed past where it was asked to -- and accepting it
        // would shorten a segment's known end, which is the shape that lets
        // retention delete audio nobody transcribed. Keep what we had and try
        // again next tick.
        //
        // And STOP the track here, exactly as the catch below does: a refused
        // measure is a failed measure, and measuring past it would compute the
        // next segment's anchor clamp from this one's stale end and COMMIT it
        // (a measured segment is skipped on every later tick). The real probe
        // cannot actually answer short -- probeDurationMs seeks FROM the known
        // duration and adds what remains, so its floor is the number it was
        // given -- which makes this a guard against a broken or nondeterministic
        // probe implementation, and those must fail the same way a throw does.
        if (probed < (segment.durMs || 0)) {
          console.warn(`[captures] refusing a short re-measure of ${segment.segId} ` +
            `(${probed}ms behind the ${segment.durMs}ms already known), pausing this track`);
          break;
        }
        // Assigned only after the probe RETURNED. Assigning into `segment.durMs`
        // directly would leave a re-measured segment with its old duration and
        // its old durBytes on a throw, which is right -- but a first measurement
        // would be left at 0 either way, so keeping both cases in one shape is
        // what makes the failure path obvious rather than incidental.
        segment.durMs = probed;
        segment.durBytes = bytes;
        segment.anchorMs = anchorForSegment(capture, track, i, { chunkMs: opts.chunkMs });
        measured += 1;
      } catch (err) {
        // STOP this track here. Do NOT move on to the next segment.
        //
        // A segment's anchor is clamped against the previous segment's END, so
        // measuring past an unmeasured one computes that clamp from prevEnd = 0
        // -- indistinguishable from a genuinely zero-length predecessor. The
        // wrong anchor is then COMMITTED and never recomputed, because a
        // measured segment is skipped on every later tick. Its watermark
        // advances past where the earlier segment really sits, so when that one
        // finally measures, planCaptureWork drops all of its windows as "already
        // covered" -- silently, with no failed row. It is then no longer
        // protected by retention guard 3, and the sweep deletes audio nobody
        // ever transcribed. A transient disk hiccup is the whole trigger.
        //
        // Left unmeasured, this segment is simply retried next tick, which is
        // the failure this code is allowed to have.
        console.warn(`[captures] could not measure ${segment.segId}, ` +
          `pausing this track: ${err.message}`);
        break;
      }
    }
  }
  return measured;
}

/**
 * Do a bounded amount of this capture's outstanding transcription.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {object} deps
 * @param {(file: string) => Promise<number>} deps.probeDurationMs
 * @param {(file: string, startMs: number, endMs: number) => Promise<Buffer>} deps.decodeWindow
 * @param {(pcm: Buffer, ctx: object) => Promise<Array>} deps.transcribeWindow
 * @param {number} [deps.windowSec]
 * @param {number} [deps.overlapSec]
 * @param {number} [deps.maxWindows]
 * @param {number} [deps.chunkMs]
 * @returns {Promise<{windows: number, failed: number, measured: number}>}
 */
export async function transcribeCapture(capturesDir, id, deps) {
  const windowSec = deps.windowSec ?? WINDOW_SEC;
  const overlapSec = deps.overlapSec ?? OVERLAP_SEC;
  const maxWindows = deps.maxWindows ?? DEFAULT_MAX_WINDOWS;
  const chunkMs = deps.chunkMs ?? DEFAULT_CHUNK_MS;

  let capture = readCapture(capturesDir, id);
  if (!capture) throw new Error(`capture not found: ${id}`);

  // Measure first, and persist before planning: planCaptureWork yields nothing
  // for a segment of unknown length, so this tick's work depends on it.
  const measured = await measureSegments(capturesDir, capture,
    { probeDurationMs: deps.probeDurationMs, chunkMs });
  // Merge the measurements into a FRESH record rather than writing back the
  // snapshot, for the same reason advanceWatermark re-reads: probeDurationMs is
  // an await of up to 30 seconds per segment, and uploads land during it.
  if (measured) capture = persistMeasurements(capturesDir, id, capture);

  // --- then transcribe.
  const planned = planCaptureWork(capture, { windowSec, overlapSec });
  const work = planned.slice(0, maxWindows);
  if (measured) {
    console.log(`[captures] ${id}: measured ${measured} segment(s), ` +
      `${planned.length} window(s) to do (running ${work.length})`);
  }
  let windows = 0;
  let failed = 0;

  for (const w of work) {
    const track = capture.tracks.find(t => t.trackId === w.trackId);
    const segment = track.segments.find(s => s.segId === w.segId);
    const file = resolveSegmentPath(capturesDir, capture.id, w.trackId, segment.file);
    if (!file) continue;

    try {
      const pcm = await deps.decodeWindow(file, w.startMs, w.endMs);
      const raw = await deps.transcribeWindow(pcm, {
        startMs: w.startMs, endMs: w.endMs, captureId: id, trackId: w.trackId,
      });
      // The overlap is removed HERE, by time, before anything is stored -- so a
      // committed row is never revisited and the file is append-only.
      const accepted = acceptSegments(raw, {
        windowStartMs: w.absStartMs, overlapSec, isFirst: w.isFirst,
      });
      appendRows(capturesDir, id, w.trackId, accepted);
      windows += 1;
    } catch (err) {
      // A failed window is RECORDED as a gap and stepped over. Retrying it
      // forever would wedge the whole capture behind one bad window: the
      // watermark could never advance, organizing would never start, and
      // retention would hold every byte of audio indefinitely. A visible hole is
      // the lesser failure, and it is visible -- the row says so.
      failed += 1;
      console.warn(`[captures] window ${w.absStartMs}ms of ${id} failed: ${err.message}`);
      appendRows(capturesDir, id, w.trackId, [{
        t0: w.absStartMs, t1: w.absEndMs, text: '', failed: true, error: err.message,
      }]);
    }
    // The watermark moves for a FAILED window too, for the reason above.
    capture = advanceWatermark(capturesDir, id, w.trackId, w.absEndMs) ?? capture;
  }

  // COUNTED ON THE RECORD, cumulatively. Without it a user opens a capture,
  // sees an empty transcript, and has nothing to distinguish "the room was
  // silent" from "every window failed" -- which is exactly what a bad language
  // setting produced on 2026-07-30. Narrow re-read for the same reason
  // advanceWatermark re-reads: uploads land during the awaits above.
  if (failed) {
    const fresh = readCapture(capturesDir, id);
    if (fresh) {
      capture = updateCapture(capturesDir, id,
        { failedWindows: (fresh.failedWindows ?? 0) + failed });
    }
  }

  return { windows, failed, measured };
}

/**
 * Throw away this capture's transcript and start it again.
 *
 * A failed window advances the watermark on purpose -- retrying forever wedges
 * the capture, its organizing never starts and retention holds every byte. That
 * is right for ONE bad window and wrong for a bad CONFIGURATION: when every
 * window of a recording failed for a reason that has since been FIXED, the
 * watermark says "done" and the audio sits intact on disk with nothing that will
 * ever look at it again. This is the way back.
 *
 * Deliberately all-or-nothing rather than clever. Keeping the successful rows
 * and redoing only the failed spans means reasoning about partial coverage, and
 * the expensive thing here is the model, not the bookkeeping.
 *
 * Notes are NOT touched. Re-transcribing is about the machine's reading of the
 * audio; notes are what a person keeps, and rebuilding those is the separate,
 * confirmed "Re-organize from scratch".
 *
 * @param {string} capturesDir
 * @param {string} id
 * @returns {object} the updated capture
 */
export function resetTranscription(capturesDir, id) {
  const capture = readCapture(capturesDir, id);
  if (!capture) throw new Error(`capture not found: ${id}`);

  for (const track of capture.tracks || []) {
    track.transcribedThroughMs = 0;
    const file = transcriptPath(capturesDir, id, track.trackId);
    // Removed, not truncated: the file is append-only everywhere else, and a
    // zero-length file would read as a track that has rows and simply none.
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  return updateCapture(capturesDir, id, {
    tracks: capture.tracks,
    transcribedThroughMs: 0,
    failedWindows: 0,
  });
}

/**
 * Is there anything for a transcription tick to do on this capture?
 *
 * TWO conditions, and the second one is why transcription worked in every test
 * and never once in production.
 *
 * `planCaptureWork` skips a segment with no `durMs` ("not measured yet"), and
 * the ONLY thing that measures is `transcribeCapture`. So asking
 * `planCaptureWork(c).length > 0` alone is a deadlock: a freshly recorded
 * capture has no planned work, is therefore never picked, is therefore never
 * measured, and therefore never has planned work. Forever. Observed on the
 * owner's machine 2026-07-30 -- 2.4 MB of audio, 15 chunks, no gaps, an empty
 * transcript directory and `transcribedThroughMs: 0`.
 *
 * UNMEASURED AUDIO IS WORK. A segment counts when it holds bytes (`lastSeq >= 0`
 * -- a rolled-but-empty one holds none), its audio has not expired, and its
 * measurement does not cover everything it now holds. Without those two guards
 * the picker would return the same capture every tick and the pool would spin on
 * nothing.
 *
 * "Does not cover everything it now holds" is the second deadlock, and it is why
 * a live recording used to stop transcribing after its first tick. The open
 * segment HAS a `durMs`, and every window that figure implies has been done, so
 * planCaptureWork returns nothing -- while the last fifty-five minutes sit on
 * disk unread. A segment whose `bytes` have moved past its `durBytes` needs
 * measuring again, and until it is measured nothing can know what work it holds.
 *
 * @param {object} capture
 * @returns {boolean}
 */
export function captureNeedsTranscription(capture) {
  if (planCaptureWork(capture).length > 0) return true;
  return (capture.tracks || []).some(track => (track.segments || []).some(segment => (
    !segment.audioDeletedAt
    && segment.lastSeq >= 0
    && needsMeasuring(segment)
  )));
}

/**
 * Which capture to work on next, or null.
 *
 * A RECORDING capture wins, so a live transcript trails by about one period
 * rather than by however long the backlog is; a finished capture can wait,
 * because nobody is watching it appear. Among equals the oldest goes first, so a
 * backlog drains in the order it accumulated instead of starving its own tail.
 *
 * @param {string} capturesDir
 * @returns {string|null}
 */
export function nextCaptureForTranscription(capturesDir) {
  const pending = listCaptures(capturesDir).filter(captureNeedsTranscription);
  const live = pending.filter(c => c.status === 'recording' || c.status === 'ending');
  const pool = live.length ? live : pending;
  // listCaptures is newest-first; the oldest is the tail.
  return pool.length ? pool[pool.length - 1].id : null;
}
