/**
 * Captures REST API -- the server-owned record of a long-form recording.
 *
 * Thin by design: every rule (the state machine, the refusal codes, the
 * seq/roll contract, the retention guards) lives in `lib/capture-store.js` and
 * `lib/capture-sweeper.js`. This file translates them to HTTP and nothing more.
 *
 * Two things here are load-bearing rather than incidental:
 *
 *  - THE `code` TRAVELS. The client branches on `device_busy` / `lane_limit` /
 *    `disk_ceiling` / `roll-segment` to decide what to show and what to do next
 *    (a sheet, a toast, or rolling a new segment). A bare 409 with prose would
 *    make it parse English.
 *  - LIMITS ARE READ PER REQUEST, from CONFIG/voice.json, not captured when the
 *    router is built -- the same reason `getTurnThreshold` is a function in
 *    realtime-av.js. Changing the lane cap in settings must apply to the next
 *    long-press, not after a restart.
 */
import { Router, raw } from 'express';
import fs from 'fs';
import path from 'path';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { readVoiceConfig, resolveCaptureAudio } from '../../../../core/voice-config.js';
import {
  createCapture, readCapture, updateCapture, readTranscriptRows,
  appendChunk, rollSegment, addTrack, updateTrack, listDevices, registerDevice, renameDevice,
  updateDeviceSettings, resolveSegmentPath, CaptureError,
} from '../../lib/capture-store.js';
import { organizeCapture, buildDigest, readNotes } from '../../lib/capture-organizer.js';
import { summarizeCapturesAsync } from '../../lib/capture-summary.js';
import { resetTranscription } from '../../lib/capture-transcriber.js';
import { createCaptureLock } from '../../lib/capture-lock.js';

/** One MediaRecorder timeslice. 10s of opus is far below this; the cap is a
 *  ceiling against a malformed or hostile upload, not a working size. */
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;

/** Fields a client may PATCH. `status` is deliberately absent: the lifecycle
 *  moves through /stop and the sweeper, never through a general-purpose patch. */
const PATCHABLE = new Set(['keep', 'title', 'groupId']);

/** A device-clock header as integer ms, or NaN for anything that is not plain
 *  digits. capture-store owns the refusal; this only refuses to guess. */
function headerMs(value) {
  return typeof value === 'string' && /^[0-9]{1,16}$/.test(value) ? Number(value) : Number.NaN;
}

/**
 * The one 404 on this router.
 *
 * It carries a `code` like every other refusal -- see the header. Without it a
 * client that branches on the code has to special-case one empty string, which
 * is exactly the kind of inconsistency that gets handled in one caller and
 * forgotten in the next. Written once so no route can forget it; the shared
 * `route-helpers.js#notFound` is not used here because it omits the code.
 */
function notFound(res, what) {
  res.status(404).json({ error: `${what} not found`, code: 'not_found' });
}

/**
 * Wrap a handler that calls into the store, so a refusal answers in one shape.
 *
 * A CaptureError keeps its own status AND its `code` -- see the header: the
 * client branches on the code. Anything else is a SERVER fault and is rethrown
 * for withErrorHandler to log and answer 500; see the catch for why it must not
 * become a 400. Read-only handlers are left outside this wrapper because they
 * have no refusals to translate.
 */
function withRefusals(fn) {
  return (req, res, capture) => {
    try {
      fn(req, res, capture);
    } catch (err) {
      if (err instanceof CaptureError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      // NOT a 400. Anything that is not a CaptureError is a SERVER fault -- an
      // EACCES appending a chunk, a full disk, a bug -- and reporting it as the
      // client's fault is both wrong and a disclosure: `err.message` on an fs
      // error carries the absolute path. Rethrowing lets withErrorHandler log it
      // and answer 500 without echoing the internals back over the wire.
      throw err;
    }
  };
}

/**
 * @param {{capturesDir: string, configDir: string,
 *          organizerAgent: {run: (prompt: string) => Promise<string>},
 *          onChange?: () => void,
 *          organizeLock?: object, transcribeLock?: object,
 *          transcribeNow?: (id: string) => Promise<object>}} deps
 */
export default function capturesRouter(deps) {
  const { capturesDir, configDir, organizerAgent, onChange, transcribeNow } = deps;
  if (!organizerAgent || typeof organizerAgent.run !== 'function') {
    // Required at CONSTRUCTION, not checked at call time. A router built without
    // one would serve every route and then fail the first time a user pressed
    // Organize -- which is a misconfiguration discovered by a person instead of
    // by the process that made it.
    throw new Error('capturesRouter requires an organizerAgent with a run(prompt) method');
  }
  const router = Router();

  /** Poke the `captures` stream topic. Absent in tests, which have no hub. */
  const changed = () => { if (onChange) onChange(); };

  /**
   * The organize lock, SHARED with the scheduler.
   *
   * Two concurrent passes over one capture each read the same
   * `organizedThroughMs`, ask the agent for the same span and append the same
   * block twice. The organizer tolerates that duplicate after a CRASH, because
   * the alternative there is a silent hole -- there is no reason to accept it
   * from a click that lands while the scheduled tick is on the same capture.
   *
   * INJECTED rather than owned, and that is the point: a lock each would leave
   * the route and the scheduled pass both correct about themselves and blind to
   * each other. A router built without one gets its own, so a test needs no
   * ceremony.
   */
  const organizeLock = deps.organizeLock || createCaptureLock();

  /**
   * SHARED WITH THE BACKGROUND TICK, and that is the whole point -- see
   * capture-lock.js. A lock each would leave the button and the tick correct
   * about themselves and blind to each other, and two passes planning from one
   * watermark append both sets of rows.
   */
  const transcribeLock = deps.transcribeLock || createCaptureLock();

  /**
   * Throw if either background pass currently holds this capture.
   *
   * For handlers that destroy or reset what an in-flight pass is about to write
   * back to. The code names WHICH pass, because the client's toast shows the
   * message and "try again shortly" is only actionable when it says what to
   * wait for.
   *
   * IT NARROWS THE WINDOW, IT DOES NOT CLOSE IT. A pass can still begin between
   * this check and the write that follows it. Closing it properly means doing
   * the destructive work INSIDE `lock.run`, which would make a Delete click hang
   * for the several minutes a transcription pass can hold a capture -- a worse
   * answer than a 409 the user can act on. The residual race is microseconds
   * wide against passes that run for minutes; the one this replaces was the
   * whole duration of the pass.
   */
  function requireNoPassInFlight(id) {
    if (transcribeLock.isBusy(id)) {
      throw new CaptureError(
        'this capture is being transcribed right now -- try again when the pass finishes',
        409, 'transcribe_running');
    }
    if (organizeLock.isBusy(id)) {
      throw new CaptureError(
        'this capture is being organized right now -- try again when the pass finishes',
        409, 'organize_running');
    }
  }

  /** Live capture settings. Read per request, never captured at build time. */
  const settings = () => readVoiceConfig(configDir).capture;

  /**
   * Wrap a handler that addresses one capture: 404 unless it exists, and the
   * record is handed to the handler so it cannot be read a second time.
   *
   * Every such handler needs this guard, so it is a wrapper rather than a
   * convention -- a route that forgets it would 500 on a bad id instead of 404.
   *
   * A handler still addresses the store by `req.params.id`, which readCapture
   * has just checked against CAPTURE_ID_RE. That is the value known to be safe
   * to join onto a path; `capture.id` is file CONTENT and has been checked by
   * nothing.
   */
  function withCapture(action, fn) {
    return withErrorHandler(action, (req, res) => {
      const capture = readCapture(capturesDir, req.params.id);
      if (!capture) {
        notFound(res, 'capture');
        return;
      }
      // RETURNED, not just called: withErrorHandler awaits what it is given, and
      // an async handler (organize) whose promise is dropped here would reject
      // outside the try -- an unhandled rejection instead of a 500, with the
      // response never sent.
      return fn(req, res, capture);
    });
  }

  // --- the device registry -------------------------------------------------
  // Declared BEFORE /:id so 'devices' is not parsed as a capture id.

  // Each device carries BOTH what it overrides and what it will actually record
  // with. The resolved block is what the recorder needs and what the settings
  // panel shows; the raw override is what tells the panel which values are this
  // device's own rather than inherited. Sending only one of the two would make
  // the client re-implement `resolveCaptureAudio`, and a second copy of that
  // rule is how a `false` starts being treated as an absence.
  //
  // The `wake` block rides along RAW, with no resolved twin, and deliberately:
  // its shared half arrives at the browser on the `voice` SSE topic and changes
  // live, so a value resolved here would be stale the moment the shared default
  // moved. `hooks/useWakeTuning.ts` is the ONE place that pair is resolved.
  router.get('/devices', withErrorHandler('list capture devices', (req, res) => {
    const shared = settings().audio;
    res.json(listDevices(configDir).map(device => ({
      ...device,
      audioResolved: resolveCaptureAudio(shared, device.audio),
    })));
  }));

  // The recorder's audio chain, the wake pair (bargeIn / quickRearm) and the
  // headset button (enabled / output; `headset: null` drops it) and the speech
  // switch (autoplay; `speech: null` drops it) FOR ONE DEVICE
  // -- see capture-store's updateDeviceSettings for why they are per device and
  // why they live on the registry rather than in the browser. The blocks are
  // independent; sending one leaves the others alone.
  router.patch('/devices/:deviceId/settings', withErrorHandler('update capture device settings',
    withRefusals((req, res) => {
      const device = updateDeviceSettings(configDir, req.params.deviceId, {
        audio: req.body?.audio,
        wake: req.body?.wake,
        headset: req.body?.headset,
        speech: req.body?.speech,
      });
      res.json({ ...device, audioResolved: resolveCaptureAudio(settings().audio, device.audio) });
    })));

  router.post('/devices', withErrorHandler('register capture device',
    withRefusals((req, res) => {
      res.json(registerDevice(configDir, { name: req.body?.name }));
    })));

  // Renaming keeps the id, so a month of recordings stays attached to the device
  // the user just relabelled.
  router.patch('/devices/:deviceId', withErrorHandler('rename capture device',
    withRefusals((req, res) => {
      res.json(renameDevice(configDir, req.params.deviceId, { name: req.body?.name }));
    })));

  // --- the digest ----------------------------------------------------------
  // Declared with the collection routes, before /:id, for the same reason
  // /devices is: a single-segment path must not be read as a capture id.

  /** What the scheduled digest pass writes. Nothing else may be read from here. */
  const DIGEST_FILE_RE = /^digest-[0-9]{4}-[0-9]{2}-[0-9]{2}\.md$/;
  const digestsDir = () => path.join(capturesDir, 'digests');

  router.get('/digests', withErrorHandler('list capture digests', (req, res) => {
    const dir = digestsDir();
    if (!fs.existsSync(dir)) { res.json([]); return; }
    const rows = fs.readdirSync(dir)
      .filter(name => DIGEST_FILE_RE.test(name))
      .map(name => ({ name, mtimeMs: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.name.localeCompare(a.name));
    res.json(rows);
  }));

  router.get('/digests/:name', withErrorHandler('read capture digest', (req, res) => {
    // Validated against the writer's own naming, not sanitized: there is exactly
    // one shape this directory holds, so anything else is not a digest and the
    // honest answer is that it does not exist.
    const name = req.params.name;
    if (!DIGEST_FILE_RE.test(name)) {
      notFound(res, 'digest');
      return;
    }
    // Joined only AFTER the name has been matched against the writer's naming:
    // the regex is what keeps a `..` out of this path.
    const file = path.join(digestsDir(), name);
    if (!fs.existsSync(file)) {
      notFound(res, 'digest');
      return;
    }
    res.json({ name, text: fs.readFileSync(file, 'utf8') });
  }));

  router.post('/digest', withErrorHandler('build capture digest', async (req, res) => {
    const fromMs = Number(req.body?.fromMs);
    const toMs = Number(req.body?.toMs);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
      res.status(400).json({ error: 'fromMs and toMs are required, with toMs after fromMs' });
      return;
    }
    // A digest is a READ of what the notes already say -- buildDigest never
    // organizes (letting it would make a button labelled "digest" spend agent
    // calls on every capture in the range and take minutes). A capture whose
    // notes lag is NAMED in the result instead, which is the honest version of
    // the same fact.
    res.json(await buildDigest(capturesDir, { agent: organizerAgent, fromMs, toMs }));
  }));

  // --- captures ------------------------------------------------------------

  // SUMMARY rows, not full records -- the same payload the `captures` stream
  // topic pushes, so a page can seed from one and keep updating from the other
  // without two shapes fighting over one cache key. The full record (with its
  // tracks and segments) is GET /:id.
  router.get('/', withErrorHandler('list captures', async (req, res) => {
    res.json(await summarizeCapturesAsync(capturesDir));
  }));

  router.post('/', withErrorHandler('create capture', withRefusals((req, res) => {
    const s = settings();
    const created = createCapture(capturesDir, {
      deviceId: req.body?.deviceId,
      deviceName: req.body?.deviceName,
      sources: req.body?.sources || s.sources,
      groupId: req.body?.groupId,
      engine: s.model,
      language: readVoiceConfig(configDir).language,
      maxLiveLanes: s.maxLiveLanes,
      diskCeilingBytes: s.diskCeilingGb * 1e9,
    });
    changed();
    console.log(`[captures] started ${created.id} on ${created.deviceName} ` +
      `(${created.sources}, ${created.tracks.length} lane(s), engine=${created.engine})`);
    res.status(201).json(created);
  })));

  router.get('/:id', withCapture('read capture', (req, res, capture) => {
    res.json(capture);
  }));

  router.post('/:id/stop', withCapture('stop capture',
    withRefusals((req, res, capture) => {
      // IDEMPOTENT on an ended capture: 200 with the record exactly as it is. A
      // stop deferred through an outage (offline spec D6) can land after the
      // window closed and the sweep ended the capture `interrupted`; rewriting
      // that to 'user' would erase the record that its audio has a hole in it.
      if (capture.status === 'ended') {
        res.json(capture);
        return;
      }
      // THE TRACKS FIRST. Stopping only the capture leaves every lane
      // `recording` with a null `endedAtMs` forever -- the liveness sweep cannot
      // tidy them up because it skips captures that are not live -- and three
      // things downstream then report something false: an ended capture measures
      // 0s long (its length comes from its tracks' `endedAtMs`), its last
      // segment is labelled "live", and it still counts a recording lane.
      // Observed on a real recording, 2026-07-30.
      //
      // Only live tracks (`recording` or `stalled`) are touched: a terminal
      // status is terminal, and rewriting an `interrupted` track to `stopped`
      // would erase the record that its audio has a hole in it. `updateTrack`
      // derives `endedAtMs` from the last chunk actually received, which is the
      // honest measure -- nothing beyond it exists on disk.
      for (const track of capture.tracks) {
        if (track.status !== 'recording' && track.status !== 'stalled') continue;
        updateTrack(capturesDir, req.params.id, track.trackId, { status: 'stopped' });
      }
      const stopped = updateCapture(capturesDir, req.params.id,
        { status: 'ended', endReason: 'user' });
      changed();
      const chunks = stopped.tracks.reduce(
        (n, t) => n + t.segments.reduce((m, seg) => m + Math.max(0, seg.lastSeq + 1), 0), 0);
      console.log(`[captures] stopped ${stopped.id} after ` +
        `${Math.round(((stopped.endedAtMs ?? 0) - stopped.startedAtMs) / 1000)}s ` +
        `-- ${stopped.tracks.length} track(s), ${chunks} chunk(s) received`);
      res.json(stopped);
    })));

  router.patch('/:id', withCapture('patch capture', withRefusals((req, res) => {
    const patch = {};
    for (const [key, value] of Object.entries(req.body || {})) {
      if (!PATCHABLE.has(key)) {
        res.status(400).json({ error: `${key} is not patchable` });
        return;
      }
      patch[key] = value;
    }
    const patched = updateCapture(capturesDir, req.params.id, patch);
    changed();
    res.json(patched);
  })));

  router.delete('/:id', withCapture('delete capture', withRefusals((req, res) => {
    // NOT while a pass holds this capture. Both passes hold it across minutes of
    // awaits and WRITE when they land: the transcriber's appendRows mkdirs and
    // appends transcript/<track>.jsonl, and the organizer appends notes.md, into
    // the directory this handler just removed -- resurrecting a ghost capture
    // with no capture.json, invisible to the page and to every sweep, holding
    // files forever. The shared locks already know a pass is in flight; refusing
    // is honest and the same click succeeds once the pass ends.
    requireNoPassInFlight(req.params.id);
    // withCapture has already validated the id against CAPTURE_ID_RE, so this
    // join cannot be steered outside capturesDir.
    fs.rmSync(path.join(capturesDir, req.params.id), { recursive: true, force: true });
    changed();
    res.json({ ok: true, id: req.params.id });
  })));

  // --- audio ---------------------------------------------------------------

  // A device that comes back after an interruption needs somewhere new to
  // write: track statuses are terminal on purpose, so resuming the old one would
  // hide the gap. Without this route, refusing its chunks (capture_not_live /
  // track_not_recording) would simply lose the rest of its recording.
  router.post('/:id/tracks', withCapture('add capture track', withRefusals((req, res) => {
    const withTrack = addTrack(capturesDir, req.params.id, { lane: req.body?.lane });
    changed();
    console.log(`[captures] ${req.params.id}: new ${req.body?.lane} track after an ` +
      `interruption (now ${withTrack.tracks.length} track(s))`);
    res.status(201).json(withTrack);
  })));

  // The device clock rides in two headers on EVERY roll; capture-store decides
  // whether it needs them (a stalled track, or `?late=1`) and refuses
  // `no_device_clock` when it does and they are bad. Parsed here as strict
  // digit strings: `Number('')` is 0 and `Number(' 1e3 ')` is 1000, and a trust
  // boundary should not depend on what JavaScript coerces.
  //
  // `?late=1` is the drain's roll: a phone that rolled a segment while offline
  // delivers everything after that boundary instead of abandoning it.
  router.post('/:id/tracks/:trackId/segments',
    withCapture('roll capture segment', withRefusals((req, res) => {
      const late = req.query.late === '1';
      const segId = rollSegment(capturesDir, req.params.id, req.params.trackId, {
        late,
        deviceClock: {
          sentAt: headerMs(req.get('X-Capture-Sent-At')),
          recordedAt: headerMs(req.get('X-Capture-Recorded-At')),
        },
      });
      if (late) {
        console.log(`[captures] late roll opened ${req.params.id}/${req.params.trackId}/${segId}`);
      }
      res.json({ segId });
    })));

  // Binary body: a MediaRecorder blob, not JSON. `raw` is scoped to this route
  // so it cannot swallow bodies meant for express.json elsewhere.
  router.put('/:id/tracks/:trackId/segments/:segId/chunks/:seq',
    raw({ type: '*/*', limit: MAX_CHUNK_BYTES }),
    withCapture('append capture chunk', withRefusals((req, res) => {
      const seq = Number(req.params.seq);
      if (!Number.isInteger(seq) || seq < 0) {
        res.status(400).json({ error: 'seq must be a non-negative integer' });
        return;
      }
      // ?late=1 is the DRAIN: a device delivering what it was holding when an
      // outage outlasted the offline window. THE SAME ROUTE on purpose -- one
      // seq contract, one place bytes reach a segment file. It cannot be abused
      // into anything the ordinary path could not do: it appends seq-contiguous
      // bytes to a segment the client already owns, touches no liveness field,
      // and capture-store refuses it on a closed segment, expired audio, a
      // segment with no anchor, or more than a day after the capture ended.
      const late = req.query.late === '1';
      /** Where the bytes were headed, for the two log lines below. */
      const where = `${req.params.id}/${req.params.trackId}/${req.params.segId}`;
      let ack;
      try {
        ack = appendChunk(capturesDir, req.params.id, req.params.trackId,
          req.params.segId, seq, Buffer.from(req.body || []), { late });
      } catch (err) {
        // A refused chunk is how a user silently loses audio -- a roll drops the
        // rejected chunk by design, and a dead track drops everything after it.
        // Rare by construction, so logging every one costs nothing and is the
        // only trace that the loss happened.
        if (err instanceof CaptureError) {
          console.warn(`[captures] ${late ? 'late ' : ''}chunk refused on ` +
            `${where} seq=${seq}: ${err.code}`);
        }
        throw err;
      }
      if (late && !ack.replayed) {
        // Rare and worth a line each time. A drain means a device held audio
        // through an outage long enough for the server to give up on its track,
        // and this is the only trace that the recording was completed rather
        // than truncated.
        console.log(`[captures] drained ${ack.bytes}B into ${where} seq=${seq}`);
      }
      // The chunk upload IS the liveness heartbeat, so poking here is what keeps
      // every other surface's elapsed time and transcription lag moving. The
      // topic debounces, so a burst of lanes costs one snapshot.
      changed();
      res.json(ack);
    })));

  // --- transcript ----------------------------------------------------------

  router.get('/:id/transcript', withCapture('read capture transcript', (req, res, capture) => {
    // `merged=1` is every lane interleaved, so it overrides a `track` filter.
    // The interleaving is COMPUTED, never stored: persisting it would rot the
    // moment a late transcription window lands.
    const merged = req.query.merged === '1';
    const trackId = merged ? undefined : req.query.track;
    // Only the MERGED view carries the Phoenix markers. A lane filter is asking
    // what THAT microphone heard, and the assistant's own turn is not something
    // a microphone heard -- it is an annotation from the live path.
    res.json(readTranscriptRows(capturesDir, capture, { trackId, includeEvents: merged }));
  }));

  // --- segment audio -------------------------------------------------------

  router.get('/:id/tracks/:trackId/segments/:segId/audio',
    withCapture('read capture segment audio', (req, res, capture) => {
      const track = (capture.tracks || []).find(t => t.trackId === req.params.trackId);
      const segment = track && (track.segments || []).find(s => s.segId === req.params.segId);
      if (!segment) {
        notFound(res, 'segment');
        return;
      }
      if (segment.audioDeletedAt) {
        // 410, not 404. The distinction is the whole point: the audio EXISTED
        // and its retention window ran out, which is what the page says instead
        // of offering a player that would fail to load.
        res.status(410).json({
          error: `audio expired ${segment.audioDeletedAt}`, code: 'audio_expired',
        });
        return;
      }

      // `track.trackId` and `segment.file` are file CONTENT and have been
      // checked by nothing. resolveSegmentPath re-validates both and answers
      // null when it cannot prove the result stays inside the capture -- the
      // same rule the deletion sweep applies, for the same reason.
      const file = resolveSegmentPath(capturesDir, req.params.id, track.trackId, segment.file);
      if (!file || !fs.existsSync(file)) {
        notFound(res, 'segment audio');
        return;
      }

      // sendFile, not a manual stream: it already answers Range requests with a
      // 206 and sets Accept-Ranges, which is what makes a closed segment
      // seekable in an <audio> element. The explicit type overrides the one
      // express infers from `.webm` (video/webm) -- these files carry opus and
      // no video track.
      res.sendFile(file, { headers: { 'Content-Type': 'audio/webm' } });
    }));

  /**
   * Transcribe THIS capture now, rather than waiting out the tick.
   *
   * The background period is five minutes by default, so a recording stopped a
   * minute ago reads "nothing transcribed yet" for up to five more with no way
   * to ask. Design section 5 already ranks an explicitly requested window above
   * the round-robin; this is that control.
   *
   * It runs the pass INLINE and answers with what it did, so the button reports
   * a result rather than a hope. `transcribeNow` is injected because the worker
   * pool and the ffmpeg seams live in index.js, and a router that owned them
   * could not be tested without a model.
   */
  router.post('/:id/transcribe', withCapture('transcribe capture', async (req, res) => {
    if (!transcribeNow) {
      throw new Error('capturesRouter was built without a transcribeNow function');
    }
    const result = await transcribeLock.run(req.params.id, () => transcribeNow(req.params.id));
    if (result === null) {
      res.status(409).json({
        error: 'this capture is already being transcribed', code: 'transcribe_running',
      });
      return;
    }
    changed();
    res.json(result);
  }));

  router.post('/:id/retranscribe', withCapture('re-transcribe capture',
    withRefusals((req, res, capture) => {
      // NOT while a transcription pass holds this capture. A pass holds it
      // across minutes of ffmpeg/model awaits; a reset landing inside that
      // window deletes the transcript and zeroes the watermarks, and the pass
      // then finishes its windows, appends their rows to the recreated file and
      // RE-ADVANCES the watermark past spans whose rows were just deleted.
      // Those spans read as covered and are never redone -- and at day 7,
      // retention deletes the audio that could have refilled them, making the
      // hole permanent. The shared lock already knows a pass is in flight.
      if (transcribeLock.isBusy(req.params.id)) {
        throw new CaptureError(
          'this capture is being transcribed right now -- try again when the pass finishes',
          409, 'transcribe_running');
      }
      // Refused rather than quietly useless: with the audio gone there is
      // nothing to read again, and resetting the watermark would ALSO tell
      // retention this capture's audio is un-transcribed and must be kept --
      // for bytes that no longer exist.
      const gone = (capture.tracks || []).some(t => (t.segments || []).some(
        seg => seg.lastSeq >= 0 && seg.audioDeletedAt));
      if (gone) {
        throw new CaptureError(
          'this capture\'s audio has expired, so it cannot be transcribed again',
          409, 'audio_expired');
      }
      const reset = resetTranscription(capturesDir, req.params.id);
      changed();
      console.log(`[captures] re-transcribing ${req.params.id}: watermark reset, ` +
        'transcript cleared; the next tick will redo it');
      res.json(reset);
    })));

  // --- notes and organizing ------------------------------------------------

  router.get('/:id/notes', withCapture('read capture notes', (req, res, capture) => {
    const { text, archives } = readNotes(capturesDir, req.params.id);
    res.json({
      text,
      archives,
      organizedThroughMs: capture.organizedThroughMs ?? 0,
      organizedAt: capture.organizedAt ?? null,
    });
  }));

  router.post('/:id/organize', withCapture('organize capture', async (req, res) => {
    const id = req.params.id;
    const result = await organizeLock.run(id, () => organizeCapture(capturesDir, id, {
      agent: organizerAgent,
      // `fromScratch` ARCHIVES notes.md before resetting the watermark, so the
      // default button can never destroy notes the user has already read.
      fromScratch: req.body?.fromScratch === true,
    }));
    if (result === null) {
      res.status(409).json({
        error: 'this capture is already being organized', code: 'organize_running',
      });
      return;
    }
    res.json(result);
    changed();
  }));

  return router;
}
