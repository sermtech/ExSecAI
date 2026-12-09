import { describe, it, expect } from 'vitest';
import {
  createUploader,
  isResumableStop,
  uploadBackoffMs,
  FIRST_BACKOFF_MS,
  MAX_BACKOFF_MS,
  MAX_BACKLOG_CHUNKS,
  type CaptureUploader,
  type PutChunkAction,
  type RollSegmentAction,
  type UploaderAction,
} from './captureUploader';

const CAPTURE = 'capture-2026-07-30_10-00-00-abc123';
const TRACK = 'mic-1';

/** Distinct blobs, so a test can assert WHICH one is being sent by identity. */
function blob(label: string): Blob {
  return new Blob([label]);
}

function uploader(maxBacklog?: number): CaptureUploader {
  return createUploader({ captureId: CAPTURE, trackId: TRACK, maxBacklog });
}

/**
 * The FIRST blob of a MediaRecorder session: the only one carrying a container
 * header, and therefore the only one that may open a segment.
 */
function head(u: CaptureUploader, chunk: Blob): void {
  u.enqueue(chunk, { sessionFirst: true });
}

/** A continuation blob of the session already running. */
function tail(u: CaptureUploader, chunk: Blob): void {
  u.enqueue(chunk);
}

/** A whole recorder session's worth of blobs: one header, then continuations. */
function session(u: CaptureUploader, chunks: Blob[]): void {
  chunks.forEach((c, i) => (i === 0 ? head(u, c) : tail(u, c)));
}

function expectRoll(action: UploaderAction | null): RollSegmentAction {
  expect(action?.kind).toBe('roll-segment');
  return action as RollSegmentAction;
}

function expectPut(action: UploaderAction | null): PutChunkAction {
  expect(action?.kind).toBe('put-chunk');
  return action as PutChunkAction;
}

/** Roll the first segment, since almost every test needs one. */
function openSegment(u: CaptureUploader, segId = 'seg-0001'): void {
  expectRoll(u.next());
  u.settle({ kind: 'segment-rolled', segId });
}

describe('uploadBackoffMs', () => {
  it('doubles from the first delay and caps', () => {
    expect(uploadBackoffMs(1)).toBe(FIRST_BACKOFF_MS);
    expect(uploadBackoffMs(2)).toBe(FIRST_BACKOFF_MS * 2);
    expect(uploadBackoffMs(3)).toBe(FIRST_BACKOFF_MS * 4);
    expect(uploadBackoffMs(20)).toBe(MAX_BACKOFF_MS);
    expect(uploadBackoffMs(200)).toBe(MAX_BACKOFF_MS);
  });

  it('rejects an attempt number that is not a 1-based try count', () => {
    expect(() => uploadBackoffMs(0)).toThrow(/positive integer/);
    expect(() => uploadBackoffMs(-1)).toThrow(/positive integer/);
    expect(() => uploadBackoffMs(1.5)).toThrow(/positive integer/);
  });
});

describe('createUploader construction', () => {
  it('fails fast on a missing capture or track', () => {
    expect(() => createUploader({ captureId: '', trackId: TRACK })).toThrow(/captureId/);
    expect(() => createUploader({ captureId: CAPTURE, trackId: '' })).toThrow(/trackId/);
  });

  it('fails fast on a backlog cap that cannot hold anything', () => {
    expect(() => createUploader({ captureId: CAPTURE, trackId: TRACK, maxBacklog: 0 }))
      .toThrow(/positive integer/);
  });

  it('starts idle: no work until a chunk arrives', () => {
    const u = uploader();
    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, currentSegId: null, nextSeq: 0 });
  });

  it('owes no restart at construction: its recorder is already fresh', () => {
    // The one place `restartOwed` and the internal "next chunk must carry a
    // header" requirement differ. A brand-new uploader needs a header-carrying
    // blob AND already has a recorder about to deliver one, so a caller that
    // restarted on this would stop that recorder 250 ms in, before its first
    // blob, on every pass -- and it would never produce one.
    expect(uploader().stats().restartOwed).toBe(false);
  });
});

describe('only a header-carrying blob may open a segment', () => {
  it('drops a mid-stream blob that would have to open one', () => {
    // A MediaRecorder blob that is not the first of its stream carries no
    // container header. Beginning a segment with one produces a file ffprobe
    // rejects outright ("EBML header parsing failed"), and nothing appended
    // after a headerless start can be read either -- so the cost is the WHOLE
    // segment, not the one chunk. Verified against real opus.
    const u = uploader();
    tail(u, blob('mid-stream'));

    expect(u.stats()).toMatchObject({ queued: 0, droppedChunks: 1 });
    expect(u.next()).toBeNull();
  });

  it('accepts the session-first blob that follows it', () => {
    const u = uploader();
    tail(u, blob('mid-stream'));
    const fresh = blob('fresh');
    head(u, fresh);

    openSegment(u);
    expect(expectPut(u.next()).chunk).toBe(fresh);
  });

  it('starts a NEW segment for every session-first blob, boundary or not', () => {
    // A fresh recorder session is not contiguous with whatever was being
    // written before it, and its header would sit mid-file in the segment it
    // was appended to. So the restart itself is the boundary -- there is no
    // arming order to get wrong.
    const u = uploader();
    head(u, blob('a'));
    openSegment(u, 'seg-0001');
    expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });

    const afterRestart = blob('after-restart');
    head(u, afterRestart);
    expectRoll(u.next());
    u.settle({ kind: 'segment-rolled', segId: 'seg-0002' });
    const put = expectPut(u.next());
    expect(put).toMatchObject({ segId: 'seg-0002', seq: 0 });
    expect(put.chunk).toBe(afterRestart);
  });
});

describe('the happy path', () => {
  it('opens a segment before the first chunk and numbers from 0', () => {
    const u = uploader();
    const a = blob('a');
    const b = blob('b');
    session(u, [a, b]);

    const roll = expectRoll(u.next());
    expect(roll).toMatchObject({ captureId: CAPTURE, trackId: TRACK, attempt: 1, delayMs: 0 });
    u.settle({ kind: 'segment-rolled', segId: 'seg-0001' });

    const first = expectPut(u.next());
    expect(first).toMatchObject({ segId: 'seg-0001', seq: 0, attempt: 1, delayMs: 0 });
    expect(first.chunk).toBe(a);
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });

    const second = expectPut(u.next());
    expect(second.seq).toBe(1);
    expect(second.chunk).toBe(b);
    u.settle({ kind: 'chunk-stored', seq: 1, replayed: false });

    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, chunksStored: 2, segmentsRolled: 1, nextSeq: 2 });
  });

  it('keeps exactly one request in flight', () => {
    const u = uploader();
    session(u, [blob('a'), blob('b')]);
    openSegment(u);

    expectPut(u.next());
    // The claim is held until it is settled, so no second chunk can race it.
    expect(u.next()).toBeNull();
    expect(u.next()).toBeNull();
    expect(u.stats().inFlight).toBe(true);

    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });
    expect(u.stats().inFlight).toBe(false);
    expect(expectPut(u.next()).seq).toBe(1);
  });

  it('treats a replay as delivered, advancing the queue exactly once', () => {
    const u = uploader();
    const a = blob('a');
    const b = blob('b');
    session(u, [a, b]);
    openSegment(u);

    expect(expectPut(u.next()).chunk).toBe(a);
    // The first response was dropped in transit, we retried, and the server
    // recognised the seq it already holds.
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: true });

    const after = expectPut(u.next());
    expect(after.seq).toBe(1);
    expect(after.chunk).toBe(b);            // not `a` a second time
    expect(u.stats()).toMatchObject({ queued: 1, chunksStored: 1, nextSeq: 1 });
  });
});

describe('rolling a segment', () => {
  it('drops the refused chunk AND the rest of its dead run', () => {
    // The refused chunk was never written, and it cannot be kept: it is a
    // mid-stream blob and cannot open the replacement segment. Neither can
    // anything queued behind it, which all came from the same session -- and
    // leaving those in place is how the first of them used to become seq 0 of
    // the next segment and cost that segment entire.
    const u = uploader();
    const a = blob('a');
    const b = blob('b');
    const c = blob('c');
    session(u, [a, b, c]);
    openSegment(u);

    expectPut(u.next());                                            // `a`, seq 0
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });     // `a` landed
    expectPut(u.next());                                            // `b`, seq 1
    u.settle({
      kind: 'refused', status: 409, code: 'roll-segment',
      message: 'chunk 1 does not follow -1 -- roll to a new segment',
    });

    expect(u.stats()).toMatchObject({
      queued: 0, chunksStored: 1, currentSegId: null, droppedChunks: 2,
    });
    expect(u.stats().restartOwed).toBe(true);
    expect(u.next()).toBeNull();

    // Only the restarted recorder's first blob can begin the new segment.
    const afterRestart = blob('after-restart');
    u.recorderRestarted();
    head(u, afterRestart);
    expectRoll(u.next());
    u.settle({ kind: 'segment-rolled', segId: 'seg-0002' });
    const put = expectPut(u.next());
    expect(put).toMatchObject({ segId: 'seg-0002', seq: 0 });
    expect(put.chunk).toBe(afterRestart);
  });

  it('keeps a session-first chunk that is already queued behind the refusal', () => {
    // The purge stops at the first blob that CAN open a segment. It came from a
    // later session, so it is not part of the run the server refused, and it is
    // exactly what the new segment needs.
    const u = uploader();
    session(u, [blob('a'), blob('b')]);
    openSegment(u);
    expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });

    const nextSession = blob('next-session');
    head(u, nextSession);                    // the recorder restarted meanwhile

    expectPut(u.next());                     // `b`, seq 1
    u.settle({ kind: 'refused', status: 409, code: 'roll-segment', message: 'gap' });

    expect(u.stats()).toMatchObject({ queued: 1, droppedChunks: 1 });
    expect(u.stats().restartOwed).toBe(false);   // the blob it needs is in hand
    expectRoll(u.next());
    u.settle({ kind: 'segment-rolled', segId: 'seg-0002' });
    expect(expectPut(u.next()).chunk).toBe(nextSession);
  });

  it('applies an explicit roll to the NEXT chunk, not to what is already queued', () => {
    const u = uploader();
    const a = blob('a');
    const afterSleep = blob('after-sleep');
    head(u, a);
    openSegment(u);

    // The device woke up: the recorder gapped, so everything from here is a new
    // stream. `a` came from the old one and still belongs to seg-0001.
    u.rollSegment();
    expect(u.stats().restartOwed).toBe(true);
    u.recorderRestarted();
    head(u, afterSleep);

    const stillOld = expectPut(u.next());
    expect(stillOld).toMatchObject({ segId: 'seg-0001', seq: 0 });
    expect(stillOld.chunk).toBe(a);
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });

    expectRoll(u.next());
    u.settle({ kind: 'segment-rolled', segId: 'seg-0002' });

    const fresh = expectPut(u.next());
    expect(fresh).toMatchObject({ segId: 'seg-0002', seq: 0 });
    expect(fresh.chunk).toBe(afterSleep);
    expect(u.stats().segmentsRolled).toBe(2);
  });

  it('drops the flush tail a restart would push in after an explicit roll', () => {
    // stop() raises a final `dataavailable` carrying the rest of the current
    // stream. That blob has no header, and on the sleep path a boundary was
    // already pending -- so it used to CONSUME the boundary and be marked as
    // starting the segment, which is the corruption this rule exists to stop.
    // The caller detaches its handler before stopping, and this is the second
    // line of defence.
    const u = uploader();
    head(u, blob('a'));
    openSegment(u);
    expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });

    u.rollSegment();
    tail(u, blob('flush-tail'));

    expect(u.stats()).toMatchObject({ queued: 0, droppedChunks: 1 });
    expect(u.stats().restartOwed).toBe(true);
    expect(u.next()).toBeNull();
  });

  it('does not roll again for a chunk whose boundary has been spent', () => {
    const u = uploader();
    u.rollSegment();
    u.recorderRestarted();
    head(u, blob('a'));
    tail(u, blob('b'));

    expectRoll(u.next());
    u.settle({ kind: 'segment-rolled', segId: 'seg-0001' });

    // Without clearing the boundary flag this would be a second roll, forever.
    expect(expectPut(u.next()).seq).toBe(0);
  });

  it('survives a transport failure DURING a roll without losing the chunk', () => {
    const u = uploader();
    const a = blob('a');
    head(u, a);

    expect(expectRoll(u.next())).toMatchObject({ attempt: 1, delayMs: 0 });
    u.settle({ kind: 'network-error', message: 'offline' });

    const retry = expectRoll(u.next());
    expect(retry).toMatchObject({ attempt: 2, delayMs: uploadBackoffMs(1) });
    u.settle({ kind: 'network-error', message: 'offline' });
    expect(expectRoll(u.next())).toMatchObject({ attempt: 3, delayMs: uploadBackoffMs(2) });

    u.settle({ kind: 'segment-rolled', segId: 'seg-0001' });
    const put = expectPut(u.next());
    expect(put).toMatchObject({ seq: 0, attempt: 1, delayMs: 0 });   // failures reset
    expect(put.chunk).toBe(a);
    expect(u.stats()).toMatchObject({ queued: 1, droppedChunks: 0 });
  });
});

describe('transport failures', () => {
  it('retries the same seq with the same blob and a growing delay', () => {
    const u = uploader();
    const a = blob('a');
    session(u, [a, blob('b')]);
    openSegment(u);

    for (const attempt of [1, 2, 3, 4]) {
      const put = expectPut(u.next());
      expect(put.seq).toBe(0);
      expect(put.chunk).toBe(a);
      expect(put.attempt).toBe(attempt);
      expect(put.delayMs).toBe(attempt === 1 ? 0 : uploadBackoffMs(attempt - 1));
      u.settle({ kind: 'network-error', message: 'ECONNRESET' });
    }
    expect(u.stats()).toMatchObject({ queued: 2, failures: 4, droppedChunks: 0 });

    const put = expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: put.seq, replayed: false });
    expect(u.stats().failures).toBe(0);
  });

  it('never gives up on a transport failure -- only the server ends a track', () => {
    const u = uploader();
    head(u, blob('a'));
    openSegment(u);
    for (let i = 0; i < 50; i += 1) {
      expect(u.next()).not.toBeNull();
      u.settle({ kind: 'network-error', message: 'offline' });
    }
    expect(u.stats().stopped).toBeNull();
    expect(u.next()).not.toBeNull();
  });
});

describe('the track ending', () => {
  for (const code of ['capture_not_live', 'track_not_recording'] as const) {
    it(`stops on ${code} and reports why`, () => {
      const u = uploader();
      session(u, [blob('a'), blob('b')]);
      openSegment(u);
      expectPut(u.next());

      // The stop arrives while a chunk is in flight -- the ordinary shape, since
      // the liveness sweep runs while the device is still recording.
      u.settle({ kind: 'refused', status: 409, code, message: `track is ${code}` });

      const stats = u.stats();
      expect(stats.stopped).toEqual({ status: 409, code, message: `track is ${code}` });
      expect(stats.inFlight).toBe(false);
      // The queue is KEPT. See the drain below: this is audio the device
      // recorded and is still holding, and the server refusing new audio does
      // not make it worthless.
      expect(stats.queued).toBe(2);
      expect(stats.draining).toBe(true);
      expect(stats.droppedChunks).toBe(0);
    });
  }

  it('counts chunks the recorder pushes after the stop instead of hiding them', () => {
    const u = uploader();
    session(u, [blob('a'), blob('b')]);
    openSegment(u);
    expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });
    expectPut(u.next());
    u.settle({ kind: 'refused', status: 409, code: 'capture_not_live', message: 'ended' });

    // What was already queued drains. What arrives AFTER the stop does not: the
    // recorder is being torn down and nothing new is wanted.
    tail(u, blob('late-1'));
    head(u, blob('late-2'));
    expect(u.stats().droppedChunks).toBe(2);
    expect(u.stats().queued).toBe(1);
  });

  it('stops on any other refusal rather than retrying it', () => {
    const u = uploader();
    head(u, blob('a'));
    expectRoll(u.next());
    u.settle({ kind: 'refused', status: 404, code: 'not_found', message: 'track not found' });
    expect(u.stats().stopped).toMatchObject({ code: 'not_found', status: 404 });
    // Nothing to drain into: the roll never produced a segment, so the queued
    // chunk has nowhere to go and is counted as lost.
    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, droppedChunks: 1 });
  });
});

describe('the late drain', () => {
  /** A track the server has finished with, holding three undelivered chunks. */
  function reaped(): CaptureUploader {
    const u = uploader();
    session(u, [blob('a'), blob('b'), blob('c'), blob('d')]);
    openSegment(u);
    expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });
    expectPut(u.next());
    u.settle({
      kind: 'refused', status: 409, code: 'track_not_recording',
      message: 'the liveness sweep reaped this track',
    });
    return u;
  }

  it('keeps delivering held audio as LATE appends, in order', () => {
    // The whole point. The client buffers thirty minutes and retries forever, so
    // an outage does not lose audio by itself -- what lost it was discarding the
    // queue the moment the server refused. Nothing is stored on the device; what
    // was missing was a way to deliver what is already held.
    const u = reaped();
    expect(u.stats().queued).toBe(3);

    for (const seq of [1, 2, 3]) {
      const put = expectPut(u.next());
      expect(put).toMatchObject({ segId: 'seg-0001', seq, late: true });
      u.settle({ kind: 'chunk-stored', seq, replayed: false });
    }

    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, draining: false, droppedChunks: 0 });
    expect(u.stats().chunksStored).toBe(4);
  });

  it('retries a late append through a transport failure', () => {
    // The network coming and going is the ordinary shape of the situation that
    // produced the backlog in the first place.
    const u = reaped();
    expectPut(u.next());
    u.settle({ kind: 'network-error', message: 'still offline' });

    const retry = expectPut(u.next());
    expect(retry).toMatchObject({ seq: 1, late: true, attempt: 2 });
    u.settle({ kind: 'chunk-stored', seq: 1, replayed: false });
    expect(u.stats().queued).toBe(2);
  });

  it('ends the drain on a refusal, rather than retrying the same head forever', () => {
    // Every reason the server can refuse a late append -- the audio expired, the
    // day is up, the segment is no longer last -- means the same thing: the rest
    // of this backlog cannot be delivered. Without ending here the pump would
    // retry the same chunk indefinitely.
    const u = reaped();
    expectPut(u.next());
    u.settle({ kind: 'refused', status: 409, code: 'too_late', message: 'ended over a day ago' });

    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, draining: false, droppedChunks: 3 });
  });

  it('halts at a chunk that would need a new segment', () => {
    // Opening a segment needs a live capture, and a segment anchored at upload
    // time would place an hour of audio after the meeting ended. A pure outage
    // leaves one contiguous run so nothing is reached; a sleep during it can put
    // a boundary mid-queue, and the audio after that boundary is the accepted
    // cost of refusing late rolls.
    const u = uploader();
    session(u, [blob('a'), blob('b')]);
    openSegment(u);
    expectPut(u.next());
    u.settle({ kind: 'chunk-stored', seq: 0, replayed: false });

    u.rollSegment();                       // the device slept mid-outage
    u.recorderRestarted();
    head(u, blob('after-sleep'));
    tail(u, blob('after-sleep-2'));

    expectPut(u.next());                   // `b`, still the old segment
    u.settle({
      kind: 'refused', status: 409, code: 'capture_not_live', message: 'ended',
    });

    // `b` drains: it belongs to the segment the server already holds.
    const put = expectPut(u.next());
    expect(put).toMatchObject({ seq: 1, late: true });
    u.settle({ kind: 'chunk-stored', seq: 1, replayed: false });

    // The two after the boundary cannot: they need a segment that cannot be
    // opened. Dropped and COUNTED, not silently left in a queue that looks alive.
    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, droppedChunks: 2, chunksStored: 2 });
  });

  it('drops everything when the stop lands before any segment exists', () => {
    const u = uploader();
    head(u, blob('a'));
    tail(u, blob('b'));
    expectRoll(u.next());
    u.settle({
      kind: 'refused', status: 409, code: 'capture_not_live', message: 'ended',
    });
    expect(u.next()).toBeNull();
    expect(u.stats()).toMatchObject({ queued: 0, droppedChunks: 2 });
  });
});

describe('the bounded backlog', () => {
  it('exposes a cap sized for the design timeslice', () => {
    expect(MAX_BACKLOG_CHUNKS).toBe(180);
  });

  it('drops chunks past the cap, counts them, and OWES a restart', () => {
    // The overflow opens a segment boundary, and the caller has to be told:
    // it used to set the boundary silently, so the next chunk began a new
    // segment with a mid-stream blob and the whole segment was unreadable.
    const u = uploader(3);
    const kept = [blob('0'), blob('1'), blob('2')];
    session(u, kept);
    tail(u, blob('dropped-1'));
    tail(u, blob('dropped-2'));

    expect(u.stats()).toMatchObject({ queued: 3, droppedChunks: 2 });
    expect(u.stats().restartOwed).toBe(true);

    openSegment(u);
    for (const [seq, chunk] of kept.entries()) {
      const put = expectPut(u.next());
      expect(put.seq).toBe(seq);
      expect(put.chunk).toBe(chunk);
      u.settle({ kind: 'chunk-stored', seq, replayed: false });
    }

    // The audio after the gap is not contiguous with seg-0001, so it must not be
    // concatenated onto it: a new segment, starting at seq 0, opened by a blob
    // that carries a header.
    const afterGap = blob('after-gap');
    u.recorderRestarted();
    head(u, afterGap);
    expectRoll(u.next());
    u.settle({ kind: 'segment-rolled', segId: 'seg-0002' });
    const put = expectPut(u.next());
    expect(put).toMatchObject({ segId: 'seg-0002', seq: 0 });
    expect(put.chunk).toBe(afterGap);
  });

  it('keeps owing a restart while the backlog stays full', () => {
    // What the caller must NOT do is restart into a full queue: the fresh blob
    // would be dropped for want of room, opening another boundary, so a
    // half-hour outage would restart the recorder every ten seconds to no
    // purpose. The flag stays set; the caller waits for room.
    const u = uploader(2);
    session(u, [blob('0'), blob('1')]);
    tail(u, blob('overflow'));
    expect(u.stats().restartOwed).toBe(true);

    u.recorderRestarted();
    head(u, blob('fresh-but-no-room'));
    expect(u.stats()).toMatchObject({ queued: 2, droppedChunks: 2 });
    expect(u.stats().restartOwed).toBe(true);
  });
});

describe('settle guards', () => {
  it('throws when nothing is in flight', () => {
    const u = uploader();
    expect(() => u.settle({ kind: 'chunk-stored', seq: 0, replayed: false }))
      .toThrow(/no request in flight/);
  });

  it('throws when the settlement does not match the claimed action', () => {
    const u = uploader();
    head(u, blob('a'));
    expectRoll(u.next());
    expect(() => u.settle({ kind: 'chunk-stored', seq: 0, replayed: false }))
      .toThrow(/settled a roll-segment/);
    expect(() => u.settle({
      kind: 'refused', status: 409, code: 'roll-segment', message: 'x',
    })).toThrow(/roll-segment refusal against a roll-segment request/);

    u.settle({ kind: 'segment-rolled', segId: 'seg-0001' });
    expectPut(u.next());
    expect(() => u.settle({ kind: 'segment-rolled', segId: 'seg-0002' }))
      .toThrow(/settled a put-chunk/);
  });

  it('throws on an ack for a seq that is not the one in flight', () => {
    const u = uploader();
    head(u, blob('a'));
    openSegment(u);
    expectPut(u.next());
    expect(() => u.settle({ kind: 'chunk-stored', seq: 7, replayed: false }))
      .toThrow(/ack for seq 7 while seq 0 was in flight/);
  });
});

describe('drained against a server that enforces the seq contract', () => {
  /**
   * A stand-in for `capture-store.js#appendChunk`: only lastSeq + 1 is written,
   * a replay of lastSeq writes nothing, a gap refuses. Driving the queue through
   * it proves the ordering end to end rather than one transition at a time.
   */
  type PutResult = { replayed: boolean } | { refused: 'roll-segment' };

  function fakeServer() {
    const segments = new Map<string, { lastSeq: number; parts: string[] }>();
    let n = 0;
    return {
      segments,
      roll(): string {
        n += 1;
        const segId = `seg-${String(n).padStart(4, '0')}`;
        segments.set(segId, { lastSeq: -1, parts: [] });
        return segId;
      },
      put(segId: string, seq: number, body: string): PutResult {
        const seg = segments.get(segId);
        if (!seg) throw new Error(`no such segment ${segId}`);
        if (seq === seg.lastSeq) return { replayed: true };
        if (seq !== seg.lastSeq + 1) return { refused: 'roll-segment' as const };
        seg.lastSeq = seq;
        seg.parts.push(body);
        return { replayed: false };
      },
    };
  }

  it('delivers every chunk in order across a forced roll and a dropped response', async () => {
    const server = fakeServer();
    const u = uploader();
    const labels = ['a', 'b', 'c', 'd', 'e'];
    const bodies = new Map<Blob, string>();
    const chunks = labels.map((label) => {
      const c = blob(label);
      bodies.set(c, label);
      return c;
    });
    session(u, chunks);

    let loseNextResponse = true;
    let corruptOnce = true;

    for (let guard = 0; guard < 100; guard += 1) {
      // A restart owed means the recorder was rebuilt and its first blob is the
      // one that opens the next segment -- the real caller's behaviour, modelled
      // here so the drain does not simply stall.
      if (u.stats().restartOwed) {
        u.recorderRestarted();
        const resumed = blob('resumed');
        bodies.set(resumed, 'resumed');
        head(u, resumed);
      }
      const action = u.next();
      if (!action) break;
      if (action.kind === 'roll-segment') {
        u.settle({ kind: 'segment-rolled', segId: server.roll() });
        continue;
      }
      const body = bodies.get(action.chunk);
      expect(body).toBeDefined();

      // Once, pretend the server's segment moved on under us (the shape a
      // restart or a lost chunk produces): the write is refused as a gap.
      if (corruptOnce && action.seq === 2) {
        corruptOnce = false;
        u.settle({
          kind: 'refused', status: 409, code: 'roll-segment', message: 'gap',
        });
        continue;
      }

      const result = server.put(action.segId, action.seq, body as string);
      if ('refused' in result) {
        u.settle({ kind: 'refused', status: 409, code: result.refused, message: 'gap' });
        continue;
      }
      // Once, the write lands but the response never gets back. The caller
      // reports a transport failure and retries the same seq; the server sees a
      // replay.
      if (loseNextResponse && action.seq === 1) {
        loseNextResponse = false;
        u.settle({ kind: 'network-error', message: 'response lost' });
        continue;
      }
      u.settle({ kind: 'chunk-stored', seq: action.seq, replayed: result.replayed });
    }

    const written = [...server.segments.values()].flatMap((s) => s.parts);

    // The refusal costs the chunk it refused AND the rest of that recorder
    // session, which is correct rather than a shortfall: every one of them is a
    // mid-stream blob with no container header, so none can begin the new
    // segment, and keeping one would make that whole segment undecodable
    // instead of costing a chunk. What must hold is that the loss is EXACTLY
    // that run, that everything else arrives once and in order, and that every
    // drop is accounted for rather than silent.
    expect(written).toEqual(['a', 'b', 'resumed']);
    expect(u.stats()).toMatchObject({ queued: 0, droppedChunks: 3, chunksStored: 3 });
    expect(server.segments.size).toBe(2);       // the forced roll produced a boundary

    // Every chunk this queue took responsibility for is either on the server or
    // counted as lost. Nothing evaporates.
    expect(u.stats().chunksStored + u.stats().droppedChunks).toBe(labels.length + 1);
  });
});

describe('isResumableStop', () => {
  it('separates a reaped TRACK from an ended CAPTURE', () => {
    // The whole point of the split: one loses the rest of the meeting if the UI
    // gets it wrong, the other has nothing left to write to.
    expect(isResumableStop({ code: 'track_not_recording', status: 409, message: '' })).toBe(true);
    expect(isResumableStop({ code: 'capture_not_live', status: 409, message: '' })).toBe(false);
  });

  it('a track that never stopped is not offered a resume', () => {
    expect(isResumableStop(null)).toBe(false);
  });

  it('an unrecognised code is NOT resumable', () => {
    // Fail closed. Retrying into a server that refused for a reason this build
    // does not know about would loop, and the honest answer is that this client
    // cannot tell whether resuming is safe.
    expect(isResumableStop({ code: 'something_new', status: 409, message: '' })).toBe(false);
  });
});
