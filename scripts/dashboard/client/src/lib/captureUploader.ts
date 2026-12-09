/**
 * The upload queue for ONE capture track, with no browser, no network and no
 * timers -- so the rules that decide whether a user keeps their recording can be
 * tested without a microphone.
 *
 * The shape is deliberately inverted: this module never performs a request. You
 * push blobs in (`enqueue`), ask what to do next (`next`), do it, and report
 * what happened (`settle`). The caller owns `fetch`, `setTimeout` and the
 * `MediaRecorder`; everything worth arguing about lives here.
 *
 * WHAT THE SERVER CONTRACT FORCES (`server/lib/capture-store.js#appendChunk`):
 *
 *  - Chunks are numbered from 0 WITHIN a segment and only `lastSeq + 1` is
 *    written. So the queue must be strictly ordered and strictly serial: two
 *    chunks in flight for one segment can arrive out of order, and the second
 *    one to land is a gap.
 *  - A gap answers 409 `roll-segment` and writes NOTHING. The pending chunk is
 *    therefore still ours -- but it is DISCARDED anyway, not re-sent. See the
 *    refusal branch: a mid-stream MediaRecorder blob has no container header, so
 *    beginning a new segment with it costs the whole segment rather than the one
 *    chunk. Every drop is counted in `droppedChunks`.
 *  - A replay of `lastSeq` answers 200 with `replayed: true` and writes nothing,
 *    because a client retrying after a dropped response is ORDINARY. Both
 *    answers mean the same thing to this queue -- that chunk is on the server --
 *    so both advance it exactly once.
 *  - `capture_not_live` / `track_not_recording` mean the server has finished
 *    with this track (the liveness sweep got there first, or the user stopped
 *    the capture). Retrying cannot succeed. The queue stops and says so; the
 *    caller's recovery is a NEW track, which is a decision above this layer.
 *
 * WHAT A NETWORK FAILURE IS NOT: a reason to give up. The server is the only
 * authority that can end a track, and a phone that lost wifi in a hallway is the
 * ordinary case this whole feature exists for. A transport failure retries the
 * SAME seq forever, with a capped backoff. The bound on the damage is the
 * backlog cap below, not an attempt count.
 *
 * SEGMENT BOUNDARIES AND THE BACKLOG CAP. Chunks are numbered when they are
 * SENT, not when they are queued, so dropping a queued chunk would silently
 * concatenate two non-adjacent pieces of a webm stream into one file -- a
 * container that decodes up to the tear and then lies. That is exactly what the
 * server's seq rule exists to prevent, and it must not be reintroduced here. So
 * a drop marks a BOUNDARY: whatever is already queued still belongs to the
 * current segment and uploads in order, and the next chunk accepted after the
 * gap opens a new segment. The same mechanism serves the caller's explicit
 * `rollSegment()` (the device woke from sleep and the recorder's clock gapped).
 *
 * A new segment is a fresh, self-contained file, so the caller must restart its
 * MediaRecorder around a boundary -- the first blob after one is the only blob
 * that carries a container header. This module cannot restart anything, and does
 * not pretend to. What it CAN do, and now does, is refuse to open a segment with
 * a blob that is not one: `enqueue` takes `sessionFirst`, only a session-first
 * chunk may begin a segment, and `stats().restartOwed` tells the caller when a
 * restart is outstanding. Three shipped paths violated that rule by construction
 * -- the backlog overflow opened a boundary nobody was told about, the restart
 * itself fed the flush tail back in, and a 409 left the rest of the dead stream
 * queued -- and each one cost the WHOLE segment, not one chunk.
 */
import type { CaptureRefusalCode } from './types/capture';

/**
 * How many chunks may wait in memory. At the design's 10s timeslice this is 30
 * minutes of offline recording, at roughly 30 KB per opus chunk -- about 5 MB.
 * Past it, audio is dropped rather than growing the tab's heap without bound,
 * and every drop is counted (`droppedChunks`) and forces a segment boundary.
 */
export const MAX_BACKLOG_CHUNKS = 180;

/** First retry delay. Doubles per consecutive failure, capped below. */
export const FIRST_BACKOFF_MS = 500;

/** The ceiling on retry spacing. A device that has been offline for an hour
 *  should still notice reconnection within half a minute. */
export const MAX_BACKOFF_MS = 30_000;

/**
 * How long to wait before attempt N of the same request (N is 1-based, so the
 * FIRST retry is `uploadBackoffMs(1)`).
 *
 * Deterministic on purpose: there is no jitter, because this module is pure and
 * a random delay could not be asserted on. One device retrying one track has
 * nobody to stampede with; if capture ever fans out to many writers, jitter
 * belongs in the caller that owns the clock.
 */
export function uploadBackoffMs(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(`uploadBackoffMs: attempt must be a positive integer, got ${attempt}`);
  }
  return Math.min(FIRST_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
}

/** Open a new segment on the server, then send the pending chunk as its seq 0. */
export interface RollSegmentAction {
  kind: 'roll-segment';
  captureId: string;
  trackId: string;
  /** 1-based try number for this same action; > 1 only after a transport failure. */
  attempt: number;
  /** Wait this long before performing it. 0 on a first attempt. */
  delayMs: number;
}

export interface PutChunkAction {
  kind: 'put-chunk';
  captureId: string;
  trackId: string;
  segId: string;
  seq: number;
  chunk: Blob;
  attempt: number;
  delayMs: number;
  /**
   * Deliver this as a LATE append (`?late=1`): the server has already finished
   * with this track and the audio is a backlog held through an outage. Set only
   * while draining -- see `next()`.
   */
  late: boolean;
}

export type UploaderAction = RollSegmentAction | PutChunkAction;

/** What the caller observed. Anything that is not one of these four is a bug in
 *  the caller, and `settle` throws rather than guessing. */
export type UploaderSettlement =
  /** `POST /tracks/:trackId/segments` returned a segment id. */
  | { kind: 'segment-rolled'; segId: string }
  /** A chunk PUT returned 200. `replayed` is the server's, and is informational
   *  here: the chunk is on the server either way. */
  | { kind: 'chunk-stored'; seq: number; replayed: boolean }
  /** The server answered with a status and (usually) a `code`. */
  | { kind: 'refused'; status: number; code: string; message: string }
  /** The request never got an answer: offline, DNS, timeout, aborted. */
  | { kind: 'network-error'; message: string };

/** Why this track's queue gave up. Terminal: nothing restarts it. */
export interface UploaderStop {
  code: string;
  status: number;
  message: string;
}

/**
 * Whether a stopped track can be RESUMED, or whether the recording is over.
 *
 * The distinction is the difference between a user losing the rest of a meeting
 * and not. `track_not_recording` means the server reaped THIS track -- a phone
 * screen lock, a wifi handoff, anything that stalled uploads past the liveness
 * window -- while the capture itself is still live and still wants audio. The
 * recovery is a NEW track (`addCaptureTrack`), never a revived one, so the gap
 * stays visible in the record.
 *
 * `capture_not_live` is the opposite: the capture is over (the user stopped it
 * elsewhere, or it auto-finalized), and there is nothing to write to.
 */
export function isResumableStop(stop: UploaderStop | null): boolean {
  return stop?.code === 'track_not_recording';
}

export interface UploaderStats {
  /** Chunks waiting, including the one in flight (it is not removed until it
   *  is confirmed stored). */
  queued: number;
  inFlight: boolean;
  /** Consecutive transport failures of the request currently being retried. */
  failures: number;
  currentSegId: string | null;
  /** The seq the next chunk of the current segment will carry. */
  nextSeq: number;
  chunksStored: number;
  segmentsRolled: number;
  /** Chunks this queue accepted responsibility for and could not deliver:
   *  backlog overflow, chunks that could not open a segment, plus anything still
   *  queued when the track stopped. */
  droppedChunks: number;
  /**
   * A recorder session has ended mid-queue, so no further blob from the recorder
   * that is running can be used: the next segment needs a container header and
   * only the first blob of a session carries one.
   *
   * The caller restarts its MediaRecorder and says so with `recorderRestarted()`.
   * Until it does, every chunk that arrives is dropped and counted -- which is
   * the honest outcome, because the alternative is a segment ffprobe rejects in
   * its entirety.
   */
  restartOwed: boolean;
  /**
   * The track is over and there is still audio here that the device recorded.
   *
   * This queue is delivering it as late appends rather than discarding it --
   * see `next()`. The caller must keep pumping while this is true, and its
   * teardown must wait for it (bounded by a clock, not an attempt count).
   */
  draining: boolean;
  stopped: UploaderStop | null;
}

/** What the caller knows about a blob that this module cannot work out. */
export interface EnqueueOptions {
  /**
   * This is the FIRST blob of its MediaRecorder session, and therefore the only
   * kind that carries a container header. Only such a blob may open a segment,
   * and every such blob opens one -- a fresh session is by definition not
   * contiguous with whatever was being written before it.
   */
  sessionFirst?: boolean;
}

export interface CaptureUploader {
  /** Hand over one MediaRecorder blob. Never throws: it is called from
   *  `ondataavailable`, where a throw would be an unhandled rejection and the
   *  recorder would keep running regardless. Refusals are counted instead. */
  enqueue(chunk: Blob, opts?: EnqueueOptions): void;
  /**
   * The next request to perform, or null when there is nothing to do (queue
   * empty, a request already in flight, or the track has stopped).
   *
   * Calling this CLAIMS the action: a second call before `settle` returns null.
   * That is what enforces one request in flight at a time.
   */
  next(): UploaderAction | null;
  /** Report the outcome of the claimed action. Throws if nothing is claimed or
   *  the settlement does not match what was claimed. */
  settle(settlement: UploaderSettlement): void;
  /** Declare a discontinuity in the recorder's output: chunks enqueued from now
   *  on start a NEW segment. Already-queued chunks are unaffected -- they came
   *  from the stream that just ended and still concatenate correctly. */
  rollSegment(): void;
  /**
   * The MediaRecorder has been restarted, so a header-carrying blob is on its
   * way. Clears `restartOwed` -- and only that, never the requirement itself:
   * the next chunk accepted must still be `sessionFirst`.
   *
   * Acknowledged by the caller rather than inferred, because this module cannot
   * see a recorder. Without it, `restartOwed` would still be set on the pump's
   * next pass 250 ms later and the recorder would be restarted again, and again,
   * for the whole ten seconds before its first blob -- so it would never produce
   * one.
   */
  recorderRestarted(): void;
  stats(): UploaderStats;
}

export interface UploaderOptions {
  captureId: string;
  trackId: string;
  /** Override for tests and for a caller with a different timeslice. */
  maxBacklog?: number;
}

interface QueuedChunk {
  chunk: Blob;
  /** This chunk is not contiguous with the one before it. */
  startsSegment: boolean;
}

/** Typed so a typo in one of these literals fails to compile. */
const ROLL_SEGMENT: CaptureRefusalCode = 'roll-segment';

export function createUploader(options: UploaderOptions): CaptureUploader {
  const { captureId, trackId } = options;
  const maxBacklog = options.maxBacklog ?? MAX_BACKLOG_CHUNKS;
  if (!captureId) throw new Error('createUploader: captureId is required');
  if (!trackId) throw new Error('createUploader: trackId is required');
  if (!Number.isInteger(maxBacklog) || maxBacklog < 1) {
    throw new Error(`createUploader: maxBacklog must be a positive integer, got ${maxBacklog}`);
  }

  const queue: QueuedChunk[] = [];
  let currentSegId: string | null = null;
  let nextSeq = 0;
  let claimed: UploaderAction | null = null;
  let failures = 0;
  /**
   * The next chunk accepted must be the first blob of a MediaRecorder session,
   * because it will have to OPEN a segment and only that blob carries a
   * container header. True at construction: this queue has no segment yet.
   */
  let needsSessionFirst = true;
  /**
   * A session ended mid-queue and the caller has not yet restarted its recorder.
   * Distinct from `needsSessionFirst` in exactly one place -- construction,
   * where a fresh recorder is already running and no restart is owed. Restarting
   * it there would stop it 250 ms in, before its first blob, forever.
   */
  let restartOwed = false;
  let stopped: UploaderStop | null = null;
  let chunksStored = 0;
  let segmentsRolled = 0;
  let droppedChunks = 0;

  function enqueue(chunk: Blob, opts: EnqueueOptions = {}): void {
    const sessionFirst = opts.sessionFirst === true;
    if (stopped) {
      // The recorder is asynchronous and the stop came from the network, so a
      // chunk or two after it is expected rather than exceptional. Counted, not
      // thrown: the caller's cue to stop recording is `stats().stopped`.
      droppedChunks += 1;
      return;
    }
    if (queue.length >= maxBacklog) {
      droppedChunks += 1;
      needsSessionFirst = true;
      restartOwed = true;
      return;
    }
    if (needsSessionFirst && !sessionFirst) {
      // THE DROP THAT USED TO BE A CORRUPTED SEGMENT. This chunk has to open a
      // segment and it has no container header, so the file it began would be
      // rejected by ffprobe outright -- and nothing appended after a headerless
      // start can be read either, so the cost is the whole segment rather than
      // this one chunk. Counted like every other drop; the caller's cue that it
      // owes a recorder restart is `stats().restartOwed`.
      droppedChunks += 1;
      return;
    }
    // A session-first blob ALWAYS begins a segment, boundary pending or not. A
    // fresh session is not contiguous with what was being written before it, and
    // its header would sit mid-file in the segment it was appended to.
    queue.push({ chunk, startsSegment: needsSessionFirst || sessionFirst });
    needsSessionFirst = false;
    restartOwed = false;
  }

  function rollSegment(): void {
    if (stopped) return;
    needsSessionFirst = true;
    restartOwed = true;
  }

  function recorderRestarted(): void {
    restartOwed = false;
  }

  function next(): UploaderAction | null {
    if (claimed) return null;
    const head = queue[0];
    if (!head) return null;

    const attempt = failures + 1;
    const delayMs = failures === 0 ? 0 : uploadBackoffMs(failures);

    const segId = currentSegId;
    if (segId === null || head.startsSegment) {
      // This chunk cannot go into the segment that is open, so a new one has to
      // be opened first.
      if (stopped) {
        // THE LATE DRAIN stops at a chunk that would need a NEW segment: opening
        // one requires a live capture, and a segment anchored at upload time
        // would place an hour of audio after the meeting ended. A pure outage
        // leaves one contiguous run, so in practice nothing is reached; a sleep
        // before or during the outage can put a boundary mid-queue, and the
        // audio after it is the accepted cost of refusing late rolls.
        abandonQueue();
        return null;
      }
      claimed = { kind: 'roll-segment', captureId, trackId, attempt, delayMs };
      return claimed;
    }

    // `late` while stopped is THE LATE DRAIN. The server has finished with this
    // track, but the audio still queued here is audio the user recorded and this
    // device is still holding -- a refusal does not make it worthless, and
    // discarding it was how a network outage cost the rest of a meeting. So it
    // goes out as late appends (`?late=1`), which the server accepts onto the
    // segment it already owns without touching a liveness field.
    claimed = {
      kind: 'put-chunk',
      captureId,
      trackId,
      segId,
      seq: nextSeq,
      chunk: head.chunk,
      attempt,
      delayMs,
      late: stopped !== null,
    };
    return claimed;
  }

  /** Everything still here is lost. Counted, never silently forgotten. */
  function abandonQueue(): void {
    droppedChunks += queue.length;
    queue.length = 0;
    claimed = null;
    failures = 0;
  }

  function stop(reason: UploaderStop): void {
    stopped = reason;
    claimed = null;
    failures = 0;
    // THE QUEUE IS KEPT, and that is the whole of the offline drain. It used to
    // be discarded here, which is what turned "the network came back too late"
    // into "the rest of the recording is gone": the client had been holding all
    // of it and retrying the whole time. `next()` now delivers it late.
  }

  function settle(settlement: UploaderSettlement): void {
    const action = claimed;
    if (!action) {
      throw new Error(`captureUploader: settle('${settlement.kind}') with no request in flight`);
    }

    switch (settlement.kind) {
      case 'segment-rolled': {
        if (action.kind !== 'roll-segment') {
          throw new Error(`captureUploader: settled a ${action.kind} with a rolled segment`);
        }
        claimed = null;
        failures = 0;
        currentSegId = settlement.segId;
        nextSeq = 0;
        segmentsRolled += 1;
        // The boundary is spent. Left set, this chunk would roll a fresh segment
        // on every pass and no audio would ever be written.
        if (queue[0]) queue[0].startsSegment = false;
        return;
      }

      case 'chunk-stored': {
        if (action.kind !== 'put-chunk') {
          throw new Error(`captureUploader: settled a ${action.kind} with a stored chunk`);
        }
        if (settlement.seq !== action.seq) {
          // An ack for a different chunk means the caller crossed two requests.
          // Advancing on it would skip or repeat a seq, so it is a hard error.
          throw new Error(
            `captureUploader: ack for seq ${settlement.seq} while seq ${action.seq} was in flight`);
        }
        claimed = null;
        failures = 0;
        queue.shift();
        // From the ACTION's seq, not `nextSeq + 1`: a replay and a fresh write
        // both mean "the server holds this seq", and both advance exactly once.
        nextSeq = action.seq + 1;
        chunksStored += 1;
        return;
      }

      case 'refused': {
        if (stopped) {
          // A refusal OF A LATE APPEND ends the drain. Without this the pump
          // retries the same head forever, and a late `roll-segment` would try
          // to open a segment on a capture that has ended. Every reason the
          // server can give -- the audio expired, the window closed, the
          // segment is no longer last -- means the same thing here: the rest of
          // this backlog cannot be delivered.
          abandonQueue();
          return;
        }
        if (settlement.code === ROLL_SEGMENT) {
          if (action.kind !== 'put-chunk') {
            // The server only emits this code from appendChunk. Answering a roll
            // with it means the caller mixed up two responses. Thrown BEFORE any
            // state changes -- every guard in this function leaves the queue
            // exactly as it found it, so a caller bug cannot also lose a chunk.
            throw new Error('captureUploader: roll-segment refusal against a roll-segment request');
          }
          // The chunk was NOT written -- and it cannot be kept either.
          //
          // A MediaRecorder blob that is not the first of its stream carries no
          // container header. Making this one seq 0 of a new segment produces a
          // file ffprobe rejects outright ("EBML header parsing failed"), so the
          // loss would not be one chunk but the WHOLE segment: nothing appended
          // after a headerless start can be read either. Verified against real
          // opus, not reasoned about.
          //
          // So it is DROPPED and counted. The caller restarts its MediaRecorder
          // at a boundary (see the module header), and the first blob after that
          // restart -- which does carry a header -- becomes seq 0.
          // The head is this action's chunk: `next` only claims a put-chunk when
          // the queue has one, and nothing but `stop` removes it meanwhile.
          queue.shift();
          droppedChunks += 1;
          // AND SO IS THE REST OF THAT RUN. Everything still queued behind the
          // refused chunk came from the same recorder session, which the server
          // has just told us it can no longer accept -- and there is no segment
          // left to append it to. Left in place, the first of them became seq 0
          // of the next segment: a mid-stream blob with no container header,
          // costing that whole segment. So the queue is purged up to the first
          // blob that CAN open one, and every drop is counted.
          while (queue.length && !queue[0].startsSegment) {
            queue.shift();
            droppedChunks += 1;
          }
          claimed = null;
          failures = 0;
          currentSegId = null;
          // A surviving session-first chunk will open the next segment itself,
          // so nothing is owed. An empty queue means the running recorder's
          // output can no longer be used and must be restarted.
          needsSessionFirst = queue.length === 0;
          restartOwed = queue.length === 0;
          return;
        }
        claimed = null;
        // device_busy, disk_ceiling, capture_not_live, track_not_recording, a
        // 404, a 400 -- none of them get better by being asked again.
        stop({ code: settlement.code, status: settlement.status, message: settlement.message });
        return;
      }

      case 'network-error': {
        claimed = null;
        failures += 1;
        return;
      }
    }
  }

  function stats(): UploaderStats {
    return {
      queued: queue.length,
      inFlight: claimed !== null,
      failures,
      currentSegId,
      nextSeq,
      chunksStored,
      segmentsRolled,
      droppedChunks,
      restartOwed,
      draining: stopped !== null && queue.length > 0,
      stopped,
    };
  }

  return { enqueue, next, settle, rollSegment, recorderRestarted, stats };
}
