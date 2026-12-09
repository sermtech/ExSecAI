/**
 * capture-sweeper.js -- the three background sweeps that keep captures honest
 * when no client is around: liveness, boot adoption, and retention.
 *
 * READ THIS BEFORE TOUCHING sweepRetention. On 2026-07-27 the downloads sweep
 * destroyed roughly 662 MB of user files, because a sweep runs on an interval in
 * a LIVE server and `fs.unlinkSync` does not use the Recycle Bin. Everything
 * here is written on the assumption that a deletion is forever and that the code
 * around it is being modified by someone who has forgotten that.
 *
 * The four retention guards, each of which has its own test:
 *   1. a RECORDING capture is untouchable in its entirety, however old its audio;
 *   2. `keep: true` exempts audio forever;
 *   3. audio past `transcribedThroughMs` is never deleted, at any age --
 *      retention may not outrun transcription, because audio is the only source
 *      of truth and a transcript can always be regenerated from it, never the
 *      reverse;
 *   4. age is measured from a segment's END, and a deletion is recorded so the
 *      UI can say "expired" rather than showing a broken player.
 *
 * Every loop is per-capture fault-isolated. One unreadable capture must never
 * stop the sweep for the others, and must never crash the process: an uncaught
 * exception in this server is fatal by design (see lib/crash-log.js), so a
 * single corrupt file on an hourly interval would otherwise take the dashboard
 * down.
 */
import fs from 'fs';
import path from 'path';
import {
  listCaptures, readCapture, updateCapture, updateTrack, totalAudioBytes, resolveSegmentPath,
  segmentAwaitsTranscription, CAPTURE_OFFLINE_WINDOW_MS,
} from './capture-store.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Terminal track statuses: a track in one of these can never record again.
 *  `stalled` is deliberately absent -- it is alive, so finalize waits on it. */
const TRACK_TERMINAL = new Set(['stopped', 'interrupted']);

/** The one "can still take audio" rule; reapSilentTracks picks its work with it. */
export function isLive(capture) {
  return capture.status === 'recording' || capture.status === 'ending';
}

/**
 * When a track was last known to be alive. `lastChunkAt` is stamped by every
 * chunk upload -- uploads ARE the heartbeat, so there is no second liveness
 * channel that could disagree with the audio. A track that has never uploaded
 * falls back to when its capture started, so a client that dies before its first
 * chunk is still reaped.
 */
function lastAliveMs(capture, track) {
  return track.lastChunkAt ?? capture.startedAtMs ?? 0;
}

/**
 * For every live capture: mark each track that has gone silent, then finalize
 * the capture if that left all of its tracks terminal.
 *
 * This is the whole body of BOTH liveness passes. They differ only in `graceMs`
 * and in what they call the numbers that come back, so keeping one copy is what
 * stops a fix to the silence rule from landing in the 60-second sweep and not at
 * boot.
 *
 * SILENT IS NOT DEAD (offline spec D1). A `recording` lane silent past
 * `trackSilenceMs` becomes `stalled` -- alive, non-terminal, its device most
 * likely holding audio through an outage. Any lane silent past
 * CAPTURE_OFFLINE_WINDOW_MS becomes `interrupted`. There is ONE clock for both:
 * silence is measured from `lastChunkAt` either way, never from when the lane
 * went stalled.
 *
 * @param {string} capturesDir
 * @param {{now: number, trackSilenceMs: number, graceMs: number, pass: string}} opts
 * @returns {{interrupted: number, stalled: number, finalized: number, surviving: number}}
 */
function reapSilentTracks(capturesDir, { now, trackSilenceMs, graceMs, pass }) {
  let interrupted = 0;
  let stalled = 0;
  let finalized = 0;
  let surviving = 0;

  for (const listed of listCaptures(capturesDir)) {
    if (!isLive(listed)) continue;
    try {
      let capture = readCapture(capturesDir, listed.id);
      if (!capture) continue;                 // vanished between list and read

      for (const track of capture.tracks) {
        if (track.status !== 'recording' && track.status !== 'stalled') continue;
        const silentMs = now - lastAliveMs(capture, track);
        if (silentMs > CAPTURE_OFFLINE_WINDOW_MS) {
          capture = updateTrack(capturesDir, capture.id, track.trackId,
            { status: 'interrupted' }, now);
          interrupted += 1;
        } else if (track.status === 'recording' && silentMs > trackSilenceMs) {
          capture = updateTrack(capturesDir, capture.id, track.trackId,
            { status: 'stalled' }, now);
          stalled += 1;
        }
      }

      if (finalizeCaptureIfDead(capturesDir, capture, now, graceMs)) finalized += 1;
      else surviving += 1;
    } catch (err) {
      // Fault isolation: this capture is skipped, the rest of the pass runs.
      console.warn(`[captures] ${pass} skipped ${listed.id}: ${err.message}`);
    }
  }
  return { interrupted, stalled, finalized, surviving };
}

/**
 * Mark tracks that have gone silent (stalled, then interrupted past the offline
 * window), and finalize captures whose tracks are all dead. Run every 60 seconds.
 *
 * @param {string} capturesDir
 * @param {{now?: number, trackSilenceMs?: number, finalizeAfterMs?: number}} opts
 * @returns {{interrupted: number, stalled: number, finalized: number}}
 */
export function sweepLiveness(capturesDir, opts = {}) {
  const { interrupted, stalled, finalized } = reapSilentTracks(capturesDir, {
    now: opts.now ?? Date.now(),
    trackSilenceMs: opts.trackSilenceMs ?? 60_000,
    graceMs: opts.finalizeAfterMs ?? 300_000,
    pass: 'liveness sweep',
  });
  return { interrupted, stalled, finalized };
}

/**
 * End a capture whose every track has been terminal for long enough. Returns
 * whether it finalized. A `stalled` track is NOT terminal, so a capture with one
 * waits for it. The grace period exists because a device whose lane was
 * interrupted can still come back and open a NEW track -- a capture that is
 * still all-dead after the grace really is over.
 */
function finalizeCaptureIfDead(capturesDir, capture, now, graceMs) {
  const allDead = capture.tracks.length > 0
    && capture.tracks.every(t => TRACK_TERMINAL.has(t.status));
  if (!allDead) return false;

  const lastTerminalAt = Math.max(...capture.tracks.map(t => t.terminalAtMs ?? now));
  if (now - lastTerminalAt < graceMs) return false;

  updateCapture(capturesDir, capture.id, { status: 'ended', endReason: 'interrupted' }, now);
  return true;
}

/**
 * Re-evaluate every on-disk `recording` capture at boot.
 *
 * A restart looks to a client like a brief network blip -- its upload queue
 * retries with a capped backoff and the seq contract makes the reconnect
 * seamless -- so a capture whose chunks are still arriving is ADOPTED and
 * carries on.
 *
 * THE FINALIZE GRACE APPLIES HERE TOO, and it used to not. This pass passed
 * `graceMs: 0` on the reasoning that the grace exists to absorb a stall in a
 * running server and there was no running server to stall. For a restart that is
 * backwards: THE RESTART IS THE STALL. A restart taking longer than
 * `trackSilenceMs` left every track looking silent, so boot reaped them all and
 * ended the capture on the spot -- before the client's first retry could
 * possibly land. That client's next chunk then answered `capture_not_live`,
 * which `isResumableStop` correctly refuses to retry, so the rest of the
 * recording was lost while the device still held an open microphone. Boot now
 * shares the sweep's rule exactly (`reapSilentTracks`): a lane silent for less
 * than the offline window is kept `stalled`, so the returning client's next
 * continuous chunk carries on on the SAME track; past the window it is
 * `interrupted`, and the capture ends a grace period later.
 *
 * THE COST, stated plainly: a capture whose device really is gone stays live
 * for up to the offline window. That device is not blocked by it: a new capture
 * on it supersedes one with no `recording` lane (createCapture, D8).
 *
 * @param {string} capturesDir
 * @param {{now?: number, trackSilenceMs?: number, finalizeAfterMs?: number}} opts
 * @returns {{adopted: number, ended: number, reconciled: number}}
 */
export function adoptOnBoot(capturesDir, opts = {}) {
  // ONE clock for the whole pass. Read twice, the reconcile and the reap could
  // disagree about what "now" is on a boot slow enough to matter.
  const now = opts.now ?? Date.now();
  const reconciled = reconcileEndedCaptures(capturesDir, now);
  const { finalized, surviving } = reapSilentTracks(capturesDir, {
    now,
    trackSilenceMs: opts.trackSilenceMs ?? 60_000,
    graceMs: opts.finalizeAfterMs ?? 300_000,
    pass: 'boot adoption',
  });
  return { adopted: surviving, ended: finalized, reconciled };
}

/**
 * An ENDED capture cannot have a track still recording. Fix the ones that do.
 *
 * That state was reachable and did happen: `POST /stop` moved the capture and
 * left every lane `recording` with a null `endedAtMs`, and the liveness sweep
 * cannot tidy it because it skips captures that are not live -- so the record
 * stayed wrong forever. The page then measured such a capture as 0s long (an
 * ended capture's length comes from its tracks) and labelled its last segment
 * "live". Observed on a real 2.5-minute recording, 2026-07-30.
 *
 * The route no longer creates it, but records already on disk still carry it,
 * and boot is where a record is reconciled against its own invariants.
 *
 * The status assigned MIRRORS THE CAPTURE'S OWN `endReason`, because that is the
 * only evidence available about how the lane really ended: a user stop means the
 * lanes stopped, and an interrupted capture means they were interrupted. Guessing
 * the other way would either invent a gap that did not happen or hide one that
 * did.
 *
 * @param {string} capturesDir
 * @param {number} now
 * @returns {number} tracks repaired
 */
function reconcileEndedCaptures(capturesDir, now) {
  let repaired = 0;
  for (const listed of listCaptures(capturesDir)) {
    if (isLive(listed)) continue;
    if (!listed.tracks?.some(t => t.status === 'recording')) continue;
    try {
      const capture = readCapture(capturesDir, listed.id);
      if (!capture) continue;
      const status = capture.endReason === 'interrupted' ? 'interrupted' : 'stopped';
      for (const track of capture.tracks) {
        if (track.status !== 'recording') continue;
        updateTrack(capturesDir, capture.id, track.trackId, { status }, now);
        repaired += 1;
      }
      console.warn(`[captures] reconciled ${listed.id}: ` +
        `an ended capture had recording track(s), now ${status}`);
    } catch (err) {
      // Fault isolation, as everywhere in this file: one bad record does not
      // stop the pass.
      console.warn(`[captures] reconcile skipped ${listed.id}: ${err.message}`);
    }
  }
  return repaired;
}

/**
 * Expire old capture audio. Transcripts, events and notes are NEVER swept --
 * they are small, they are the thing the user actually reads, and they are kept
 * indefinitely by design.
 *
 * @param {string} capturesDir
 * @param {{now?: number, retentionDays?: number}} opts
 * @returns {{deleted: number, bytes: number, waitingOnTranscription: number, skipped: number}}
 */
export function sweepRetention(capturesDir, opts = {}) {
  const now = opts.now ?? Date.now();
  const retentionDays = opts.retentionDays ?? 7;
  const cutoff = now - retentionDays * DAY_MS;

  let deleted = 0;
  let bytes = 0;
  let waitingOnTranscription = 0;
  let skipped = 0;

  for (const listed of listCaptures(capturesDir)) {
    try {
      const capture = readCapture(capturesDir, listed.id);
      if (!capture) continue;

      // GUARD 1 and GUARD 2, before anything touches the filesystem.
      if (isLive(capture)) continue;
      if (capture.keep) continue;

      let changed = false;
      let waiting = false;

      for (const track of capture.tracks) {
        for (const segment of track.segments) {
          if (segment.audioDeletedAt) continue;          // already expired

          // An EMPTY segment (rolled, no chunk ever arrived) holds no audio, so
          // it can never be transcribed. Counting it as waiting would keep this
          // capture in the "waiting on transcription before cleanup" tally
          // permanently -- and that tally is what the disk-ceiling message shows
          // as the reason the disk is not clearing, so it would be a standing
          // lie about why the user cannot start a new capture. There is also
          // nothing here to protect: zero bytes.
          if (segment.lastSeq < 0) continue;

          // The record's OWN values, re-validated before they become a path we
          // then unlink. Null means the record cannot say where this points, and
          // for a deletion sweep that must mean skip -- never guess. See
          // resolveSegmentPath: this runs unattended and hourly, so a bad value
          // here is a deletion nobody asked for and nobody watches.
          const file = resolveSegmentPath(capturesDir, capture.id, track.trackId, segment.file);
          if (!file) {
            console.warn(
              `[captures] refusing to sweep ${capture.id}: unsafe segment path ` +
              `(track ${JSON.stringify(track.trackId)}, file ${JSON.stringify(segment.file)})`);
            skipped += 1;
            continue;
          }

          // The record says this segment is present. If the bytes are gone --
          // a prior sweep that deleted the file and died before persisting, a
          // manual deletion, a botched migration -- reconcile the record instead
          // of throwing ENOENT out of the sweep. Not counted as a deletion:
          // nothing was deleted here, the bookkeeping was just wrong.
          if (!fs.existsSync(file)) {
            segment.audioDeletedAt = new Date(now).toISOString();
            changed = true;
            continue;
          }

          // GUARD 3. Audio is the only source of truth: a transcript can be
          // regenerated from audio, never the reverse. So an untranscribed
          // segment survives at ANY age, and the user is told why it is
          // still taking up space.
          //
          // The rule is capture-store's segmentAwaitsTranscription, which is
          // ALSO what the disk-ceiling message counts with -- one copy, so what
          // this sweep refuses to delete and what the user is told is holding
          // the disk cannot drift apart. Read it before changing anything here:
          // it is where the unmeasured-`durMs` case is handled, and treating
          // such a segment as ending at time zero is exactly the silent-data-
          // loss shape this guard exists to prevent.
          if (segmentAwaitsTranscription(segment, capture.transcribedThroughMs)) {
            waiting = true;
            continue;
          }

          // GUARD 4: age from the segment's END, which is its mtime -- the
          // moment the last chunk was appended.
          let stat;
          try {
            stat = fs.statSync(file);
          } catch {
            continue;    // raced with something else; leave it for the next pass
          }
          if (stat.mtimeMs > cutoff) continue;

          try {
            fs.unlinkSync(file);
          } catch (err) {
            console.warn(`[captures] could not expire ${file}: ${err.message}`);
            continue;
          }
          segment.audioDeletedAt = new Date(now).toISOString();
          deleted += 1;
          bytes += stat.size;
          changed = true;
        }
      }

      if (waiting) waitingOnTranscription += 1;
      if (changed) updateCapture(capturesDir, capture.id, { tracks: capture.tracks }, now);
    } catch (err) {
      // A capture that cannot be read is LEFT ALONE. Never delete on the basis
      // of a record you failed to parse.
      skipped += 1;
      console.warn(`[captures] retention sweep skipped ${listed.id}: ${err.message}`);
    }
  }

  if (deleted || waitingOnTranscription || skipped) {
    console.log(
      `[captures] retention: expired ${deleted} segment(s) (${(bytes / 1e6).toFixed(1)} MB) ` +
      `older than ${retentionDays}d; ${waitingOnTranscription} capture(s) waiting on ` +
      `transcription before cleanup; ${skipped} skipped`);
  }
  return { deleted, bytes, waitingOnTranscription, skipped };
}

/**
 * Bytes of capture AUDIO on disk, for the disk ceiling. Transcripts and notes
 * are excluded: they are never swept, so counting them would let text the user
 * keeps forever push against a ceiling meant to bound audio.
 *
 * @param {string} capturesDir
 * @returns {number}
 */
export function captureDiskUsageBytes(capturesDir) {
  return totalAudioBytes(capturesDir);
}
