/**
 * useCaptureRecorder -- the browser half of a Capture.
 *
 * IT TOUCHES NOTHING THE VOICE STACK OWNS, and that is the feature's central
 * promise. No `captureClaim`, no STT turn, no frame into `useVoiceSession`, no
 * shared `AudioContext`. It opens its OWN `getUserMedia`, attaches a
 * `MediaRecorder` to it, and POSTs opus over HTTP. Chrome allows a second
 * getUserMedia on the same device with no new prompt, and the alternative --
 * sharing `useAudioSession`'s stream -- means editing the most scar-tissued
 * module in the client to serve a feature that does not need it.
 *
 * So "Hey Phoenix" and push-to-talk keep working during a capture by
 * CONSTRUCTION rather than by careful coordination.
 *
 * The rules that decide whether a user keeps their recording live in
 * `lib/captureUploader.ts`, which is pure and tested. This file owns only the
 * real world that module describes: the microphone, the share picker, the
 * recorder, `fetch` and the timers.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createUploader, isResumableStop, MAX_BACKLOG_CHUNKS,
  type CaptureUploader, type UploaderAction,
} from '../lib/captureUploader';
import {
  SYSTEM_AUDIO_DISPLAY_CONSTRAINTS, describeShareResult, shareKindFromDisplaySurface,
} from '../lib/captureSources';
import {
  createCapture, stopCapture, rollCaptureSegment, putCaptureChunk, addCaptureTrack,
  CaptureRefusal,
} from '../lib/api/captures';
import type {
  Capture, CaptureAudioSettings, CaptureLane, CaptureSources,
} from '../lib/types/capture';
// TEMPORARY Phase 0 diagnostic -- passive, inert unless /captures?diag=1 enabled it.
import {
  diagBlob, diagQueue, diagSessionStart, diagSessionStop, diagTick,
} from '../lib/captureDiagnostics';

/**
 * MediaRecorder timeslice. Matches the server's assumption about what a chunk
 * carries (see anchorForSegment) -- change one and the other's segment anchors
 * drift.
 */
const TIMESLICE_MS = 10_000;

/**
 * A tick this much later than scheduled means the device SLEPT. The recorder's
 * output has a hole in it, so the next blob does not continue the last one and
 * must open a new segment.
 */
const SLEEP_GAP_MS = 30_000;

/** How often the pump looks for work. Small relative to the timeslice. */
const PUMP_MS = 250;

/**
 * How long a teardown waits for the queues to empty, MEASURED ON A CLOCK.
 *
 * It used to be forty pump passes, which is not a bound at all: a pass awaits
 * whatever backoff the queue asks for, and that caps at 30 seconds, so a device
 * whose network had gone could hang the Stop button for twenty minutes. It also
 * gave up far too early in the case that matters -- the user tapping Stop DURING
 * an outage, where the late drain is exactly what saves the recording.
 *
 * One pass may overshoot by up to one backoff (30 s), because the wait happens
 * inside `pump`. That is a known and bounded overshoot, not an unbounded one.
 */
const STOP_DRAIN_MS = 20_000;

/**
 * The same wait before `resume()` replaces a lane, because replacing it discards
 * its uploader and everything still queued in it. Shorter: the user is waiting
 * on a button and the audio at stake is one interrupted lane's tail.
 */
const RESUME_DRAIN_MS = 5_000;

/**
 * One real task's rest between drain passes that could not finish.
 *
 * The drain loop MUST yield to the task queue, not just the microtask queue. A
 * lane's one claimed action can be held by an interval-pump invocation that is
 * suspended in a fetch or a backoff sleep, and both of those resolve as TASKS.
 * A loop that awaits only already-resolved promises runs as an unbroken
 * microtask chain, which starves the task queue -- so the very completion that
 * would release the claim could never run, the drain burned its whole budget
 * frozen, and then abandoned the queue it existed to save.
 */
const DRAIN_POLL_MS = 25;

/**
 * What a lane rebuilds with if `resume()` somehow runs without a remembered
 * chain -- only reachable if the hook were resumed without ever having started.
 * Deliberately the plainest possible chain rather than a copy of the server's
 * defaults, which would be a second place for those values to live and drift.
 */
const DEFAULT_LANE_AUDIO: CaptureAudioSettings = {
  autoGainControl: true,
  echoCancellation: false,
  noiseSuppression: false,
  bitsPerSecond: 32000,
  gain: 1,
  levelMeter: false,
};

/**
 * How long stop() waits for a stopping recorder's final `dataavailable`.
 *
 * `MediaRecorder.stop()` flips the state synchronously and QUEUES the final
 * blob as a task -- so code that checks the upload queue synchronously after
 * calling it has not seen that blob yet. The wait is on the recorder's `stop`
 * event, which the spec queues AFTER the dataavailable; the timeout exists only
 * so a browser that never fires it cannot wedge the Stop button.
 */
const RECORDER_FLUSH_MS = 1_000;

/**
 * Stop a recorder and resolve once its final blob has been DISPATCHED.
 *
 * The handler stays attached -- this is the user-stop path, where nothing is
 * discontinuous and the flush tail is the last ten seconds of real audio,
 * continuing the segment that is open. (`silence()` is the opposite path.)
 * `onstop` is assigned before `stop()` is called, because the events are queued
 * by the call itself.
 */
function stopAndAwaitFlush(recorder: MediaRecorder): Promise<void> {
  return new Promise((resolve) => {
    if (recorder.state === 'inactive') {
      // Already stopped -- by the track's own `onended`, or an earlier pass.
      // Its stop events were queued back then, so there is no `onstop` left to
      // wait on. A user stop landing in the same tick as the event that stopped
      // the recorder can still find the tail undispatched; accepted, because
      // this path only occurs when the share ended on its own and the boundary
      // there is already ragged.
      resolve();
      return;
    }
    const timer = setTimeout(resolve, RECORDER_FLUSH_MS);
    recorder.onstop = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      recorder.stop();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

export interface CaptureRecorderState {
  capture: Capture | null;
  recording: boolean;
  /** A user-facing problem: a share with no audio, a refused capture, a dead track. */
  error: string | null;
  /** Chunks accepted and not delivered. Non-zero means audio was lost. */
  dropped: number;
  /**
   * Lanes the SERVER reaped while this device was still holding the microphone
   * -- a screen lock, a wifi handoff, anything that stalled uploads past the
   * liveness window. Non-empty means this device is silently recording nothing,
   * which is the one failure a user must be told about immediately.
   */
  interruptedLanes: CaptureLane[];
  /**
   * Peak input level, 0..1, or null when no meter is running.
   *
   * LOCAL ONLY, and it has to be: this is the microphone in THIS browser, while
   * the REC indicator otherwise shows server truth so a capture on the phone is
   * visible on the desktop. A level from another device would be meaningless
   * here, so it is null unless this browser is the one holding the stream.
   */
  level: number | null;
}

interface LaneRunner {
  lane: CaptureLane;
  /** What the RECORDER reads: the raw stream, or the gain stage's output. */
  stream: MediaStream;
  /** What `getUserMedia` handed over. Held separately because it is what has to
   *  be stopped to release the microphone -- stopping the gain stage's output
   *  would leave the device light on. */
  source: MediaStream;
  recorder: MediaRecorder;
  uploader: CaptureUploader;
  graph: CaptureAudioGraph;
}

/**
 * A software gain stage and a level tap, built ONLY when one of them is wanted.
 *
 * `gain === 1` with the meter off returns the raw stream and builds nothing, so
 * the default path is byte-identical to having no graph at all -- which matters,
 * because this is the first `AudioContext` in the capture path and every one of
 * them is a thing that can fail, suspend or be blocked by an OS.
 *
 * IT IS THE CAPTURE'S OWN CONTEXT AND NEVER THE VOICE STACK'S. Invariant 1 says
 * capture shares no `AudioContext` with the live voice path, and it still does
 * not: this one is created here, held by this lane, and closed with it -- the
 * same relationship its own `getUserMedia` already has.
 *
 * ON FAILURE IT RETURNS THE RAW STREAM. That is a deliberate, stated exception
 * to this repo's no-fallback rule, and the trade is explicit: a recording is
 * worth more than a level bar, and refusing to record because a meter could not
 * be built would be the wrong way round. The caller surfaces the warning.
 */
export interface CaptureAudioGraph {
  stream: MediaStream;
  /** 0..1 peak of the last frame, or null when no meter was built. */
  readLevel: (() => number) | null;
  close: () => void;
}

export function buildAudioGraph(
  source: MediaStream, audio: CaptureAudioSettings,
): CaptureAudioGraph {
  const wantsGain = audio.gain !== 1;
  const wantsMeter = audio.levelMeter;
  if (!wantsGain && !wantsMeter) {
    return { stream: source, readLevel: null, close: () => {} };
  }

  const Ctor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return { stream: source, readLevel: null, close: () => {} };

  const ctx = new Ctor();
  try {
    // A context can be born SUSPENDED (the autoplay policy). The Rec click was
    // a gesture, but `start()` awaited getUserMedia and a network round trip
    // before this line, so the construction may no longer count as inside one
    // -- iOS Safari especially. For the METER that only means reading zeros
    // until the nudge below resolves, and the recorder is untouched. For the
    // GAIN STAGE it means the recorder is fed by a MediaStreamDestination that
    // PRODUCES NO SAMPLES: a recording that is silent for as long as the
    // context stays suspended, possibly all of it -- the one outcome this
    // feature must never risk, and worse than the clipping the gain was set to
    // cure. So the gain path is REFUSED on a suspended context; the throw lands
    // in the caller's catch, which records the RAW stream and says so.
    if (ctx.state === 'suspended') {
      void ctx.resume()?.catch?.(() => { /* the OS said no; the meter reads zeros */ });
      if (wantsGain) {
        throw new Error('this browser suspended the audio graph, so the software '
          + 'gain stage cannot be trusted to pass audio');
      }
    }

    const input = ctx.createMediaStreamSource(source);
    let node: AudioNode = input;

    if (wantsGain) {
      const gain = ctx.createGain();
      gain.gain.value = audio.gain;
      node.connect(gain);
      node = gain;
    }

    let readLevel: (() => number) | null = null;
    if (wantsMeter) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      node.connect(analyser);
      const frame = new Float32Array(analyser.fftSize);
      readLevel = () => {
        analyser.getFloatTimeDomainData(frame);
        let peak = 0;
        for (const v of frame) {
          const abs = Math.abs(v);
          if (abs > peak) peak = abs;
        }
        return peak;
      };
      // The analyser is a TAP, not a stage: it must not be what feeds the
      // destination, or a gain of 1 would route audio through it for no reason.
    }

    // Only a gain stage changes the audio, so only then is a new stream needed.
    // With the meter alone the recorder keeps the original stream and the
    // analyser simply watches it.
    if (!wantsGain) return { stream: source, readLevel, close: () => { void ctx.close(); } };

    const dest = ctx.createMediaStreamDestination();
    node.connect(dest);
    return {
      stream: dest.stream,
      readLevel,
      close: () => { void ctx.close(); },
    };
  } catch (err) {
    // The context is real even when its nodes are not: every AudioContext holds
    // a hardware audio route, and the caller's raw-stream fallback never sees
    // this one to close it.
    void ctx.close();
    throw err;
  }
}

/**
 * Stop a recorder so that NOTHING more of its output can reach the queue.
 *
 * The detach is the whole point and it must come first. `stop()` raises one
 * final `dataavailable` carrying whatever the encoder still holds -- a
 * mid-stream blob with no container header. Fed back through the same handler,
 * it used to be the blob that opened the next segment (on the sleep path a
 * boundary was already pending, so the tail CONSUMED it), and a segment begun
 * with a headerless blob is rejected by ffprobe in its entirety.
 *
 * The uploader refuses such a blob too, but that is a second line of defence
 * against a mistake this makes structurally impossible. The cost is up to one
 * timeslice of audio, at a boundary where the recording already has a hole.
 */
function silence(recorder: MediaRecorder): void {
  recorder.ondataavailable = null;
  try {
    if (recorder.state !== 'inactive') recorder.stop();
  } catch { /* already stopped */ }
}

/**
 * Is this lane's recorder owed a restart?
 *
 * ONE predicate for all three sources -- a 409 refusal, the sleep gap, and a
 * backlog overflow -- because each of them ends a recorder session and the
 * uploader is the single place that knows one has ended. The overflow is the
 * case that used to have no path here at all: it set a segment boundary that
 * nobody was ever told about, so the next chunk opened a segment with
 * mid-stream audio.
 */
function restartDue(lane: LaneRunner): boolean {
  const stats = lane.uploader.stats();
  if (!stats.restartOwed || stats.stopped) return false;
  // NEVER restart into a full backlog. The fresh blob would be dropped for want
  // of room, which opens another boundary, so a half-hour outage would restart
  // the recorder every ten seconds to no purpose -- and each restart costs the
  // encoder's buffered tail. The flag stays set; this waits for room.
  if (stats.queued >= MAX_BACKLOG_CHUNKS) return false;
  return lane.recorder.state === 'recording';
}

export interface UseCaptureRecorder extends CaptureRecorderState {
  /** Begin a capture on this device. Resolves with the capture once it is
   *  recording, or throws. `audio` is this DEVICE's resolved chain, not the
   *  shared floor. The capture is returned because a caller that must REPORT
   *  its id (a chat card's `started`) cannot read it off state in the same tick. */
  start: (opts: {
    deviceId: string; deviceName: string; sources: CaptureSources;
    audio: CaptureAudioSettings;
  }) => Promise<Capture>;
  /** End this device's capture. Flushes what is queued first. */
  stop: () => Promise<void>;
  /**
   * Reopen every reaped lane on a NEW track and carry on recording.
   *
   * A new track, never a revived one: track statuses are terminal precisely so
   * the hole in the audio stays visible in the record instead of being papered
   * over. Without this, a device whose track was reaped keeps a live microphone
   * and delivers nothing, forever.
   */
  resume: () => Promise<void>;
}

export function useCaptureRecorder(): UseCaptureRecorder {
  const [capture, setCapture] = useState<Capture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dropped, setDropped] = useState(0);
  const [interruptedLanes, setInterruptedLanes] = useState<CaptureLane[]>([]);
  const [level, setLevel] = useState<number | null>(null);

  const lanesRef = useRef<LaneRunner[]>([]);
  const captureRef = useRef<Capture | null>(null);
  const pumpRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastTickRef = useRef(0);
  const mountedRef = useRef(true);
  /**
   * Chunks lost with an uploader that was DISCARDED WHOLE, which is the one way
   * audio can go missing without `droppedChunks` seeing it.
   *
   * The queue counts every drop it makes itself (`abandonQueue`), but that
   * counter dies with the uploader -- and `resume()` replaces a reaped lane's
   * runner, and `stop()` tears every runner down. Whatever was still queued at
   * that moment is audio the device recorded and could not deliver, and the
   * module's own rule is that such a chunk is counted, never silently forgotten.
   */
  const abandonedRef = useRef(0);
  /**
   * The audio chain this capture started with.
   *
   * `resume()` rebuilds a reaped lane and must rebuild it the SAME way -- a lane
   * that came back with different gain would change how the recording sounds
   * halfway through, in a file the user hears as one thing. Held in a ref rather
   * than re-read from the server, so a settings change made mid-recording
   * applies to the NEXT capture rather than to the middle of this one.
   */
  const audioRef = useRef<CaptureAudioSettings | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  /**
   * Publish how much audio this device accepted and could not deliver.
   *
   * SUMMED across every lane, plus what went with a discarded uploader. The pump
   * used to publish ONE lane's figure per pass, so with `sources: 'both'` the
   * system lane's count simply overwrote the microphone's and a user watching
   * that number was told about half of what they had lost.
   */
  const reportDropped = useCallback(() => {
    let total = abandonedRef.current;
    for (const lane of lanesRef.current) total += lane.uploader.stats().droppedChunks;
    setDropped(total);
  }, []);

  /**
   * Open the microphone. Separate from the voice stack's, deliberately.
   *
   * The three processors come from the DEVICE's resolved settings rather than
   * being hardcoded, which is what they were: `echoCancellation: true` with a
   * config field that nothing read, and the other two nailed off. They are
   * properties of the room and the microphone, so a phone on a meeting table
   * and a desk PC can now disagree about them.
   */
  const openMic = useCallback(async (audio: CaptureAudioSettings): Promise<MediaStream> => {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: audio.echoCancellation,
        noiseSuppression: audio.noiseSuppression,
        autoGainControl: audio.autoGainControl,
      },
    });
  }, []);

  /**
   * Open system audio through the share picker.
   *
   * Chrome REFUSES an audio-only getDisplayMedia, so video is requested and its
   * track stopped immediately. What the user PICKS then decides whether there is
   * any audio at all, and a share with none must fail loudly rather than record
   * a silent lane for two hours.
   */
  const openSystem = useCallback(async (): Promise<MediaStream> => {
    const stream = await navigator.mediaDevices.getDisplayMedia(
      SYSTEM_AUDIO_DISPLAY_CONSTRAINTS as DisplayMediaStreamOptions,
    );
    const video = stream.getVideoTracks()[0];
    const surface = (video?.getSettings() as { displaySurface?: string })?.displaySurface;
    const verdict = describeShareResult({
      hasAudioTrack: stream.getAudioTracks().length > 0,
      shareKind: shareKindFromDisplaySurface(surface),
    });

    // The video was only ever the price of admission.
    for (const t of stream.getVideoTracks()) t.stop();

    if (!verdict.ok) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error(verdict.message);
    }
    return stream;
  }, []);

  const teardownLanes = useCallback(() => {
    for (const lane of lanesRef.current) {
      silence(lane.recorder);
      lane.graph.close();
      // The SOURCE, which is what holds the microphone. Stopping only the gain
      // stage's output would leave the device light on and the mic claimed.
      for (const t of lane.source.getTracks()) t.stop();
      for (const t of lane.stream.getTracks()) t.stop();
    }
    lanesRef.current = [];
  }, []);

  /**
   * Perform one action the uploader asked for and report the outcome.
   *
   * Every branch settles. A claimed action that is never settled wedges that
   * lane's queue forever, because `next()` will not hand out another.
   */
  const perform = useCallback(async (lane: LaneRunner, action: UploaderAction) => {
    try {
      if (action.kind === 'roll-segment') {
        const { segId } = await rollCaptureSegment(action.captureId, action.trackId);
        lane.uploader.settle({ kind: 'segment-rolled', segId });
        return;
      }
      const ack = await putCaptureChunk(
        action.captureId, action.trackId, action.segId, action.seq, action.chunk,
        { late: action.late },
      );
      lane.uploader.settle({ kind: 'chunk-stored', seq: action.seq, replayed: !!ack.replayed });
    } catch (err) {
      if (err instanceof CaptureRefusal) {
        // A `roll-segment` refusal ends the recorder's session: the refused
        // chunk and everything queued behind it belonged to a run the server
        // will no longer accept, and none of them can open the replacement
        // segment. The uploader records that a restart is owed -- there is no
        // second bookkeeping here to fall out of step with it.
        lane.uploader.settle({
          kind: 'refused', status: err.status, code: err.code, message: err.message,
        });
        return;
      }
      lane.uploader.settle({
        kind: 'network-error', message: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  /**
   * Attach a FRESH MediaRecorder to a stream and start it, feeding one uploader.
   *
   * THE FIRST BLOB IS FLAGGED, and that flag is the whole reason this is a
   * function rather than three lines inside `makeLane`. Only the first blob of a
   * MediaRecorder session carries a container header, so only it may open a
   * segment -- and the uploader has no way to see a recorder, so it has to be
   * told. The same function serves the initial wiring and every restart, which
   * is what stops the two drifting: a restart that forgot to flag its first blob
   * would silently drop the whole segment's worth of audio that followed.
   */
  const makeRecorder = useCallback((
    stream: MediaStream, uploader: CaptureUploader, audio: CaptureAudioSettings,
  ): MediaRecorder => {
    // audioBitsPerSecond, because the browser's own choice was ~211 kbps for a
    // single voice -- 127 MB for 84 minutes, measured on a real recording. That
    // number is the phone's upload, the disk ceiling and the retention window
    // all at once, and 32 kbps opus is transparent for speech.
    const recorder = new MediaRecorder(stream, {
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: audio.bitsPerSecond,
    });
    let sessionFirst = true;
    recorder.ondataavailable = (e) => {
      diagBlob(stream, e.data.size); // TEMPORARY Phase 0 diagnostic
      if (!e.data.size) return;
      uploader.enqueue(e.data, { sessionFirst });
      // Cleared whether or not the queue accepted it: the flag describes the
      // BLOB -- this recorder will never emit a header again -- not the outcome.
      sessionFirst = false;
    };

    // The user ending the share from the browser's own bar stops THIS lane;
    // the capture and any other lane carry on.
    for (const t of stream.getAudioTracks()) {
      t.onended = () => {
        try { if (recorder.state !== 'inactive') recorder.stop(); } catch { /* gone */ }
      };
    }
    recorder.start(TIMESLICE_MS);
    return recorder;
  }, []);

  /**
   * The pump: one claimed action per lane at a time, plus the sleep check and
   * any recorder restart the queue is owed.
   *
   * A woken device is detected HERE rather than from a visibility event, because
   * what matters is that the recorder's output has a hole in it, and a late timer
   * is the evidence of that regardless of why.
   */
  const pump = useCallback(async () => {
    const now = Date.now();
    // Named for what it means, not for the tick: `late` in this file now belongs
    // to the late-append drain, and these are different things.
    const slept = lastTickRef.current && (now - lastTickRef.current) > SLEEP_GAP_MS;
    diagTick(now, lastTickRef.current, PUMP_MS, SLEEP_GAP_MS); // TEMPORARY Phase 0 diagnostic
    lastTickRef.current = now;

    if (slept) {
      // The device slept, so the recorder's output has a hole in it: whatever it
      // produces next does not continue what it produced last.
      for (const lane of lanesRef.current) lane.uploader.rollSegment();
    }

    // Rebuild any recorder whose session can no longer open a segment. A FRESH
    // recorder, not `stop()` then `start()` on the same one: only the first blob
    // of a MediaRecorder session carries a container header, and the same-object
    // restart also fed its flush tail straight back into the queue.
    //
    // The array is REPLACED rather than edited: a value read out of a ref may not
    // be mutated (the react-hooks rule that made the old restart bookkeeping a
    // Set), and a lane holds its recorder by value.
    if (lanesRef.current.some(restartDue)) {
      lanesRef.current = lanesRef.current.map((lane) => {
        if (!restartDue(lane)) return lane;
        try {
          silence(lane.recorder);
          // The SAME chain the capture started with. A restart is a segment
          // boundary, not a change of settings -- the audio either side of it
          // has to sound like one recording.
          const recorder = makeRecorder(
            lane.stream, lane.uploader, audioRef.current ?? DEFAULT_LANE_AUDIO);
          // Acknowledged only once a replacement is actually running, so a throw
          // above leaves the restart still owed and the next pass tries again.
          lane.uploader.recorderRestarted();
          return { ...lane, recorder };
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          return lane;
        }
      });
    }

    for (const lane of lanesRef.current) {
      const action = lane.uploader.next();
      if (!action) continue;
      if (action.delayMs > 0) {
        // The uploader asked us to wait before retrying. Settling nothing leaves
        // the action claimed, which is correct: the pump retries next pass.
        await new Promise((r) => setTimeout(r, action.delayMs));
      }
      await perform(lane, action);

      const stats = lane.uploader.stats();
      if (stats.stopped) {
        // The track is over, so anything this recorder produces from here is
        // counted and thrown away. Stopping it is not tidiness: the queue is
        // draining what the device still holds, and a recorder that keeps
        // pushing would inflate the drop count with audio nobody asked it to
        // capture and burn the encoder for nothing.
        silence(lane.recorder);
      }
      if (!mountedRef.current) continue;
      reportDropped();
      if (stats.stopped) {
        setError(stats.draining
          ? `Recording stopped: ${stats.stopped.message} -- delivering ` +
            `${stats.queued} held chunk(s)`
          : `Recording stopped: ${stats.stopped.message}`);
        // A reaped TRACK is recoverable and an ended CAPTURE is not, and the
        // difference is whether the user loses the rest of what they are
        // recording. Only the recoverable one is offered.
        if (isResumableStop(stats.stopped)) {
          setInterruptedLanes(prev =>
            (prev.includes(lane.lane) ? prev : [...prev, lane.lane]));
        }
      }
    }

    // THE CAPTURE ENDED ELSEWHERE -- the card's Stop, another device, the
    // server's sweep -- and this device learned it from a refused upload
    // (`capture_not_live`, never resumable). Once the late drain has delivered
    // what it could, finish HERE: release the microphone and clear the capture,
    // so `recording` goes false and the Rec key goes idle. It used to stay
    // "stop" until pressed, and the press sent a second /stop (LIBB-07). The
    // error set above stays, saying why the recording stopped.
    const lanes = lanesRef.current;
    const ended = lanes.length > 0
      && lanes.some(l => { const st = l.uploader.stats().stopped; return st !== null && !isResumableStop(st); })
      && lanes.every(l => !l.uploader.stats().draining);
    if (ended && captureRef.current) {
      if (pumpRef.current) {
        clearInterval(pumpRef.current);
        pumpRef.current = null;
      }
      let undelivered = 0;
      for (const lane of lanes) undelivered += lane.uploader.stats().queued;
      abandonedRef.current += undelivered;
      if (mountedRef.current) reportDropped();
      teardownLanes();
      captureRef.current = null;
      if (mountedRef.current) setCapture(null);
    }

    // TEMPORARY Phase 0 diagnostic
    for (const lane of lanesRef.current) diagQueue(lane.lane, lane.uploader);
  }, [perform, makeRecorder, reportDropped, teardownLanes]);

  /**
   * Wire one lane: a fresh uploader plus a fresh recorder on the given stream.
   */
  const makeLane = useCallback((
    captureId: string, laneName: CaptureLane, source: MediaStream, trackId: string,
    audio: CaptureAudioSettings,
  ): LaneRunner => {
    const uploader = createUploader({ captureId, trackId });
    // A recording is worth more than a level bar: if the graph cannot be built
    // this records from the raw stream and says so, rather than failing.
    let graph: CaptureAudioGraph;
    try {
      graph = buildAudioGraph(source, audio);
    } catch (err) {
      setError(`Recording without the level meter: ${err instanceof Error ? err.message : err}`);
      graph = { stream: source, readLevel: null, close: () => {} };
    }
    return {
      lane: laneName,
      stream: graph.stream,
      source,
      graph,
      recorder: makeRecorder(graph.stream, uploader, audio),
      uploader,
    };
  }, [makeRecorder]);

  const start = useCallback(async (opts: {
    deviceId: string; deviceName: string; sources: CaptureSources;
    /** This device's resolved audio chain -- see CAPTURE_AUDIO_DEFAULTS. The
     *  server resolves it so the override rule has ONE implementation. */
    audio: CaptureAudioSettings;
  }) => {
    setError(null);
    setDropped(0);
    abandonedRef.current = 0;
    audioRef.current = opts.audio;
    setInterruptedLanes([]);

    // The picker comes FIRST, before any capture exists on the server. A share
    // the user cancels or gets wrong would otherwise leave a live capture with
    // no audio behind it, occupying its device's one slot.
    const wantMic = opts.sources === 'mic' || opts.sources === 'both';
    const wantSystem = opts.sources === 'system' || opts.sources === 'both';
    const streams: { lane: CaptureLane; stream: MediaStream }[] = [];
    try {
      // The three processors apply to the MIC lane only. A system share is a
      // picker stream the browser hands over whole; asking it for gain control
      // would be asking the wrong thing of the wrong device.
      if (wantMic) streams.push({ lane: 'mic', stream: await openMic(opts.audio) });
      if (wantSystem) streams.push({ lane: 'system', stream: await openSystem() });
    } catch (err) {
      for (const s of streams) for (const t of s.stream.getTracks()) t.stop();
      throw err;
    }

    let created: Capture;
    try {
      created = await createCapture({
        deviceId: opts.deviceId, deviceName: opts.deviceName, sources: opts.sources,
      });
    } catch (err) {
      for (const s of streams) for (const t of s.stream.getTracks()) t.stop();
      throw err;
    }

    captureRef.current = created;
    setCapture(created);

    lanesRef.current = streams.map(({ lane, stream }) => {
      const track = created.tracks.find((t) => t.lane === lane);
      if (!track) throw new Error(`server opened no ${lane} track`);
      return makeLane(created.id, lane, stream, track.trackId, opts.audio);
    });

    lastTickRef.current = Date.now();
    pumpRef.current = setInterval(() => { void pump(); }, PUMP_MS);
    diagSessionStart(created.id); // TEMPORARY Phase 0 diagnostic
    return created;
  }, [openMic, openSystem, pump, makeLane]);

  /**
   * Pump until every queue is empty or the clock runs out.
   *
   * Returns whether they emptied. Shared by `stop()` and `resume()`, which are
   * the two places a queue is about to be thrown away -- and a queue holds audio
   * the user recorded, not scratch state.
   */
  const drainQueues = useCallback(async (budgetMs: number): Promise<boolean> => {
    const queued = () => lanesRef.current.reduce((n, l) => n + l.uploader.stats().queued, 0);
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline) {
      const before = queued();
      if (before === 0) return true;
      await pump();
      const after = queued();
      if (after === 0) return true;
      // A REAL task's rest, never just a microtask -- see DRAIN_POLL_MS -- but
      // ONLY when the pass achieved nothing, which is exactly the shape of the
      // starvation: the lane's one claim is held by a suspended interval-pump
      // invocation, so this loop had no work to do and would otherwise spin as
      // an unbroken microtask chain, starving the task queue of the very fetch
      // completion or backoff timer that releases the claim.
      //
      // A pass that DID deliver has already been to the task queue (its upload
      // resolved there), so resting after it would only add 25 ms per chunk to
      // a drain the user is waiting on -- 4.5 seconds across a full backlog, out
      // of a 20-second budget meant for the audio, not for sleeping.
      if (after === before) await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
    }
    return false;
  }, [pump]);

  const stop = useCallback(async () => {
    diagSessionStop(); // TEMPORARY Phase 0 diagnostic
    if (pumpRef.current) {
      clearInterval(pumpRef.current);
      pumpRef.current = null;
    }
    // Stop the recorders first so their final blobs are queued, then drain. The
    // handler stays ATTACHED here, unlike a restart: nothing is discontinuous,
    // so the flush tail continues the segment that is open and dropping it would
    // throw away the last ten seconds of every recording.
    //
    // And WAIT for those blobs before draining. stop() queues the final
    // `dataavailable` as a task, so a drain that checked its queues on the very
    // next line found them empty (on a good network they usually are), declared
    // itself done, and tore the handlers down -- the tail then dispatched into a
    // detached handler and the last partial timeslice of every cleanly-stopped
    // recording was silently dropped.
    await Promise.all(lanesRef.current.map((lane) => stopAndAwaitFlush(lane.recorder)));
    const emptied = await drainQueues(STOP_DRAIN_MS);

    // WHAT IS ABOUT TO BE LOST, said out loud. Tearing down discards these
    // uploaders, and a queue that never emptied is audio the device recorded and
    // could not deliver -- previously abandoned without appearing in any count.
    let undelivered = 0;
    for (const lane of lanesRef.current) undelivered += lane.uploader.stats().queued;
    abandonedRef.current += undelivered;
    // Published BEFORE the teardown, while the lanes whose counters it sums are
    // still there to sum.
    if (mountedRef.current) reportDropped();
    teardownLanes();

    const id = captureRef.current?.id;
    captureRef.current = null;
    if (mountedRef.current) {
      setCapture(null);
      if (!emptied && undelivered > 0) {
        setError(`Stopped with ${undelivered} chunk(s) still undelivered -- ` +
          'the network did not come back in time.');
      }
    }
    if (id) {
      // Report the stop even if the drain gave up: a capture left recording is
      // reaped by the server's liveness sweep, but five minutes later and marked
      // interrupted, which is a worse record of what happened.
      try { await stopCapture(id); } catch { /* the sweep will finalize it */ }
    }
  }, [drainQueues, teardownLanes, reportDropped]);

  /**
   * Reopen every reaped lane on a new track.
   *
   * The MediaStream is untouched -- it was never the thing that failed; the
   * server reaped the track because uploads stalled. What must be replaced is the
   * TRACK (server-side) and the UPLOADER and MediaRecorder that address it: a
   * recorder restart is what makes the next blob carry a container header, and a
   * new segment begun with a mid-stream blob is undecodable in its entirety.
   */
  const resume = useCallback(async () => {
    const id = captureRef.current?.id;
    if (!id) return;

    // FIRST, let the reaped lane deliver what it is still holding. Replacing a
    // runner discards its uploader, and a reaped lane's queue is exactly the
    // audio recorded during whatever stalled it -- the queue drains it as late
    // appends onto the segment it already owns, which is the only chance that
    // audio gets. Bounded on a clock: the user is waiting on a button.
    await drainQueues(RESUME_DRAIN_MS);

    // The array is REPLACED rather than its entries edited: a value read out of
    // a ref may not be mutated (the same rule that made `restartRef` a Set), and
    // a reaped lane needs a whole new uploader and recorder anyway.
    const next: LaneRunner[] = [];
    for (const runner of lanesRef.current) {
      const before = runner.uploader.stats();
      if (!isResumableStop(before.stopped)) {
        next.push(runner);
        continue;
      }
      // Whatever the drain above could not deliver dies with this uploader, and
      // its own `droppedChunks` dies with it too. Carried out here, or the count
      // the user reads would quietly shrink at the moment audio was lost.
      abandonedRef.current += before.queued + before.droppedChunks;

      const updated = await addCaptureTrack(id, runner.lane);
      captureRef.current = updated;
      if (mountedRef.current) setCapture(updated);

      // The new track is the LAST one the server opened for this lane.
      const fresh = [...updated.tracks].reverse()
        .find(t => t.lane === runner.lane && t.status === 'recording');
      if (!fresh) throw new Error(`server opened no new ${runner.lane} track`);

      // Detached before stopping, like every other restart: the old recorder's
      // flush tail belongs to a session that is over and to a TRACK the server
      // has already reaped.
      silence(runner.recorder);
      // The SOURCE stream is reused -- the microphone, not the gain stage's
      // output. It was never what failed: the server reaped the track because
      // uploads stalled, and the mic has been open and delivering nothing ever
      // since. The old graph is closed and a fresh one built on the same chain,
      // because a lane that came back sounding different would be a change the
      // user hears in the middle of one recording.
      runner.graph.close();
      next.push(makeLane(id, runner.lane, runner.source, fresh.trackId,
        audioRef.current ?? DEFAULT_LANE_AUDIO));
    }
    lanesRef.current = next;

    if (mountedRef.current) {
      reportDropped();
      setInterruptedLanes([]);
      setError(null);
    }
  }, [makeLane, drainQueues, reportDropped]);

  /**
   * Poll the level while recording. 10 Hz, which is fast enough to see a clip
   * and slow enough to cost nothing; the analyser itself is already reading the
   * live signal, so this only samples what it holds.
   */
  useEffect(() => {
    // No reset here on purpose: clearing state from inside an effect costs an
    // extra render pass and the linter is right to refuse it. The value is
    // DERIVED as null when nothing is recording, at the return below, which is
    // also the honest statement -- a level without a recording is not a level.
    if (!capture) return;
    const id = setInterval(() => {
      let peak: number | null = null;
      for (const lane of lanesRef.current) {
        const read = lane.graph.readLevel;
        if (!read) continue;
        const value = read();
        if (peak === null || value > peak) peak = value;
      }
      setLevel(peak);
    }, 100);
    return () => clearInterval(id);
  }, [capture]);

  useEffect(() => () => {
    if (pumpRef.current) clearInterval(pumpRef.current);
    teardownLanes();
  }, [teardownLanes]);

  return {
    capture, recording: capture !== null, error, dropped, interruptedLanes,
    // Null whenever nothing is recording, whatever the last poll left behind.
    level: capture ? level : null,
    start, stop, resume,
  };
}
