// @vitest-environment jsdom
/**
 * The browser half of a capture, against a fake MediaRecorder and a fake server.
 *
 * WHAT THIS EXISTS TO CATCH. A MediaRecorder blob that is not the first of its
 * session carries no container header, so a segment begun with one is rejected
 * by ffprobe in its entirety -- the loss is the whole segment, not the chunk.
 * The pure queue (`captureUploader`) enforces that rule and is tested directly.
 * What it cannot see is the RECORDER, and the recorder is where the rule was
 * actually broken: `stop()` raises a final `dataavailable` carrying the rest of
 * the current stream, the old restart kept the same recorder and the same
 * handler, so that headerless tail went straight back into the queue -- and on
 * the sleep path a boundary was already pending, so the tail CONSUMED it and
 * was marked as starting the new segment.
 *
 * So the assertion that matters is a property of what reaches the SERVER: every
 * chunk written as seq 0 of a segment must be a blob some recorder emitted
 * first. The fake recorder below raises a flush tail on `stop()` exactly as the
 * real one does, so a regression here fails rather than merely being invisible.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Capture } from '../lib/types/capture';

// --- a fake MediaRecorder ---------------------------------------------------

interface RecordedPut {
  segId: string;
  seq: number;
  body: string;
}

/** Blobs carry a readable label so a test can say WHICH one landed where. */
function labelled(label: string): Blob {
  return new Blob([label]);
}

/** Every blob any recorder emitted as the first of its session. */
const sessionHeads = new Set<string>();

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static nextId = 0;
  /**
   * Hold each stop's flush tail until a test releases it.
   *
   * `dataavailable` is an EVENT: it dispatches on a later turn of the loop, to
   * whatever handler is attached at dispatch time. Delivering it synchronously
   * from `stop()` is convenient but hides the ordering that makes detaching the
   * handler load-bearing rather than decorative -- a tail that lands AFTER the
   * replacement session's first blob would otherwise be a legitimate-looking
   * continuation of the new segment.
   */
  static deferTail = false;
  /**
   * Dispatch the tail on a REAL task, as a browser does. The spec has `stop()`
   * flip the state synchronously and QUEUE tasks for `dataavailable` and `stop`
   * -- so any code that checks the queue synchronously after calling stop() has
   * not seen the final blob yet. The sync default above hid exactly that race.
   */
  static asyncTail = false;

  readonly id: number;
  readonly stream: MediaStream;
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  /** Fired after the flush tail, in the spec's order: dataavailable, then stop. */
  onstop: (() => void) | null = null;
  private emitted = 0;
  private pendingTail: (() => void) | null = null;

  /** What the recorder was CONSTRUCTED with -- the bitrate lives here. */
  readonly options: MediaRecorderOptions | undefined;

  constructor(stream: MediaStream, options?: MediaRecorderOptions) {
    this.options = options;
    this.stream = stream;
    this.id = FakeMediaRecorder.nextId++;
    FakeMediaRecorder.instances.push(this);
  }

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    // THE FLUSH TAIL. A real MediaRecorder raises one last `dataavailable` on
    // stop, carrying whatever the encoder still holds -- mid-stream data with no
    // container header. It is deliberately NOT registered in `sessionHeads`.
    // Read through `this.ondataavailable` at DISPATCH time, as a real event
    // dispatch does, so a handler detached in between really does stop it.
    this.pendingTail = () => {
      this.ondataavailable?.({ data: labelled(`r${this.id}-flush-tail`) });
    };
    if (FakeMediaRecorder.asyncTail) setTimeout(() => this.flushTail(), 0);
    else if (!FakeMediaRecorder.deferTail) this.flushTail();
  }

  /** Dispatch the tail this recorder's stop raised, if it has not gone yet,
   *  then the `stop` event -- the order the spec queues them in. */
  flushTail(): void {
    const tail = this.pendingTail;
    this.pendingTail = null;
    tail?.();
    this.onstop?.();
  }

  /** One timeslice of audio from this session. */
  emit(): string {
    const label = `r${this.id}-blob${this.emitted}`;
    if (this.emitted === 0) sessionHeads.add(label);
    this.emitted += 1;
    this.ondataavailable?.({ data: labelled(label) });
    return label;
  }
}

// --- a fake captures API ----------------------------------------------------

const puts: RecordedPut[] = [];
const rolled: string[] = [];
/** Set to a code to make the NEXT chunk PUT be refused with it. */
let refuseNextPutWith: string | null = null;
/** Set to a code to make EVERY chunk PUT be refused -- the track is really over. */
let refuseAllPutsWith: string | null = null;
/** Make the NEXT chunk PUT hang this long before answering. A network answer is
 *  a TASK, never a microtask, so the hang resolves on a timer -- which is what
 *  makes it starvable by a microtask-spinning drain loop. */
let hangNextPutMs = 0;
/** How many chunk PUTs are currently suspended in that hang. */
let pendingPuts = 0;

vi.mock('../lib/api/captures', () => {
  class CaptureRefusal extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.name = 'CaptureRefusal';
      this.status = status;
      this.code = code;
    }
  }
  const track = (trackId: string) => ({
    trackId,
    lane: 'mic' as const,
    status: 'recording' as const,
    lastChunkAt: null,
    endedAtMs: null,
    terminalAtMs: null,
    transcribedThroughMs: 0,
    segments: [],
  });
  const capture = (trackIds: string[]): Capture => ({
    id: 'capture-2026-07-31_10-00-00-aaaaaa',
    deviceId: 'dev-1',
    deviceName: 'Desk PC',
    groupId: null,
    sources: 'mic',
    status: 'recording',
    startedAt: '2026-07-31T10:00:00.000Z',
    startedAtMs: 0,
    endedAt: null,
    endReason: null,
    keep: false,
    title: null,
    engine: null,
    language: null,
    tracks: trackIds.map(track),
    transcribedThroughMs: 0,
    organizedThroughMs: 0,
    organizedAt: null,
  });
  return {
    CaptureRefusal,
    createCapture: vi.fn(async () => capture(['mic-1'])),
    stopCapture: vi.fn(async () => ({})),
    // The recovery path: a NEW track, never a revived one, returned as the last
    // of the capture's tracks -- which is where `resume()` looks for it.
    addCaptureTrack: vi.fn(async () => capture(['mic-1', 'mic-2'])),
    rollCaptureSegment: vi.fn(async () => {
      const segId = `seg-${String(rolled.length + 1).padStart(4, '0')}`;
      rolled.push(segId);
      return { segId };
    }),
    putCaptureChunk: vi.fn(
      async (_id: string, _trackId: string, segId: string, seq: number, chunk: Blob) => {
        if (hangNextPutMs > 0) {
          const ms = hangNextPutMs;
          hangNextPutMs = 0;
          pendingPuts += 1;
          await new Promise((r) => setTimeout(r, ms));
          pendingPuts -= 1;
        }
        const code = refuseNextPutWith || refuseAllPutsWith;
        if (code) {
          refuseNextPutWith = null;
          throw new CaptureRefusal(409, code, `refused: ${code}`);
        }
        puts.push({ segId, seq, body: await chunk.text() });
        return { seq, bytes: 1, replayed: false };
      },
    ),
  };
});

import { useCaptureRecorder, buildAudioGraph } from './useCaptureRecorder';

// --- the browser ------------------------------------------------------------

function fakeStream(): MediaStream {
  const track = { stop: vi.fn(), onended: null } as unknown as MediaStreamTrack;
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
  } as unknown as MediaStream;
}

/** The chain a device records with. `gain: 1` + meter off builds NO audio graph,
 *  so the default path through these tests is the one with no AudioContext. */
const AUDIO = {
  autoGainControl: true,
  echoCancellation: false,
  noiseSuppression: false,
  bitsPerSecond: 32000,
  gain: 1,
  levelMeter: false,
};

/** Every constraint object getUserMedia was asked for. */
const gotUserMedia = vi.fn(async (_constraints?: MediaStreamConstraints) => fakeStream());

const START = {
  deviceId: 'dev-1', deviceName: 'Desk PC', sources: 'mic' as const, audio: AUDIO,
};

beforeEach(() => {
  puts.length = 0;
  rolled.length = 0;
  sessionHeads.clear();
  refuseNextPutWith = null;
  refuseAllPutsWith = null;
  gotUserMedia.mockClear();
  hangNextPutMs = 0;
  pendingPuts = 0;
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.nextId = 0;
  FakeMediaRecorder.deferTail = false;
  FakeMediaRecorder.asyncTail = false;
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: gotUserMedia },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The live recorder: the most recently constructed one. */
function recorder(): FakeMediaRecorder {
  const r = FakeMediaRecorder.instances[FakeMediaRecorder.instances.length - 1];
  expect(r).toBeDefined();
  return r;
}

/** Let the 250 ms pump run until `check` holds. */
async function settle(check: () => void): Promise<void> {
  await waitFor(check, { timeout: 4000, interval: 25 });
}

/** Render the hook and start a capture, which every test below begins with. */
async function startCapture() {
  const rendered = renderHook(() => useCaptureRecorder());
  await act(async () => { await rendered.result.current.start(START); });
  return rendered;
}

/**
 * THE INVARIANT. Every segment on the server was opened by a blob that some
 * recorder emitted first, and no flush tail was written anywhere.
 */
function assertEverySegmentHasAHeader(): void {
  for (const put of puts) {
    expect(put.body).not.toMatch(/flush-tail/);
    if (put.seq === 0) {
      expect(sessionHeads.has(put.body),
        `seg ${put.segId} was opened by ${put.body}, which is not the first blob ` +
        'of any recorder session and therefore carries no container header')
        .toBe(true);
    }
  }
}

describe('useCaptureRecorder', () => {
  it('opens a segment with the recorder\'s first blob and appends the rest', async () => {
    const { unmount } = await startCapture();

    act(() => { recorder().emit(); });
    act(() => { recorder().emit(); });

    await settle(() => expect(puts.length).toBe(2));
    expect(puts[0]).toMatchObject({ segId: 'seg-0001', seq: 0 });
    expect(puts[1]).toMatchObject({ segId: 'seg-0001', seq: 1 });
    assertEverySegmentHasAHeader();
    unmount();
  });

  it('never sends the flush tail of a recorder it restarted', async () => {
    // A `roll-segment` refusal ends the session: the refused chunk cannot open
    // the replacement segment, so the recorder is rebuilt. The old one's
    // `stop()` raises its tail, and that tail must reach nothing.
    const { unmount } = await startCapture();

    const first = recorder();
    act(() => { first.emit(); });
    await settle(() => expect(puts.length).toBe(1));

    refuseNextPutWith = 'roll-segment';
    act(() => { first.emit(); });
    await settle(() => expect(FakeMediaRecorder.instances.length).toBe(2));

    expect(first.state).toBe('inactive');
    expect(recorder()).not.toBe(first);
    // The tail was raised -- the fake stop() always raises one -- and went
    // nowhere. Detaching the handler is what makes that structural.
    expect(puts.some(p => p.body.includes('flush-tail'))).toBe(false);

    // And the fresh recorder's first blob opens the new segment.
    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(2));
    expect(puts[1]).toMatchObject({ segId: 'seg-0002', seq: 0 });
    assertEverySegmentHasAHeader();
    unmount();
  });

  it('never writes a flush tail that lands after the next session has begun', async () => {
    // THE CASE THAT MAKES THE DETACH LOAD-BEARING. By the time a real
    // `dataavailable` dispatches, the replacement recorder may already have
    // delivered its header blob -- so the queue no longer needs a session-first
    // chunk and would accept the tail as an ordinary continuation, writing
    // mid-stream bytes of a dead session into the middle of the new segment.
    // Detaching the handler before stopping is what makes that impossible;
    // the queue's own rule cannot see it coming.
    FakeMediaRecorder.deferTail = true;
    const { unmount } = await startCapture();

    const first = recorder();
    act(() => { first.emit(); });
    await settle(() => expect(puts.length).toBe(1));

    refuseNextPutWith = 'roll-segment';
    act(() => { first.emit(); });
    await settle(() => expect(FakeMediaRecorder.instances.length).toBe(2));

    // The new session opens seg-0002 BEFORE the old recorder's tail dispatches.
    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(2));
    expect(puts[1]).toMatchObject({ segId: 'seg-0002', seq: 0 });

    act(() => { first.flushTail(); });
    await new Promise((r) => setTimeout(r, 700));      // several pump passes

    expect(puts.filter(p => p.body.includes('flush-tail'))).toEqual([]);
    assertEverySegmentHasAHeader();
    unmount();
  });

  it('restarts once, not on every pass, while the fresh blob is still coming', async () => {
    // The pump runs every 250 ms and a timeslice is 10 s, so a restart that did
    // not clear what it was owed would rebuild the recorder forty times before
    // its first blob -- and therefore never get one.
    const { unmount } = await startCapture();

    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));

    refuseNextPutWith = 'roll-segment';
    act(() => { recorder().emit(); });
    await settle(() => expect(FakeMediaRecorder.instances.length).toBe(2));

    await new Promise((r) => setTimeout(r, 900));      // several pump passes
    expect(FakeMediaRecorder.instances.length).toBe(2);
    expect(recorder().state).toBe('recording');
    unmount();
  });

  it('keeps the flush tail when the USER stops, because it is real audio', async () => {
    // The one stop that is NOT a restart. Nothing is discontinuous here: the
    // tail continues the segment that is open, so it is queued and drained like
    // any other chunk, and dropping it would throw away the last ten seconds of
    // every recording.
    const { result, unmount } = await startCapture();

    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));

    await act(async () => { await result.current.stop(); });

    expect(puts.length).toBe(2);
    expect(puts[1]).toMatchObject({ segId: 'seg-0001', seq: 1 });
    expect(puts[1].body).toMatch(/flush-tail/);
    unmount();
  });

  it('keeps the flush tail when the tail dispatches ASYNCHRONOUSLY, as a real browser does', async () => {
    // The sync-tail test above passes even without waiting, because the fake
    // delivered the tail inside stop() itself. A real MediaRecorder flips its
    // state synchronously and QUEUES the final dataavailable as a task -- so a
    // stop() that checks its queues synchronously finds them empty, tears the
    // lanes down, and the tail then dispatches into a detached handler. The
    // last partial timeslice of EVERY cleanly-stopped recording -- the words
    // said just before the user tapped Stop -- was silently dropped.
    FakeMediaRecorder.asyncTail = true;
    const { result, unmount } = await startCapture();

    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));

    await act(async () => { await result.current.stop(); });

    expect(puts.length).toBe(2);
    expect(puts[1]).toMatchObject({ segId: 'seg-0001', seq: 1 });
    expect(puts[1].body).toMatch(/flush-tail/);
    expect(result.current.dropped).toBe(0);
    unmount();
  });

  it('stop() delivers a chunk whose in-flight upload settles on a TIMER', { timeout: 5000 }, async () => {
    // The interval pump can be holding a lane's one claimed action -- an upload
    // in flight, or a backoff sleep of up to 30s -- when the user taps Stop.
    // The drain loop then has nothing it can perform, and a loop that awaits
    // only already-resolved promises spins on the microtask queue, which
    // STARVES the task queue: the very timer or network completion that would
    // release the claim can never run. The drain burned its whole budget
    // frozen, then abandoned the queue -- during an outage, exactly the audio
    // the drain exists to save.
    const { result, unmount } = await startCapture();

    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));

    // The next upload hangs until a TIMER fires -- a network answer is a task,
    // never a microtask, so this is what a slow request really looks like.
    hangNextPutMs = 300;
    act(() => { recorder().emit(); });
    // Wait until the interval pump has claimed it and is suspended in the fetch.
    await settle(() => expect(pendingPuts).toBe(1));

    await act(async () => { await result.current.stop(); });

    // The hung chunk AND the flush tail both made it out.
    expect(puts.length).toBe(3);
    expect(result.current.dropped).toBe(0);
    unmount();
  });

  it('still counts audio abandoned with a discarded uploader', async () => {
    // `resume()` replaces a reaped lane's runner, and the replaced uploader
    // takes its `droppedChunks` counter with it -- so anything it could not
    // deliver used to vanish from the one number that tells a user they lost
    // audio, at the exact moment they lost it. The queue's own rule is that a
    // chunk it cannot deliver is counted, never silently forgotten.
    const { result, unmount } = await startCapture();

    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));

    // The server reaped this track and keeps refusing, so the late drain cannot
    // deliver what is queued either -- which is what strands it.
    refuseAllPutsWith = 'track_not_recording';
    act(() => { recorder().emit(); });
    act(() => { recorder().emit(); });
    await settle(() => expect(result.current.interruptedLanes).toEqual(['mic']));
    await settle(() => expect(result.current.dropped).toBeGreaterThan(0));
    const stranded = result.current.dropped;

    // The device recovers onto a NEW track, whose uploader has never dropped
    // anything -- and the old uploader's tally goes with it.
    refuseAllPutsWith = null;
    await act(async () => { await result.current.resume(); });
    expect(result.current.interruptedLanes).toEqual([]);

    // A pump pass over the FRESH lane is what used to overwrite the count with
    // its zero, so the assertion has to come after one.
    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBeGreaterThan(1));

    expect(result.current.dropped).toBeGreaterThanOrEqual(stranded);
    unmount();
  });
});

describe('the per-device audio chain', () => {
  it('stops recording on THIS device when the capture was ended elsewhere (LIBB-07)', async () => {
    // The card's Stop (or another device, or the server sweep) ends the capture
    // on the server; this device learns it from the next refused upload. The Rec
    // key reads `recording`, so it must go idle -- it used to stay "stop" and a
    // press sent a second /stop for a capture that was already over.
    const api = await import('../lib/api/captures');
    const stopsBefore = vi.mocked(api.stopCapture).mock.calls.length;
    const { result, unmount } = await startCapture();
    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));
    expect(result.current.recording).toBe(true);

    refuseAllPutsWith = 'capture_not_live';
    act(() => { recorder().emit(); });
    await settle(() => expect(result.current.recording).toBe(false));
    expect(result.current.error).toMatch(/Recording stopped/);
    // Ended on the server already: no second stop is sent from here.
    expect(vi.mocked(api.stopCapture).mock.calls.length).toBe(stopsBefore);
    // The microphone is released.
    expect(recorder().state).toBe('inactive');
    unmount();
  });

  it('keeps recording through a RESUMABLE stop (a reaped track), offering resume', async () => {
    const { result, unmount } = await startCapture();
    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));
    refuseAllPutsWith = 'track_not_recording';
    act(() => { recorder().emit(); });
    await settle(() => expect(result.current.interruptedLanes).toEqual(['mic']));
    expect(result.current.recording).toBe(true);
    refuseAllPutsWith = null;
    unmount();
  });

  it('asks the microphone for what THIS device is tuned to', async () => {
    // These three were hardcoded -- echoCancellation true behind a config field
    // nothing read, the other two nailed off. They are properties of the room
    // and the mic, so a phone on a table and a desk PC can now disagree.
    const { unmount } = await startCapture();
    expect(gotUserMedia).toHaveBeenCalledTimes(1);
    expect(gotUserMedia.mock.calls[0][0]).toEqual({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
      },
    });
    unmount();
  });

  it('encodes at the configured bitrate, not the browser default', async () => {
    // The browser picked ~211 kbps unasked for one voice: 127 MB for 84 minutes,
    // measured on a real recording. That number is the phone's upload, the disk
    // ceiling and the retention window at once.
    const { unmount } = await startCapture();
    expect(recorder().options?.audioBitsPerSecond).toBe(32000);
    expect(recorder().options?.mimeType).toBe('audio/webm;codecs=opus');
    unmount();
  });

  it('builds NO AudioContext when there is no gain and no meter', async () => {
    // The default path must stay byte-identical to having no graph at all --
    // every AudioContext is a thing that can fail, suspend, or be blocked.
    const ctor = vi.fn();
    vi.stubGlobal('AudioContext', ctor);
    const { unmount } = await startCapture();
    expect(ctor).not.toHaveBeenCalled();
    unmount();
  });

  it('still records when the audio graph cannot be built', async () => {
    // A recording is worth more than a level bar. This is a deliberate,
    // documented exception to the repo's no-fallback rule.
    vi.stubGlobal('AudioContext', function Broken() { throw new Error('no audio'); });
    const { result, unmount } = renderHook(() => useCaptureRecorder());
    await act(async () => {
      await result.current.start({ ...START, audio: { ...AUDIO, levelMeter: true } });
    });

    act(() => { recorder().emit(); });
    await settle(() => expect(puts.length).toBe(1));
    expect(result.current.error).toMatch(/level meter/i);
    expect(result.current.recording).toBe(true);
    unmount();
  });
});

// --- the audio graph, directly ----------------------------------------------

/**
 * An AudioContext that can be born in either state. `suspended` is what the
 * autoplay policy produces when the construction is no longer inside a user
 * gesture -- and `start()` awaits getUserMedia and a network round trip between
 * the Rec click and the graph, so on iOS Safari that is the EXPECTED state.
 */
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static nextState: 'running' | 'suspended' = 'running';
  static sourceThrows = false;

  state: 'running' | 'suspended' | 'closed' = FakeAudioContext.nextState;
  resume = vi.fn(async () => { this.state = 'running'; });
  close = vi.fn(async () => { this.state = 'closed'; });
  createMediaStreamSource = vi.fn(() => {
    if (FakeAudioContext.sourceThrows) throw new Error('no source for you');
    return { connect: vi.fn() };
  });
  createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn() }));
  createAnalyser = vi.fn(() => ({
    fftSize: 0, connect: vi.fn(), getFloatTimeDomainData: vi.fn(),
  }));
  createMediaStreamDestination = vi.fn(() => ({ stream: fakeStream() }));

  constructor() { FakeAudioContext.instances.push(this); }
}

describe('buildAudioGraph', () => {
  beforeEach(() => {
    FakeAudioContext.instances = [];
    FakeAudioContext.nextState = 'running';
    FakeAudioContext.sourceThrows = false;
    vi.stubGlobal('AudioContext', FakeAudioContext);
  });

  it('routes the recorder through the gain stage when the context runs', () => {
    const source = fakeStream();
    const graph = buildAudioGraph(source, { ...AUDIO, gain: 2 });
    expect(graph.stream).not.toBe(source);
    expect(FakeAudioContext.instances[0].createGain).toHaveBeenCalled();
  });

  it('REFUSES a gain stage on a suspended context instead of recording silence', () => {
    // A suspended context's MediaStreamDestination produces NO samples, so a
    // gain graph built on one records SILENCE for as long as it stays suspended
    // -- hours, on an iOS Safari that never lifts it. That is the one outcome
    // this feature must never risk: the raw stream is loud and clipping but it
    // EXISTS. The throw lands in makeLane's catch, which records the raw stream
    // and says so.
    FakeAudioContext.nextState = 'suspended';
    const source = fakeStream();
    expect(() => buildAudioGraph(source, { ...AUDIO, gain: 2 })).toThrow(/suspended/i);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.resume).toHaveBeenCalled();
    expect(ctx.close).toHaveBeenCalled();
  });

  it('keeps a meter-only graph on a suspended context, nudged awake', () => {
    // The meter TAPS the raw stream rather than sitting in line, so a suspended
    // context costs a flat meter, never a silent recording. Reading zeros until
    // the resume resolves is honest enough; refusing to record would not be.
    FakeAudioContext.nextState = 'suspended';
    const source = fakeStream();
    const graph = buildAudioGraph(source, { ...AUDIO, levelMeter: true });
    expect(graph.stream).toBe(source);
    expect(graph.readLevel).not.toBeNull();
    expect(FakeAudioContext.instances[0].resume).toHaveBeenCalled();
  });

  it('closes the context it opened when the graph cannot be built', () => {
    // The context is real even when its nodes are not: every AudioContext holds
    // a hardware audio route, and the caller's fallback never sees the failed
    // one to close it.
    FakeAudioContext.sourceThrows = true;
    expect(() => buildAudioGraph(fakeStream(), { ...AUDIO, gain: 2 })).toThrow(/no source/);
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalled();
  });
});
