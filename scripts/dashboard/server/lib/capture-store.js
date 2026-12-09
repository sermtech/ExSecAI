/**
 * capture-store.js -- the on-disk record for a Capture, and its state machine.
 *
 * A capture is SERVER-owned. A browser tab owns at most a track FEED (it holds
 * the MediaStream); it never owns the capture. That is what makes multiple tabs,
 * multiple devices, a closed laptop and a server restart all tractable: the
 * record on disk is the truth and every client is disposable.
 *
 * Pure and restart-safe, in the shape of thread-store.js: no live process state,
 * atomic JSON writes, nothing cached in memory between calls.
 *
 * Layout, per docs/plans/2026-07-30-captures-continuous-recording-design.md:
 *
 *   <capturesDir>/<captureId>/capture.json
 *                            /events.jsonl
 *                            /audio/<trackId>/seg-0001.webm ...
 *                            /transcript/<trackId>.jsonl
 *                            /notes.md
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { randomBytes } from 'node:crypto';
import { atomicWrite, ensureDir } from '../../../core/file-ops.js';
import { ServiceError } from '../../../core/service-error.js';
import { validateCaptureAudio, validateDeviceWake, validateDeviceHeadset, validateDeviceSpeech } from '../../../core/voice-config.js';

/** Carries a `code` as well as a status: the client branches on the code. */
export class CaptureError extends ServiceError {
  constructor(message, status = 500, code = null) {
    super(message, status);
    this.code = code;
  }
}

/** A capture's lifecycle. `ended` is terminal, and nothing leaves it. */
export const CAPTURE_TRANSITIONS = Object.freeze({
  recording: ['ending', 'ended'],
  ending: ['ended'],
  ended: [],
});

/**
 * A track's lifecycle. `stopped` and `interrupted` are terminal on purpose: a
 * device that comes back after an interruption starts a NEW track rather than
 * resurrecting one, so the gap in the audio stays visible in the record.
 *
 * `stalled` is NOT terminal, and the difference is the whole of the offline
 * design (docs/plans/2026-10-19-captures-60-minute-offline-spec.md, D1). A lane
 * silent past the 60 s liveness window is SILENT, not dead: a phone in a dead
 * zone keeps recording and holds its audio. It goes back to `recording` only on
 * a chunk that CONTINUES its last segment (seq = lastSeq + 1, or a replay of
 * lastSeq), which proves no audio is missing -- a real hole still opens a new
 * segment. It becomes `interrupted` only once silent past
 * CAPTURE_OFFLINE_WINDOW_MS.
 */
export const TRACK_TRANSITIONS = Object.freeze({
  recording: ['stopped', 'interrupted', 'stalled'],
  stalled: ['recording', 'stopped', 'interrupted'],
  stopped: [],
  interrupted: [],
});

/** Track statuses that can still take on-time audio. */
const TRACK_ALIVE = Object.freeze(['recording', 'stalled']);

/**
 * How long a lane may stay silent before it is `interrupted`: the client's
 * 60-minute offline buffer plus 15 minutes to drain it (owner, 2026-10-20,
 * fixed). THE ONE DEFINITION -- the sweeper imports it, and the client reads it
 * off the record as `offlineWindowMs` rather than mirroring it.
 */
export const CAPTURE_OFFLINE_WINDOW_MS = 75 * 60 * 1000;

const SOURCES = Object.freeze(['mic', 'system', 'both']);

/** Which lanes a `sources` setting opens. Tracks are created up front so the
 *  lane budget can be enforced at create time rather than discovered later. */
const LANES_FOR_SOURCE = Object.freeze({
  mic: ['mic'],
  system: ['system'],
  both: ['mic', 'system'],
});

/**
 * The shapes rollSegment and addTrack actually produce. Nothing in the running
 * system writes anything else -- but these values are read back out of a JSON
 * FILE, and the retention sweep joins them into a path it then unlinks,
 * unattended, hourly, forever. A hand edit, a restored backup, a future code
 * path or plain corruption is enough to turn that into a traversal, so the
 * values are re-checked on the way OUT of the file rather than trusted because
 * of how they got in.
 */
const TRACK_ID_RE = /^(mic|system)-[0-9]{1,3}$/;
const SEGMENT_FILE_RE = /^seg-[0-9]{4}\.webm$/;

const DEVICES_FILE = 'capture-devices.json';
const CAPTURE_ID_RE = /^capture-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}-[a-z0-9]{6}$/;

// --- helpers ---------------------------------------------------------------

function captureDir(capturesDir, id) {
  if (!CAPTURE_ID_RE.test(id)) throw new CaptureError(`invalid capture id: ${id}`, 400, 'bad_id');
  return path.join(capturesDir, id);
}

function capturePath(capturesDir, id) {
  return path.join(captureDir(capturesDir, id), 'capture.json');
}

function writeCapture(capturesDir, capture) {
  atomicWrite(capturePath(capturesDir, capture.id), JSON.stringify(capture, null, 2));
  return capture;
}

function newId(nowMs) {
  const d = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_` +
    `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `capture-${stamp}-${randomBytes(3).toString('hex')}`;
}

function requireString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CaptureError(`${field} is required`, 400, 'bad_request');
  }
  return value.trim();
}

/** Bytes of AUDIO under one capture. Transcripts and notes are not audio and
 *  never count against the disk ceiling -- they are kept indefinitely. */
function audioBytesOf(capturesDir, id) {
  const audioRoot = path.join(capturesDir, id, 'audio');
  if (!fs.existsSync(audioRoot)) return 0;
  let total = 0;
  for (const trackId of fs.readdirSync(audioRoot)) {
    const trackDir = path.join(audioRoot, trackId);
    let entries;
    try {
      entries = fs.readdirSync(trackDir);
    } catch {
      continue;                                  // not a directory; ignore
    }
    for (const name of entries) {
      try {
        total += fs.statSync(path.join(trackDir, name)).size;
      } catch {
        // Raced with the retention sweep, which is live at all times. A file
        // that vanished mid-count contributes nothing; it must not throw.
      }
    }
  }
  return total;
}

// --- reads -----------------------------------------------------------------

/**
 * Read one capture.
 *
 * Fails fast in the same shape as space-store/lesson-store: null for a MISSING
 * capture, but THROWS for a present-but-corrupt one, so a truncated write
 * surfaces as an error the user can see instead of silently reading as "gone".
 *
 * @param {string} capturesDir
 * @param {string} id
 * @returns {object|null}
 */
export function readCapture(capturesDir, id) {
  // A syntactically impossible id cannot name a capture, so "not found" is the
  // honest answer -- and returning before the path join is strictly safer than
  // validating after it, because nothing untrusted ever reaches path.join.
  // Write paths still THROW on a bad id: creating one is a caller bug.
  if (typeof id !== 'string' || !CAPTURE_ID_RE.test(id)) return null;
  const file = capturePath(capturesDir, id);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Every capture, newest first.
 *
 * Tolerates ONE corrupt capture (unlike readCapture) so a single bad file cannot
 * blank the whole Captures page -- the same split space-store makes between
 * `readSpace` and `listSpaces`.
 *
 * @param {string} capturesDir
 * @returns {object[]}
 */
export function listCaptures(capturesDir) {
  if (!fs.existsSync(capturesDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(capturesDir)) {
    if (!CAPTURE_ID_RE.test(name)) continue;
    const file = path.join(capturesDir, name, 'capture.json');
    if (!fs.existsSync(file)) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (err) {
      console.warn(`[captures] skipping corrupt capture ${name}: ${err.message}`);
    }
  }
  return out.sort((a, b) => (b.startedAtMs || 0) - (a.startedAtMs || 0));
}

/**
 * listCaptures without a synchronous fs call, for request and timer paths: a slow
 * disk then stalls only this await, not the event loop. Same result and order.
 *
 * @param {string} capturesDir
 * @returns {Promise<object[]>}
 */
export async function listCapturesAsync(capturesDir) {
  let names;
  try {
    names = await fsp.readdir(capturesDir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const read = await Promise.all(names.filter(n => CAPTURE_ID_RE.test(n)).map(async (name) => {
    try {
      return JSON.parse(await fsp.readFile(path.join(capturesDir, name, 'capture.json'), 'utf8'));
    } catch (err) {
      // Absent: not a capture yet (listCaptures' existsSync skip). Unreadable or
      // corrupt: skipped with a warning, exactly as listCaptures does.
      if (err.code === 'ENOENT') return null;
      console.warn(`[captures] skipping corrupt capture ${name}: ${err.message}`);
      return null;
    }
  }));
  return read.filter(Boolean).sort((a, b) => (b.startedAtMs || 0) - (a.startedAtMs || 0));
}

/** True while a capture can still receive audio. */
function isLive(capture) {
  return capture.status === 'recording' || capture.status === 'ending';
}

/**
 * The live capture for a device, or null. This is the device_busy check, and it
 * is also how the Phoenix marker tap decides where an annotation belongs.
 *
 * @param {string} capturesDir
 * @param {string} deviceId
 * @returns {object|null}
 */
export function getLiveCaptureForDevice(capturesDir, deviceId) {
  return listCaptures(capturesDir).find(c => c.deviceId === deviceId && isLive(c)) || null;
}

/**
 * Lanes currently recording across every capture. LANES, not captures, because
 * a lane is what costs transcription compute: the measured budget is about 5x
 * realtime across the two-worker pool, so 6 lanes is a permanent backlog while 3
 * captures might be anywhere from 3 to 6 lanes.
 *
 * A STALLED lane counts: its device is holding audio it will deliver, and that
 * audio costs the same transcription as if it had arrived on time.
 *
 * @param {string} capturesDir
 * @returns {number}
 */
export function countLiveLanes(capturesDir) {
  let n = 0;
  for (const c of listCaptures(capturesDir)) {
    if (!isLive(c)) continue;
    n += liveLanesOf(c).length;
  }
  return n;
}

function liveLanesOf(capture) {
  return capture.tracks.filter(t => TRACK_ALIVE.includes(t.status));
}

/**
 * The on-disk path of one segment's audio, or NULL when the record's own values
 * would not produce a path inside the capture.
 *
 * Returning null rather than throwing is deliberate: the caller is a deletion
 * sweep, and "I cannot prove where this points" must mean SKIP, never guess.
 *
 * @param {string} capturesDir
 * @param {string} captureId
 * @param {string} trackId
 * @param {string} file
 * @returns {string|null}
 */
export function resolveSegmentPath(capturesDir, captureId, trackId, file) {
  if (!CAPTURE_ID_RE.test(captureId)) return null;
  if (typeof trackId !== 'string' || !TRACK_ID_RE.test(trackId)) return null;
  if (typeof file !== 'string' || !SEGMENT_FILE_RE.test(file)) return null;
  return path.join(capturesDir, captureId, 'audio', trackId, file);
}

/** Audio bytes across every capture, for the disk ceiling. */
export function totalAudioBytes(capturesDir) {
  return listCaptures(capturesDir).reduce((sum, c) => sum + audioBytesOf(capturesDir, c.id), 0);
}

/**
 * RETENTION GUARD 3, in one place. True when transcription has not yet covered
 * this segment, which means its audio may never be reclaimed at any age: audio
 * is the only source of truth, and a transcript can be regenerated from audio
 * but never the reverse.
 *
 * This is the ONE copy of the rule. `sweepRetention` uses it to decide what it
 * may delete, and `countCapturesAwaitingTranscription` uses it to tell a user at
 * the disk ceiling why the disk is not clearing. If those two ever disagreed,
 * the ceiling message would name a different set of captures than retention is
 * actually holding on to.
 *
 * A segment with NO MEASURED DURATION counts as untranscribed. `durMs` is
 * stamped by the transcriber after ffmpeg decodes the segment, so an unmeasured
 * one has by definition not been through it -- and computing its end as
 * anchor + 0 would make it look like it ended at time zero, i.e. fully covered
 * by any watermark at all, and therefore deletable. That is the silent-data-loss
 * shape this guard exists to prevent.
 *
 * A segment that has GROWN since it was measured counts too, and for the same
 * reason one step further on. `durMs` describes the audio that was on disk when
 * the probe ran; a capture is transcribed WHILE it records, so its open segment
 * is routinely measured at five minutes and then goes on for an hour. Its end is
 * genuinely not known until it is measured again, so no watermark can prove it
 * has been transcribed, so it may not be deleted. Without this clause the sweep
 * unlinks an hour's recording at day 7 having transcribed five minutes of it.
 *
 * @param {{anchorMs: number|null, durMs: number, bytes?: number, durBytes?: number}} segment
 * @param {number} [transcribedThroughMs] - the capture's transcription watermark
 * @returns {boolean}
 */
export function segmentAwaitsTranscription(segment, transcribedThroughMs) {
  if (!segment.durMs) return true;
  // A MISSING count is not a count of zero. A record written before `bytes`
  // existed cannot say what it holds, so nothing can prove its measurement
  // still covers it -- and the records in that state are exactly the ones the
  // frozen-duration bug damaged. Reading it as zero is what made the owner's
  // 127 MB file, with 80.8 unread minutes in it, eligible for the sweep.
  if (segment.bytes == null) return true;
  if (segment.bytes !== (segment.durBytes ?? 0)) return true;
  return ((segment.anchorMs ?? 0) + segment.durMs) > (transcribedThroughMs ?? 0);
}

/**
 * Captures holding audio that transcription has not reached. This is the number
 * worth telling a user who has hit the disk ceiling: retention is forbidden to
 * reclaim untranscribed audio (sweepRetention guard 3), so these captures are
 * the reason the disk is not clearing on its own.
 *
 * @param {string} capturesDir
 * @returns {number}
 */
export function countCapturesAwaitingTranscription(capturesDir) {
  let n = 0;
  for (const c of listCaptures(capturesDir)) {
    // The guard itself is segmentAwaitsTranscription. The two extra conditions
    // are about the DISK, which is what this count is for: an expired segment
    // and a freshly rolled one that has taken no bytes yet are both holding
    // nothing back, whatever transcription has or has not reached.
    const pending = c.tracks.some(t => t.segments.some(s => (
      !s.audioDeletedAt
      && s.lastSeq >= 0
      && segmentAwaitsTranscription(s, c.transcribedThroughMs)
    )));
    if (pending) n += 1;
  }
  return n;
}

// --- create ----------------------------------------------------------------

/**
 * Create a capture for one device.
 *
 * Refuses, never degrades. Transcription is ALLOWED to fall behind, because it
 * does so visibly and losslessly (the watermark is shown and untranscribed audio
 * is never swept). Capture creation is not, so every limit is enforced here with
 * a message naming what is in the way.
 *
 * @param {string} capturesDir
 * @param {object} opts
 * @param {string} opts.deviceId
 * @param {string} opts.deviceName
 * @param {'mic'|'system'|'both'} opts.sources
 * @param {string} [opts.groupId] - links captures the user declared to be one event
 * @param {number} [opts.maxLiveLanes] - omit to skip the lane budget
 * @param {number} [opts.diskCeilingBytes] - omit to skip the disk ceiling
 * @param {number} [opts.now]
 * @returns {object}
 */
export function createCapture(capturesDir, opts = {}) {
  const deviceId = requireString(opts.deviceId, 'deviceId');
  const deviceName = requireString(opts.deviceName, 'deviceName');
  const sources = opts.sources;
  if (!SOURCES.includes(sources)) {
    throw new CaptureError(`sources must be one of: ${SOURCES.join(', ')}`, 400, 'bad_request');
  }
  const nowMs = opts.now ?? Date.now();

  // One live capture per device. Another DEVICE's capture never blocks -- that
  // is the whole point of the per-device model.
  //
  // D8: a live capture of this device with NO lane `recording` (every lane
  // stalled or terminal) is SUPERSEDED rather than refused. With `stalled` a
  // phone that really died leaves its capture live for up to the offline
  // window, and the owner starting a new recording on that same phone is the
  // proof it is not coming back. It is ended only once every refusal below has
  // passed, so a create refused for any other reason changes nothing.
  const busy = getLiveCaptureForDevice(capturesDir, deviceId);
  if (busy && busy.tracks.some(t => t.status === 'recording')) {
    throw new CaptureError(
      `${deviceName} is already recording (started ${busy.startedAt})`, 409, 'device_busy');
  }
  const superseded = busy;

  if (typeof opts.diskCeilingBytes === 'number') {
    const used = totalAudioBytes(capturesDir);
    if (used >= opts.diskCeilingBytes) {
      // Name the NUMBERS and the reason, not just the fact. "Disk limit
      // exceeded" tells the user nothing they can act on; the untranscribed
      // count is the actionable part, because untranscribed audio is exactly
      // what retention is forbidden to reclaim (sweepRetention guard 3), and it
      // is therefore why the disk is full.
      const gb = (n) => (n / 1e9).toFixed(1);
      const waiting = countCapturesAwaitingTranscription(capturesDir);
      throw new CaptureError(
        `Capture audio is using ${gb(used)} GB, at the ${gb(opts.diskCeilingBytes)} GB ceiling` +
        (waiting
          ? `, with ${waiting} capture(s) still waiting on transcription. `
          : '. ') +
        'Let transcription catch up, pick a faster engine, or raise the ceiling in Voice settings.',
        409, 'disk_ceiling');
    }
  }

  const lanes = LANES_FOR_SOURCE[sources];
  if (typeof opts.maxLiveLanes === 'number') {
    // The superseded capture's lanes are about to be freed, so they do not
    // stand in the way of the capture replacing it.
    const live = countLiveLanes(capturesDir) - (superseded ? liveLanesOf(superseded).length : 0);
    if (live + lanes.length > opts.maxLiveLanes) {
      const names = listCaptures(capturesDir)
        .filter(c => isLive(c) && c.id !== superseded?.id)
        .map(c => `${c.deviceName} ${liveLanesOf(c).map(t => t.lane).join('+')}`)
        .join(', ');
      throw new CaptureError(
        `Lane limit reached (${live} live: ${names}). ` +
        'Stop one or raise the limit in Voice settings.',
        409, 'lane_limit');
    }
  }

  if (superseded) {
    for (const track of superseded.tracks) {
      if (track.status !== 'stalled') continue;
      updateTrack(capturesDir, superseded.id, track.trackId, { status: 'interrupted' }, nowMs);
    }
    updateCapture(capturesDir, superseded.id, { status: 'ended', endReason: 'interrupted' }, nowMs);
    console.log(`[captures] ${deviceName} started a new capture; ended ${superseded.id}, ` +
      'whose lanes were all stalled or ended (its device is not coming back)');
  }

  const id = newId(nowMs);
  const dir = path.join(capturesDir, id);
  ensureDir(dir);
  ensureDir(path.join(dir, 'audio'));
  ensureDir(path.join(dir, 'transcript'));

  const capture = {
    id,
    deviceId,
    deviceName,
    groupId: opts.groupId || null,
    sources,
    status: 'recording',
    startedAt: new Date(nowMs).toISOString(),
    startedAtMs: nowMs,
    endedAt: null,
    endReason: null,
    keep: false,
    title: null,
    engine: opts.engine || null,
    language: opts.language || null,
    // Carried on the record so the client never mirrors the constant. Absent on
    // records written before 2026-10-20, which the client reads as "unknown".
    offlineWindowMs: CAPTURE_OFFLINE_WINDOW_MS,
    tracks: lanes.map((lane, i) => ({
      trackId: `${lane}-${i + 1}`,
      lane,
      status: 'recording',
      lastChunkAt: null,
      endedAtMs: null,
      terminalAtMs: null,
      transcribedThroughMs: 0,
      segments: [],
    })),
    transcribedThroughMs: 0,
    organizedThroughMs: 0,
    organizedAt: null,
  };
  return writeCapture(capturesDir, capture);
}

// --- updates ---------------------------------------------------------------

function mustExist(capturesDir, id) {
  const capture = readCapture(capturesDir, id);
  if (!capture) throw new CaptureError(`capture not found: ${id}`, 404, 'not_found');
  return capture;
}

/**
 * Refuse a write to a capture that is over.
 *
 * Not defensive programming -- this is an ordinary sequence. A device's uploads
 * stall past the offline window (a phone in a dead zone for over an hour), the
 * sweep marks its track interrupted, and then the stalled request completes and
 * the client sends its next chunk having noticed nothing. Without these guards that chunk is accepted, the track is
 * recording again in every way except its status field, the liveness sweep skips
 * it forever, and the capture finalizes five minutes later WHILE AUDIO IS STILL
 * BEING WRITTEN INTO IT. Everything downstream then treats a still-growing
 * recording as finished.
 *
 * The client's recovery is addTrack, not a resumed track: the gap must stay
 * visible.
 */
function requireLive(capture) {
  if (!isLive(capture)) {
    throw new CaptureError(
      `capture ${capture.id} is ${capture.status} and can no longer accept audio`,
      409, 'capture_not_live');
  }
}

/** A `stalled` track still takes on-time audio: its device is only quiet.
 *  `track_not_recording` means TERMINAL (`stopped`/`interrupted`) and nothing else. */
function requireRecording(track) {
  if (!TRACK_ALIVE.includes(track.status)) {
    throw new CaptureError(
      `track ${track.trackId} is ${track.status}; open a new track to continue`,
      409, 'track_not_recording');
  }
}

/**
 * The device clock a device-placed roll needs, validated -- it arrives in
 * request headers, so this is a trust boundary. Both values are the device's
 * own `Date.now()`: `sentAt` immediately before the request, `recordedAt` when
 * the segment's first chunk finished recording. Each must be a positive
 * integer and `recordedAt <= sentAt`.
 *
 * Returns `deviceStartAtMs` on the SERVER clock: `recordedAt + (now - sentAt)`.
 * The offset is computed per request and never stored, so one device's clock is
 * only ever compared with itself, an instant earlier -- the rule that client
 * clocks are not trusted ACROSS devices still holds. Because recordedAt <= sentAt
 * the result is never in the server's future.
 */
function deviceStartAt(deviceClock, nowMs) {
  const sentAt = deviceClock?.sentAt;
  const recordedAt = deviceClock?.recordedAt;
  const valid = (v) => Number.isSafeInteger(v) && v > 0;
  if (!valid(sentAt) || !valid(recordedAt) || recordedAt > sentAt) {
    throw new CaptureError(
      'this segment must be placed by the device clock: X-Capture-Sent-At and ' +
      'X-Capture-Recorded-At are required, as positive integer ms with recorded <= sent',
      400, 'no_device_clock');
  }
  return recordedAt + (nowMs - sentAt);
}

/**
 * How long after a capture ends a device may still drain what it was holding.
 *
 * The drain exists for an OUTAGE -- a dead zone, a wifi-to-cell handoff, a
 * server restart -- not for an archive. A device that reappears next week is
 * delivering audio into a recording the user has long since read, organized and
 * acted on, and inserting an hour into the middle of that is worse than losing
 * it.
 */
const LATE_APPEND_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * May this segment take audio the device recorded before its track died?
 *
 * The liveness guards above exist because a client that noticed nothing must
 * not be able to resurrect a track. A LATE append is the opposite case: the
 * client knows perfectly well the track is over -- the server told it so -- and
 * is delivering a backlog it has been holding since the outage. It writes no
 * liveness field, so none of the failures `requireLive` prevents are reachable
 * from here, and it needs its own conditions instead.
 *
 * WHY THE TIMELINE SURVIVES THE DELAY, which is what makes this safe at all:
 * the segment's anchor was stamped by its ON-TIME first chunk, and position
 * within a segment is sample count. Audio recorded at 14:00 and uploaded at
 * 15:00 therefore still lands at 14:00 -- no clock adjustment, no correction.
 * Every refusal below is a case where that reasoning does not hold.
 *
 * A DEVICE-PLACED segment (`anchorSource: 'device'`, opened by a roll on a
 * stalled track or a late roll) has its placement already, from
 * `deviceStartAtMs`, so it needs no on-time chunk.
 */
function requireLateAppendable(capture, track, segment, nowMs) {
  if (segment.audioDeletedAt) {
    throw new CaptureError(
      `segment ${segment.segId} expired ${segment.audioDeletedAt}`, 409, 'audio_expired');
  }
  if (segment.firstChunkAt == null && segment.anchorSource !== 'device') {
    // Nothing ever arrived on time, so there is no anchor and this audio would
    // be placed at UPLOAD time -- an hour of a meeting appearing after the
    // meeting ended. Refused rather than misplaced.
    throw new CaptureError(
      `segment ${segment.segId} never received a chunk on time, so late audio ` +
      'cannot be placed on the capture timeline', 409, 'no_anchor');
  }
  const last = track.segments[track.segments.length - 1];
  if (last.segId !== segment.segId) {
    // A closed segment already has a successor occupying the timeline after it.
    throw new CaptureError(
      `segment ${segment.segId} is not the last of ${track.trackId}`, 409, 'not_last_segment');
  }
  requireWithinLateWindow(capture, nowMs);
}

/** The drain is for an outage, not an archive. Late chunks and late rolls share it. */
function requireWithinLateWindow(capture, nowMs) {
  const endedAtMs = capture.endedAtMs ?? 0;
  if (endedAtMs && nowMs > endedAtMs + LATE_APPEND_WINDOW_MS) {
    throw new CaptureError(
      `capture ${capture.id} ended more than 24h ago`, 409, 'too_late');
  }
}

function checkTransition(table, from, to, what) {
  if (from === to) return;
  const allowed = table[from] || [];
  if (!allowed.includes(to)) {
    throw new CaptureError(
      `illegal ${what} transition: ${from} -> ${to}`, 409, 'bad_transition');
  }
}

/**
 * Patch a capture. A `status` in the patch is checked against the transition
 * table -- do not bypass this with a raw file write.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {object} patch
 * @param {number} [nowMs]
 * @returns {object}
 */
export function updateCapture(capturesDir, id, patch = {}, nowMs = Date.now()) {
  const capture = mustExist(capturesDir, id);
  if (patch.status !== undefined) {
    checkTransition(CAPTURE_TRANSITIONS, capture.status, patch.status, 'capture');
  }
  const next = { ...capture, ...patch };
  if (patch.status === 'ended' && !next.endedAt) {
    next.endedAt = new Date(nowMs).toISOString();
    next.endedAtMs = nowMs;
  }
  return writeCapture(capturesDir, next);
}

/**
 * Patch one track. A `status` is checked against the track transition table; a
 * track reaching a terminal status stamps `terminalAtMs`, which is what the
 * auto-finalize sweep measures its five minutes from.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {string} trackId
 * @param {object} patch
 * @param {number} [nowMs]
 * @returns {object} the updated capture
 */
export function updateTrack(capturesDir, id, trackId, patch = {}, nowMs = Date.now()) {
  const capture = mustExist(capturesDir, id);
  const track = capture.tracks.find(t => t.trackId === trackId);
  if (!track) throw new CaptureError(`track not found: ${trackId}`, 404, 'not_found');
  if (patch.status !== undefined) {
    checkTransition(TRACK_TRANSITIONS, track.status, patch.status, 'track');
  }
  Object.assign(track, patch);
  if (patch.status && TRACK_TRANSITIONS[patch.status].length === 0 && !track.terminalAtMs) {
    track.terminalAtMs = nowMs;
    // `endedAtMs` is CAPTURE TIME -- how far into the recording this lane's
    // audio reaches -- while `terminalAtMs` is a wall clock. They are different
    // numbers and both are needed: the sweeper measures its grace period
    // against the wall clock, and organizeCeilingMs asks whether transcription
    // reached this lane's END on the capture's own timeline.
    //
    // Stamping it is load-bearing, not bookkeeping. Left null, `endedAtMs ?? 0`
    // is always 0, `transcribedThroughMs >= 0` is trivially true, and EVERY
    // terminal track stops capping the organize ceiling the moment it dies --
    // so organizing runs straight past audio that was never transcribed and one
    // side of the conversation is lost with no trace.
    //
    // The last chunk actually received is the honest measure: nothing beyond it
    // exists on disk. A track that dies before its first chunk ends at 0.
    // An explicit endedAtMs in the patch WINS. The caller may know better than
    // this derivation -- a transcriber that has measured the real audio length,
    // or a test constructing a specific shape -- and silently overwriting it
    // would make the field unsettable.
    if (patch.endedAtMs === undefined) {
      const lastAudioAt = track.lastChunkAt ?? nowMs;
      track.endedAtMs = Math.max(0, lastAudioAt - (capture.startedAtMs ?? 0));
    }
  }
  return writeCapture(capturesDir, capture);
}

/**
 * Open a fresh track on a live capture.
 *
 * This is the recovery path for a device that comes back after an interruption.
 * Track statuses are terminal on purpose -- resuming a dead one would hide the
 * gap in the audio -- so a returning device needs somewhere new to write, and
 * refusing its writes (see appendChunk) without providing this would simply lose
 * the rest of its recording.
 *
 * The interrupted track is left in place, so the gap stays visible in the record
 * and in the UI.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {{lane: 'mic'|'system', now?: number}} opts
 * @returns {object} the updated capture
 */
export function addTrack(capturesDir, id, opts = {}) {
  const capture = mustExist(capturesDir, id);
  requireLive(capture);
  const lane = opts.lane;
  if (lane !== 'mic' && lane !== 'system') {
    throw new CaptureError('lane must be mic or system', 400, 'bad_request');
  }
  capture.tracks.push({
    trackId: `${lane}-${capture.tracks.length + 1}`,
    lane,
    status: 'recording',
    // WHEN THIS LANE BEGAN, by the server clock, and the only thing that tells a
    // track opened mid-recording apart from one the capture opened with. Without
    // it anchorForSegment puts every added track's first segment at time zero,
    // so a lane that resumed forty minutes into a meeting interleaves on top of
    // what was said at the beginning. Absent on the tracks createCapture makes,
    // and absent on every record written before this field existed -- in both
    // cases the lane started with the capture, which is what `null` means here.
    addedAtMs: opts.now ?? Date.now(),
    lastChunkAt: null,
    endedAtMs: null,
    terminalAtMs: null,
    transcribedThroughMs: 0,
    segments: [],
  });
  return writeCapture(capturesDir, capture);
}

// --- audio segments --------------------------------------------------------

/**
 * Begin a new segment for a track and return its id.
 *
 * A segment is one continuous run of MediaRecorder output: its first chunk
 * carries the container header and later chunks concatenate onto it. Every
 * discontinuity -- a crash, a sleep, a lost chunk, a server restart -- rolls a
 * NEW segment rather than appending a suspect byte to this one. That is the
 * single mechanism behind all four of those failures.
 *
 * WHERE THE SEGMENT SITS. On a `recording` track, nothing is stamped here: the
 * first on-time chunk's server arrival places it (`firstChunkAt`), and any
 * `deviceClock` is IGNORED, valid or not, so an old bundle that sends none
 * keeps working. On a `stalled` track, and on every LATE roll, the first chunk
 * was recorded while offline and its upload time says nothing about when it
 * was spoken, so the segment is DEVICE-PLACED (`anchorSource: 'device'`,
 * `deviceStartAtMs`) and the clock is required (400 `no_device_clock`).
 * Rolling never changes the track status; the seq-0 chunk that follows revives
 * a stalled one.
 *
 * `opts.late` is the drain's roll (offline spec D4): a phone that rolled a
 * segment while offline must not lose everything after that boundary. Like a
 * late chunk it skips the liveness guards and writes no liveness field; it is
 * refused `too_late` more than 24 h after the capture ended.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {string} trackId
 * @param {{now?: number, late?: boolean,
 *          deviceClock?: {sentAt: number, recordedAt: number}}} [opts]
 * @returns {string} segId
 */
export function rollSegment(capturesDir, id, trackId, opts = {}) {
  const nowMs = opts.now ?? Date.now();
  const late = opts.late === true;
  const capture = mustExist(capturesDir, id);
  if (!late) requireLive(capture);
  const track = capture.tracks.find(t => t.trackId === trackId);
  if (!track) throw new CaptureError(`track not found: ${trackId}`, 404, 'not_found');
  if (late) requireWithinLateWindow(capture, nowMs);
  else requireRecording(track);
  // Validated BEFORE anything is written: a refused roll opens no segment.
  const deviceStartAtMs = (late || track.status === 'stalled')
    ? deviceStartAt(opts.deviceClock, nowMs)
    : null;

  const segId = `seg-${String(track.segments.length + 1).padStart(4, '0')}`;
  const file = `${segId}.webm`;
  const dir = path.join(capturesDir, id, 'audio', trackId);
  ensureDir(dir);
  fs.writeFileSync(path.join(dir, file), Buffer.alloc(0));

  track.segments.push({
    segId,
    file,
    anchorMs: null,
    firstChunkAt: null,
    durMs: 0,
    // How many bytes this segment held when `durMs` was probed, and how many it
    // holds now. They differ exactly while audio has arrived since the last
    // measurement, which is the ONE signal that an open segment has outgrown its
    // measured length -- see segmentAwaitsTranscription and measureSegments.
    // Carried on the RECORD rather than read from the filesystem so that both of
    // those, and captureNeedsTranscription, stay pure.
    durBytes: 0,
    bytes: 0,
    lastSeq: -1,
    audioDeletedAt: null,
    // Present ONLY on a device-placed segment; absent means server-arrival
    // placement, which is every record written before 2026-10-20.
    ...(deviceStartAtMs == null ? {} : { anchorSource: 'device', deviceStartAtMs }),
  });
  writeCapture(capturesDir, capture);
  return segId;
}

/**
 * An on-time chunk landed: stamp the heartbeat, and revive a stalled lane.
 * Leaving `stalled` writes nothing but these two fields -- `stalled` was never
 * terminal, so there is no `terminalAtMs`/`endedAtMs` to undo.
 */
function heartbeat(track, nowMs) {
  track.lastChunkAt = nowMs;
  if (track.status === 'stalled') track.status = 'recording';
}

/**
 * Append one chunk of audio.
 *
 * The `seq` is the whole contract. Only `lastSeq + 1` is appended:
 *
 *  - a REPLAY of `lastSeq` is a no-op, because a client retrying after a dropped
 *    response is ordinary and must not double the bytes;
 *  - a GAP throws 409 `roll-segment` and writes NOTHING. Appending a chunk that
 *    does not follow the previous one produces a container that decodes as far
 *    as the tear and then lies about the rest, which is far worse than a visible
 *    segment boundary.
 *
 * The write also stamps `lastChunkAt`: chunk uploads ARE the liveness heartbeat,
 * so there is no separate channel to get out of sync with.
 *
 * `opts.late` is the DRAIN: a device delivering what it was holding when an
 * outage outlasted the offline window. It swaps the liveness guards for
 * `requireLateAppendable` and writes no liveness field -- the track stays dead,
 * the capture stays ended, and the sweeps behave exactly as they did. Everything
 * else, above all the seq contract, is identical. See requireLateAppendable for
 * why the timeline survives the delay.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {string} trackId
 * @param {string} segId
 * @param {number} seq
 * @param {Buffer} buffer
 * @param {{now?: number, late?: boolean}} [opts]
 * @returns {{seq: number, bytes: number, replayed: boolean}}
 */
export function appendChunk(capturesDir, id, trackId, segId, seq, buffer, opts = {}) {
  const nowMs = opts.now ?? Date.now();
  const late = opts.late === true;
  const capture = mustExist(capturesDir, id);
  if (!late) requireLive(capture);
  const track = capture.tracks.find(t => t.trackId === trackId);
  if (!track) throw new CaptureError(`track not found: ${trackId}`, 404, 'not_found');
  if (!late) requireRecording(track);
  const segment = track.segments.find(s => s.segId === segId);
  if (!segment) throw new CaptureError(`segment not found: ${segId}`, 404, 'not_found');
  if (late) requireLateAppendable(capture, track, segment, nowMs);

  if (seq === segment.lastSeq) {
    // A replay writes nothing, so a late one has nothing to record either --
    // and stamping the heartbeat here would resurrect a track the sweep has
    // already finished with. An ON-TIME replay proves the same continuous
    // stream as a fresh chunk, so it revives a stalled lane too.
    if (!late) heartbeat(track, nowMs);
    writeCapture(capturesDir, capture);
    return { seq, bytes: 0, replayed: true };
  }
  if (seq !== segment.lastSeq + 1) {
    // Thrown before ANY field moves: a gap writes nothing, and on a stalled
    // track it does not revive it either -- a hole is not continuity.
    throw new CaptureError(
      `chunk ${seq} does not follow ${segment.lastSeq} -- roll to a new segment`,
      409, 'roll-segment');
  }

  // THE WATERMARK IS PERSISTED BEFORE THE BYTES, and the order is the whole
  // point. Both orders lose something if the process dies between the two
  // writes, but they lose very different things:
  //
  //   bytes first  -> the audio is on disk and capture.json still says
  //                   lastSeq = N-1. The client, having had no response,
  //                   retries chunk N; the server reads seq === lastSeq + 1,
  //                   which is INDISTINGUISHABLE from a legitimate next chunk,
  //                   and appends the same bytes a second time. A duplicated
  //                   frame mid-container can break decoding of everything
  //                   after it. The replay guard cannot help: the field it
  //                   compares is exactly the one that failed to persist.
  //
  //   watermark    -> the record says chunk N arrived and the bytes did not.
  //   first           The retry reads as a REPLAY and no-ops, so that chunk is
  //                   lost -- a ~10s hole, bounded, and the rest of the segment
  //                   still decodes.
  //
  // AC7 promises "at most one chunk lost", not "a corrupted segment", so the
  // survivable failure is the one to choose.
  segment.lastSeq = seq;
  // Counted here, on the same side of the crash window as `lastSeq`, so the two
  // can never disagree about whether this chunk happened. Overstating by the one
  // chunk a crash loses is harmless: `durBytes` is stamped from this same count,
  // so the two still meet and the segment does not re-probe forever.
  segment.bytes = (segment.bytes ?? 0) + buffer.length;
  // When the FIRST chunk of this segment arrived, by the SERVER's clock. That
  // clock is the capture's authoritative timeline -- client wall clocks are
  // never trusted across devices -- and this is what places a rolled segment on
  // it. Stamped once and never revised: a later chunk says nothing about where
  // the segment began.
  //
  // NEVER for a late chunk, so that upload time can never become an anchor.
  // requireLateAppendable refuses a late chunk into a segment with no
  // `firstChunkAt` unless it is device-placed -- and that one is placed by
  // `deviceStartAtMs`, so it must not be given an upload-time stamp here.
  if (!late && segment.firstChunkAt == null) segment.firstChunkAt = nowMs;
  // NOT for a late chunk. `lastChunkAt` is the liveness heartbeat, and moving it
  // would make a reaped track look alive to the sweep -- which would then reap
  // it again, or hold the capture open for a device that is only flushing a
  // backlog and has stopped recording.
  if (!late) heartbeat(track, nowMs);
  writeCapture(capturesDir, capture);

  fs.appendFileSync(path.join(capturesDir, id, 'audio', trackId, segment.file), buffer);
  return { seq, bytes: buffer.length, replayed: false };
}

// --- events (the Phoenix marker tap) ---------------------------------------
//
// A capture records the room, so when the user talks to Phoenix IN that room the
// mic lane hears it as far-field audio -- a muddy copy of a question the live
// path already transcribed cleanly at the microphone. Physics is not fought
// here, it is ANNOTATED: the live path writes a marker, the merged view labels
// both, and the organizer is told which one to trust.
//
// Everything is stamped with the SERVER clock and stored as an offset into THIS
// capture, for the same reason segment anchors are: client wall clocks are never
// trusted across devices, and a marker's whole value is landing at the right
// moment on this capture's timeline.

const EVENT_TYPES = new Set(['phoenix_user_turn', 'phoenix_reply']);

function eventsPath(capturesDir, id) {
  return path.join(captureDir(capturesDir, id), 'events.jsonl');
}

/**
 * Append one marker to a capture.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @param {{type: string, text: string}} event
 * @param {{now?: number}} [opts]
 * @returns {object} the row as written
 */
export function appendCaptureEvent(capturesDir, id, event, opts = {}) {
  const capture = mustExist(capturesDir, id);
  const type = event?.type;
  if (!EVENT_TYPES.has(type)) {
    throw new CaptureError(
      `event type must be one of: ${[...EVENT_TYPES].join(', ')}`, 400, 'bad_request');
  }
  const text = requireString(event.text, 'event text');
  const nowMs = opts.now ?? Date.now();

  const row = {
    type,
    text,
    at: nowMs,
    // Clamped at zero: clock skew between two processes on one machine is
    // ordinary, and a marker at -4s would sort before every transcript row and
    // read as the first thing that happened in the recording.
    t0: Math.max(0, nowMs - (capture.startedAtMs ?? 0)),
  };
  fs.appendFileSync(eventsPath(capturesDir, id), JSON.stringify(row) + '\n');
  return row;
}

/**
 * Every marker on a capture, in the order they were written.
 *
 * One unparseable line is skipped rather than losing the rest -- the same rule
 * readTranscriptRows applies, and for the same reason: this file is appended to
 * by a live process and a torn tail must not blank the record.
 *
 * @param {string} capturesDir
 * @param {string} id
 * @returns {object[]}
 */
export function readCaptureEvents(capturesDir, id) {
  if (typeof id !== 'string' || !CAPTURE_ID_RE.test(id)) return [];
  const file = eventsPath(capturesDir, id);
  if (!fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // A torn line loses itself, not the markers around it.
    }
  }
  return rows;
}

// --- transcript ------------------------------------------------------------

/**
 * Every transcript row of a capture, time-sorted, each tagged with the lane and
 * track it came from.
 *
 * The interleaved view is COMPUTED, never stored: persisting it would rot the
 * moment a late transcription window lands. One unparseable line is skipped
 * rather than losing the rest of a lane.
 *
 * @param {string} capturesDir
 * @param {object} capture
 * @param {{trackId?: string, includeEvents?: boolean}} [opts] - restrict to one
 *   track (omit for every lane); `includeEvents` interleaves the Phoenix markers
 *   as a `phoenix` lane, which only the MERGED view wants
 * @returns {Array<{t0: number, t1: number, text: string, lane: string, trackId: string}>}
 */
export function readTranscriptRows(capturesDir, capture, opts = {}) {
  // `capture.id` and `track.trackId` are file CONTENT, so they are re-checked
  // before they become a path -- the same rule resolveSegmentPath applies to the
  // deletion sweep. Here the consequence of a bad value is reading the wrong
  // file rather than deleting one, but the check costs nothing and the two paths
  // should not have different standards.
  if (!CAPTURE_ID_RE.test(capture.id)) return [];
  const dir = path.join(capturesDir, capture.id, 'transcript');
  const rows = [];
  for (const track of capture.tracks || []) {
    if (opts.trackId && opts.trackId !== track.trackId) continue;
    if (!TRACK_ID_RE.test(track.trackId)) continue;
    const file = path.join(dir, `${track.trackId}.jsonl`);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        rows.push({ ...JSON.parse(line), lane: track.lane, trackId: track.trackId });
      } catch {
        // One unparseable row must not lose the rest of the lane.
      }
    }
  }

  // Markers ride the SAME sort, so they land where they happened rather than
  // being appended after the speech. Only the merged view asks for them: a lane
  // filter is asking what THAT microphone heard, and the assistant's own turn is
  // not something a microphone heard.
  if (opts.includeEvents && !opts.trackId) {
    for (const event of readCaptureEvents(capturesDir, capture.id)) {
      rows.push({
        t0: event.t0 ?? 0,
        // A marker is an instant, not a span. Giving it a fabricated duration
        // would make it overlap the speech around it in any view that draws one.
        t1: event.t0 ?? 0,
        text: event.text,
        lane: 'phoenix',
        trackId: event.type,
      });
    }
  }
  return rows.sort((a, b) => a.t0 - b.t0);
}

// --- the device registry ---------------------------------------------------
//
// Device identity is USER-DECLARED, and it has to be. There is no honest
// server-side signal for "the same physical machine on a different origin":
// source IP diverges BY ROUTE on one box (loopback vs the LAN adapter vs the
// Tailscale adapter), enumerateDevices ids are per-origin randomized by the
// browser, and cookies are per-origin exactly like localStorage. This app is
// reachable on four origins, so without a declared registry one laptop presents
// as four devices and can run four concurrent captures of the same room.
//
// Each origin's localStorage caches only a deviceId pointing in here; declaring
// the same NAME from a second origin binds it to the same id.

function devicesPath(configDir) {
  return path.join(configDir, DEVICES_FILE);
}

/**
 * Every registered device.
 * @param {string} configDir
 * @returns {Array<{deviceId: string, name: string, createdAt: string, lastSeenAt: string}>}
 */
export function listDevices(configDir) {
  const file = devicesPath(configDir);
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Register a device by name, or return the existing one with that name. Names
 * are compared case-insensitively after trimming, because "Desk PC" typed on a
 * phone keyboard should not become a second device.
 *
 * @param {string} configDir
 * @param {{name: string, now?: number}} opts
 * @returns {{deviceId: string, name: string, createdAt: string, lastSeenAt: string}}
 */
export function registerDevice(configDir, opts = {}) {
  const name = requireString(opts.name, 'name');
  const nowIso = new Date(opts.now ?? Date.now()).toISOString();
  const devices = listDevices(configDir);

  const existing = devices.find(d => d.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    existing.lastSeenAt = nowIso;
    ensureDir(configDir);
    atomicWrite(devicesPath(configDir), JSON.stringify(devices, null, 2));
    return existing;
  }

  const device = {
    deviceId: `dev-${randomBytes(6).toString('hex')}`,
    name,
    createdAt: nowIso,
    lastSeenAt: nowIso,
  };
  devices.push(device);
  ensureDir(configDir);
  atomicWrite(devicesPath(configDir), JSON.stringify(devices, null, 2));
  return device;
}

/**
 * Rename a device, keeping its id.
 *
 * The id is what every capture on disk points at, so renaming must never mint a
 * new one -- "Desk PC" becoming "Studio" cannot orphan a month of recordings.
 *
 * A name already held by ANOTHER device is refused. Names are not decoration
 * here: `registerDevice` matches on the name, and that match is the entire
 * mechanism by which a laptop's four origins converge on one device. Two devices
 * sharing a name would make which one a new origin binds to arbitrary.
 *
 * @param {string} configDir
 * @param {string} deviceId
 * @param {{name: string, now?: number}} opts
 * @returns {{deviceId: string, name: string, createdAt: string, lastSeenAt: string}}
 */
export function renameDevice(configDir, deviceId, opts = {}) {
  const name = requireString(opts.name, 'name');
  const devices = listDevices(configDir);

  const device = devices.find(d => d.deviceId === deviceId);
  if (!device) throw new CaptureError(`device not found: ${deviceId}`, 404, 'not_found');

  const clash = devices.find(d =>
    d.deviceId !== deviceId && d.name.toLowerCase() === name.toLowerCase());
  if (clash) {
    throw new CaptureError(
      `another device is already called ${clash.name}`, 409, 'name_taken');
  }

  device.name = name;
  device.lastSeenAt = new Date(opts.now ?? Date.now()).toISOString();
  ensureDir(configDir);
  atomicWrite(devicesPath(configDir), JSON.stringify(devices, null, 2));
  return device;
}

/**
 * Merge one override block, keeping ONLY the keys that differ from the shared
 * value. `null` REMOVES a key and the device inherits again -- the only way to
 * express that, since `undefined` cannot survive JSON.
 *
 * One function for both blocks: a second copy of "an override wins, an absent
 * key inherits, and `false` is a value" is exactly how the two copies start
 * disagreeing about what a `false` means.
 */
function mergeOverrides(current, patch) {
  const merged = { ...(current || {}), ...patch };
  for (const [key, value] of Object.entries(merged)) {
    if (value === null) delete merged[key];
  }
  return merged;
}

/** An override block must be a plain object, and is validated by the SAME rules
 *  the shared default goes through so the two cannot drift apart. */
function checkedOverride(name, value, validate) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CaptureError(`${name} must be an object`, 400, 'bad_request');
  }
  try {
    validate(value);
  } catch (err) {
    throw new CaptureError(err.message, 400, 'bad_request');
  }
  return value;
}

/**
 * Override a device's settings: the recorder's audio chain, the wake pair, the
 * headset button, the speech switch, or any of them.
 *
 * WHY PER DEVICE. Gain, echo cancellation and noise suppression are properties
 * of the ROOM and the microphone rather than of the account -- a phone on a
 * meeting table and a desk PC in a quiet office want different values. Barge-in
 * and quick re-arm are the same kind of judgement one step on: both trade
 * latency against the app waking on its OWN voice, which depends on speaker
 * volume, mic distance and how good that platform's echo canceller is.
 *
 * WHY HERE AND NOT IN THE BROWSER. localStorage is per ORIGIN and this app
 * answers on four of them, so one laptop held four copies of one setting. The
 * wake pair really did live there (`lib/deviceVoiceOverrides.ts`) until
 * 2026-08-20 and really did diverge; it now rides this registry, where identity
 * is USER-DECLARED, so an override keyed on the device id follows the machine
 * across every origin and survives a rename because the id does.
 *
 * The `headset` block (`enabled`, `output`; docs/plans/2026-10-21-headset-button.md)
 * is per device because only the browser the headset is plugged into should
 * treat Media Session play/pause as the composer mic. It merges like `wake`,
 * and `headset: null` drops the whole block.
 *
 * The `speech` block (`autoplay`; docs/plans/2026-10-27-tts-per-device-spec.md)
 * is per device because a reply is read aloud only on the device the owner asked
 * from. Absent means off. It merges like `headset`, and `speech: null` drops it.
 *
 * The blocks are independent: patching one never touches another.
 *
 * @param {string} configDir
 * @param {string} deviceId
 * @param {{audio?: object, wake?: object, headset?: object | null, speech?: object | null}} patch
 * @returns {object} the device as stored
 */
export function updateDeviceSettings(configDir, deviceId, patch = {}) {
  const devices = listDevices(configDir);
  const device = devices.find(d => d.deviceId === deviceId);
  if (!device) throw new CaptureError(`device not found: ${deviceId}`, 404, 'not_found');

  if (patch.audio !== undefined) {
    device.audio = mergeOverrides(
      device.audio, checkedOverride('audio', patch.audio, validateCaptureAudio));
  }
  if (patch.wake !== undefined) {
    device.wake = mergeOverrides(
      device.wake, checkedOverride('wake', patch.wake, validateDeviceWake));
  }
  if (patch.headset === null) {
    delete device.headset;
  } else if (patch.headset !== undefined) {
    device.headset = mergeOverrides(
      device.headset, checkedOverride('headset', patch.headset, validateDeviceHeadset));
  }
  if (patch.speech === null) {
    delete device.speech;
  } else if (patch.speech !== undefined) {
    device.speech = mergeOverrides(
      device.speech, checkedOverride('speech', patch.speech, validateDeviceSpeech));
  }

  ensureDir(configDir);
  atomicWrite(devicesPath(configDir), JSON.stringify(devices, null, 2));
  return device;
}
