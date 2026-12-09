/**
 * Shared realtime audio/video (voice) wiring for a single WebSocket connection.
 *
 * Factors the per-connection STT streaming lifecycle and TTS message glue out of
 * the chat socket so any other WebSocket (e.g. the workspace agent socket) can get
 * full voice parity without duplicating this fragile code. The TTS handling is not
 * reimplemented here -- it is delegated to the existing chat-tts-handlers.js module
 * (createTtsState / handleTtsMessage).
 *
 * Behavior mirrors scripts/dashboard/server/routes/realtime/chat.js (binary frame
 * feed, stt_start / stt_stop control, tts_* dispatch, and disconnect cleanup).
 */
import { safeSend } from './ws-helpers.js';
import { DEFAULT_STT_MODEL } from './stt-service.js';
import { traceVoice } from './voice-trace.js';
import { createReplySpeaker } from './reply-speaker.js';

import {
  createTtsState,
  handleTtsMessage,
} from '../routes/realtime/chat-tts-handlers.js';

/**
 * P(turn complete) at or above which the utterance is judged finished. The
 * CLIENT still owns the surrounding policy -- when to ask, how often to re-ask,
 * and the max-wait cap that guarantees a turn always ends even if every check
 * fails. This is only the verdict threshold.
 */
export const DEFAULT_TURN_THRESHOLD = 0.6;

/** ~9 s of PCM16 @ 16 kHz. The model reads the last 8 s; the rest is slack. */
const UTTERANCE_MAX_BYTES = 16000 * 9 * 2;

/**
 * Attach realtime AV (STT + TTS) handling to a WebSocket connection.
 *
 * @param {import('ws').WebSocket} ws - The connection's socket.
 * @param {object} deps
 * @param {any} deps.sttService - Shared STT service (or null/undefined when unavailable).
 * @param {any} deps.ttsService - Shared TTS service (or null/undefined when unavailable).
 * @param {any} [deps.turnService] - Shared Smart Turn service (optional; without it,
 *   check_turn always answers "not complete" and the client's fixed-silence cap applies).
 * @param {number} [deps.turnThreshold] - P(turn complete) at/above which a turn is finished.
 *   Static fallback used only when `getTurnThreshold` is absent.
 * @param {() => number} [deps.getTurnThreshold] - Reads the LIVE threshold, called once per
 *   check rather than captured at attach time, so a settings change applies at the next
 *   pause instead of needing a reconnect. Called inside the check's try/catch, because the
 *   invariant that EVERY check replies outranks surfacing a config read failure here.
 * @param {(result: any) => void} [deps.onSttResult] - Called for every STT result AFTER it is
 *   sent to the client. This is how a surface reacts to a transcript -- live-assist feeds
 *   finals into its agent queue. A throwing hook is logged, never allowed to break delivery.
 * @param {string} deps.sttConnectionId - Stable per-connection id for STT/TTS sessions.
 * @param {object} [deps.ttsDeps] - Extra deps merged into the handleTtsMessage deps
 *   bundle (e.g. { profile }). ttsService and sttConnectionId are always provided.
 * @param {(msg: any) => void} [deps.onTtsMessage] - Sees every tts_* message this
 *   connection is about to act on, the client's AND the reply speaker's, at the
 *   moment it arrives (before it is queued). The chat socket's Phoenix marker tap.
 * @returns {{
 *   handleBinary: (raw: Buffer | ArrayBuffer | Uint8Array) => void,
 *   handleMessage: (msg: any) => Promise<boolean>,
 *   observeReply: (event: any) => void,
 *   joinReply: (streamText: string) => void,
 *   flush: () => Promise<void>,
 *   cleanup: () => Promise<void>,
 * }}
 *   observeReply: call with EVERY reply event (text_delta, turn_end, agent_end,
 *   error) sent to this socket, after sending it -- the reply speaker reads the
 *   reply aloud from them once the client opts in with tts_auto { live: true }.
 *   joinReply: call when the socket starts showing a chat, with the text that
 *   chat's run has streamed so far ('' when idle) -- see reply-speaker.js#join.
 */
export function attachRealtimeAV(ws, {
  sttService, ttsService, turnService, sttConnectionId, ttsDeps = {},
  turnThreshold = DEFAULT_TURN_THRESHOLD, getTurnThreshold, onSttResult, onTtsMessage,
} = {}) {
  // Server-side STT streaming session for this connection.
  let sttStream = null;

  // Raw PCM16 of the CURRENT utterance, kept for end-of-turn scoring. The
  // client only streams audio while capturing, so this IS the utterance; it is
  // cleared whenever a turn starts or ends. Capped at UTTERANCE_MAX_BYTES so a
  // long session cannot grow it without bound (the model reads the last 8 s).
  let utterance = Buffer.alloc(0);

  /** Config the live stream was opened with, so a repeat stt_start is a no-op. */
  let sttStreamKey = null;

  /**
   * Which CLIENT session owns the live turn, echoed back on every result.
   *
   * One connection now carries more than one client voice session -- the chat
   * composer's microphone and the hands-free agent both ride the visible chat
   * socket. Results are broadcast on the connection, so without this the wrong
   * session can consume a transcript, and one of those sessions SENDS what it
   * receives. The server is the only party that can attribute a result, because
   * it is what owns the single streaming session.
   *
   * null for a client that opens turns without an id (Live Assist, whose
   * transcripts are consumed server-side).
   */
  let sttTurnId = null;

  // Per-turn audio counters for the voice trace. Reported at the turn's END, so
  // the trace can answer the question a single side cannot: the client says it
  // sent audio, the worker says it heard nothing -- who is right?
  let framesThisTurn = 0;
  let bytesThisTurn = 0;
  let framesDroppedThisTurn = 0;
  let partialsThisTurn = 0;
  /** Disambiguates the chunkId of no_stream finals sent in the same millisecond. */
  let noStreamFinals = 0;

  function resetUtterance() {
    utterance = Buffer.alloc(0);
    framesThisTurn = 0;
    bytesThisTurn = 0;
    framesDroppedThisTurn = 0;
    // partialsThisTurn is NOT reset here. resetUtterance() also runs on stt_stop,
    // and the final is emitted AFTER that -- from the flush below it -- so
    // clearing it here made final_emitted report "partials: 0" on a turn that had
    // produced eighteen. Caught by running the instrument before trusting it; it
    // is reset where a turn actually BEGINS instead.
  }

  // TTS state for this connection. All mutable TTS fields live in this bundle,
  // mutated in place by the handlers in chat-tts-handlers.js.
  const ttsState = createTtsState();

  // Live speech (tts_auto): the server cuts the reply into sentences and drives
  // this connection's tts_stream through the SAME entry a client message takes.
  // handleMessage never rejects, so a dispatch cannot become an unhandled rejection.
  const speaker = createReplySpeaker({
    dispatch: (m) => { handleMessage(m); },
    send: (m) => safeSend(ws, m),
  });

  /**
   * Feed a binary audio frame into the active STT stream, if any.
   * @param {Buffer | ArrayBuffer | Uint8Array} raw
   */
  function handleBinary(raw) {
    const buf = Buffer.from(/** @type {any} */ (raw));
    // COUNTED, NOT LOGGED. Frames arrive ~6.7x/second per connection; a line each
    // would bury the turn boundaries that actually answer "which side dropped it".
    // The counters are reported at stt_stop instead. `audioDropped` is the one
    // that matters most: it is audio the client sent that reached NO stream, which
    // is invisible from either end on its own.
    framesThisTurn++;
    bytesThisTurn += buf.length;
    if (sttStream) {
      sttStream.feedAudio(buf);
    } else {
      framesDroppedThisTurn++;
      if (framesDroppedThisTurn === 1) {
        traceVoice('audio_dropped_no_stream', { connId: sttConnectionId, turnId: sttTurnId, bytes: buf.length });
      }
    }
    // Keep the same audio for end-of-turn scoring, trimmed to the tail.
    utterance = utterance.length ? Buffer.concat([utterance, buf]) : buf;
    if (utterance.length > UTTERANCE_MAX_BYTES) {
      utterance = utterance.subarray(utterance.length - UTTERANCE_MAX_BYTES);
    }
  }

  /**
   * Serialize AV work. ws.on('message') does NOT await its handler, so two
   * messages that arrive back to back run CONCURRENTLY. The client's continuous
   * dictation sends stt_stop immediately followed by stt_start; without this
   * queue, stt_stop's await on the finalize yielded, stt_start replaced the live
   * session, and the finalize carrying that turn's transcript was dropped.
   */
  let avChain = Promise.resolve();

  /**
   * Handle a parsed JSON message. Returns true if this helper consumed it.
   * Work is queued so AV messages are applied strictly in arrival order.
   * @param {any} msg
   * @returns {Promise<boolean>}
   */
  async function handleMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return false;
    const t = msg.type;
    if (t !== 'stt_start' && t !== 'stt_stop' && t !== 'check_turn' && !t.startsWith('tts_')) {
      return false;
    }
    // Speaker state changes apply NOW, not when the queue reaches them: a piece
    // observed after the owner pressed stop must already find the run silenced.
    if (t === 'tts_auto') {
      speaker.configure({ live: msg.live === true, backend: msg.backend });
      return true;
    }
    if (t === 'tts_stop') speaker.silence();
    if (t.startsWith('tts_') && onTtsMessage) onTtsMessage(msg);
    try {
      await enqueue(() => handleAvMessage(msg));
    } catch (err) {
      // NEVER let a voice message escape to the socket handler. The three call
      // sites do `await av.handleMessage(msg)` without a try/catch, so anything
      // that gets out becomes a process-level unhandledRejection -- which this
      // server treats as fatal. A failed voice message must cost that message,
      // not the dashboard.
      console.error(`[Realtime AV] ${msg.type} failed for ${sttConnectionId}:`, err.message);
    }
    return true;
  }

  /**
   * Run `work` after everything already queued. ALL entry points that touch
   * sttStream go through here -- messages, flush and cleanup -- so none of them
   * can observe a half-applied state.
   */
  function enqueue(work) {
    const run = avChain.then(work);
    // One failing item must not poison the queue for the next.
    avChain = run.catch(() => {});
    return run;
  }

  /**
   * Fire-and-forget TTS pre-warm at the start of a voice turn, so the first
   * reply after a quiet spell does not pay the kokoro cold start. Never awaited
   * and never allowed to throw into the STT path. start() coalesces on its
   * in-flight promise, so repeated turns do not stack starts. Skipped when TTS
   * is disabled in Voice settings (start() would only reject).
   */
  let ttsPrewarmFailureLogged = false;
  function prewarmTts() {
    if (!ttsService || typeof ttsService.start !== 'function' || ttsService.isReady) return;
    if (ttsService.isAllowed === false) return;
    try {
      Promise.resolve(ttsService.start()).catch((err) => {
        if (ttsPrewarmFailureLogged) return;
        ttsPrewarmFailureLogged = true;
        console.error('[Realtime AV] TTS pre-warm failed:', err && err.message);
      });
    } catch (err) {
      console.error('[Realtime AV] TTS pre-warm failed:', err && err.message);
    }
  }

  async function handleAvMessage(msg) {
    // --- Server-side STT control messages ---

    if (msg.type === 'stt_start') {
      if (!sttService) {
        safeSend(ws, { type: 'stt_error', message: 'STT service not configured' });
        return;
      }
      const sttConfig = msg.config || {};
      const model = sttConfig.model || DEFAULT_STT_MODEL;
      const sttVadMode = sttConfig.vadMode || 'auto';
      const sttInitialBufferMs = typeof sttConfig.initialBufferMs === 'number' ? sttConfig.initialBufferMs : 1000;
      const sttLanguage = sttConfig.language;
      const requestedTurnId = typeof sttConfig.turnId === 'number' ? sttConfig.turnId : null;

      // IDEMPOTENT: clients do send stt_start twice (observed in production).
      // Tearing the live stream down and rebuilding it kills any finalize in
      // flight -- the transcript is lost and the surface goes quiet. Re-asking
      // for the SAME configuration is a no-op that just re-acknowledges.
      const requestedKey = JSON.stringify([model, sttVadMode, sttInitialBufferMs, sttLanguage || null]);
      traceVoice('stt_start', {
        connId: sttConnectionId, turnId: requestedTurnId, model, vadMode: sttVadMode,
        language: sttLanguage || null, hadStream: !!sttStream,
        // A REPEAT does not move ownership: the late requester gets no transcript
        // and times out, silently but safely (see the branch below). If a lost
        // turn ever shows `repeat: true`, that is the cause, and it is otherwise
        // completely invisible from either end.
        repeat: !!(sttStream && sttStreamKey === requestedKey),
      });
      // ACKNOWLEDGE FIRST, before anything slow. The client withholds audio and
      // runs a short timer until it sees this, so it can tell "server heard
      // stt_start" from a half-open socket. It must precede the model load below
      // (seconds on a cold worker) and ride the idempotent repeat too.
      safeSend(ws, { type: 'stt_accepted', turnId: requestedTurnId });
      prewarmTts();

      if (sttStream && sttStreamKey === requestedKey) {
        // A repeat is a no-op -- rebuilding would kill a finalize in flight -- and
        // ownership does NOT move with it. The audio in this stream was sent by
        // whoever opened it, so its transcript is theirs. Handing it to a later
        // requester would deliver one session's speech to another, and one of
        // those sinks SENDS what it receives. The late requester simply gets no
        // transcript and times out: silent, but safe.
        safeSend(ws, { type: 'stt_ready', turnId: requestedTurnId });
        return;
      }

      resetUtterance();   // a new turn must not inherit the previous utterance
      partialsThisTurn = 0;   // a turn BEGINS here; see resetUtterance for why not there
      sttTurnId = requestedTurnId;

      try {
        // Always ensure the requested model, even if the service is already
        // ready -- start() self-noops when the model is unchanged, but if a
        // different model was already running, a bare isReady check would
        // silently skip the restart and keep serving the old model.
        await sttService.start(model);

        sttStream = sttService.createStreamingSession(sttConnectionId, {
          vadMode: sttVadMode,
          initialBufferMs: sttInitialBufferMs,
          language: sttLanguage,
          onResult: (result) => {
            // Partials are counted, not traced one by one; a final ALWAYS is.
            // "Correct partials then an empty final" is the exact signature this
            // trace has to be able to show, so the final carries its length, its
            // reason, and the turn it claims -- an attribution mismatch here is
            // one of the few remaining ways a turn can be lost in silence.
            if (result.type === 'stt_final') {
              traceVoice('final_emitted', {
                connId: sttConnectionId,
                turnId: sttTurnId,
                chars: (result.text || '').length,
                reason: result.reason ?? null,
                partials: partialsThisTurn,
              });
            } else if (result.type === 'stt_partial') {
              partialsThisTurn++;
            } else if (result.type === 'stt_error') {
              traceVoice('stt_error', { connId: sttConnectionId, turnId: sttTurnId, message: result.message });
            }
            // turnId travels with EVERY result -- partials included, or live
            // captions from one session appear under another's microphone.
            safeSend(ws, { ...result, turnId: sttTurnId });
            // Surface hook LAST and guarded: the client's transcript must never
            // depend on what a surface does with it.
            if (onSttResult) {
              try {
                onSttResult(result);
              } catch (err) {
                console.error('[Realtime AV] onSttResult hook failed:', err.message);
              }
            }
          },
        });

        sttStreamKey = requestedKey;

        // BACKFILL WHAT WAS SAID WHILE WE WERE LOADING.
        //
        // The client starts streaming the moment the turn opens -- it gates on
        // its own state, never on `stt_ready` -- but `handleBinary` can only
        // feed a session that exists, and the await above is the Python spawn
        // plus a GGUF load on a cold worker. Every frame in that window used to
        // be DISCARDED (not queued: handleBinary deliberately bypasses avChain
        // so live audio is never delayed), so the first hands-free turn after a
        // restart returned nothing at all and the user saw only "it takes a few
        // seconds to load".
        //
        // The audio is already here: `utterance` has been accumulating for
        // end-of-turn scoring since `resetUtterance()` ran just before the
        // await, so it holds exactly this turn's speech and nothing earlier.
        // Boot pre-warming removes the cold load from the turn path; this is
        // what keeps the WORDS when a load happens anyway -- a mid-session
        // worker respawn, or a model the user just changed.
        if (utterance.length) sttStream.feedAudio(utterance);

        safeSend(ws, { type: 'stt_ready', turnId: requestedTurnId });
        console.log(`[Realtime AV] STT streaming started for ${sttConnectionId}` +
          (utterance.length ? ` (backfilled ${utterance.length} bytes said while loading)` : ''));
      } catch (err) {
        console.error('[Realtime AV] STT start error:', err.message);
        safeSend(ws, { type: 'stt_error', message: err.message });
      }
      return;
    }

    // --- End-of-turn (Smart Turn) ---
    // The client asks at a pause; the server answers from the audio it already
    // has. EVERY path replies, including failures: a missing verdict would
    // leave the client waiting on its cap, which is worse than a "keep going".
    if (msg.type === 'check_turn') {
      const id = msg.id;
      // One reply for all three paths, so `turnId` cannot be forgotten on any of
      // them: an unattributed verdict can end another session's turn.
      const reply = (verdict) => {
        // The endpoint decision decides WHEN the turn closes, so a turn that ends
        // too early (truncating the user) or never (hanging) is diagnosed here or
        // nowhere. `utteranceBytes` is included because a verdict computed from an
        // empty buffer is the degenerate case that always answers "keep going".
        traceVoice('turn_verdict', {
          connId: sttConnectionId, turnId: sttTurnId, id,
          complete: verdict.complete ?? null, p: verdict.p ?? null,
          utteranceBytes: utterance.length,
        });
        safeSend(ws, { type: 'turn', id, turnId: sttTurnId, ...verdict });
      };
      if (!turnService || !turnService.isReady || utterance.length === 0) {
        reply({ complete: false, p: 0 });
        return;
      }
      const startedAt = Date.now();
      try {
        // Live threshold, read per check: the user can move it while a session is
        // open and the next pause must honour it.
        const threshold = getTurnThreshold ? getTurnThreshold() : turnThreshold;
        const { p, featMs, inferMs } = await turnService.score(utterance);
        reply({ complete: p >= threshold, p, ms: Date.now() - startedAt, featMs, inferMs });
      } catch (err) {
        console.error('[Realtime AV] Smart Turn failed:', err.message);
        reply({ complete: false, p: 0, error: err.message });
      }
      return;
    }

    if (msg.type === 'stt_stop') {
      // A live stream's results belong to the turn that OPENED it, whatever id
      // a stop carries. Only a stop with no stream to finalize takes the turn id
      // from the message: that is a client re-sending the stop for a turn it
      // still owns after a reconnect, on a connection that never saw its start.
      const stopTurnId = !sttStream && typeof msg.turnId === 'number' ? msg.turnId : sttTurnId;
      // SNAPSHOT FIRST: resetUtterance() zeroes these, and they are the whole
      // point of the trace -- how much audio this turn actually delivered, and
      // how much of it reached no stream at all.
      const audio = {
        connId: sttConnectionId,
        turnId: stopTurnId,
        frames: framesThisTurn,
        bytes: bytesThisTurn,
        framesDropped: framesDroppedThisTurn,
        approxSec: +(bytesThisTurn / 2 / 16000).toFixed(2),
        hadStream: !!sttStream,
      };
      traceVoice('stt_stop', audio);
      resetUtterance();
      if (sttStream) {
        const s = sttStream;
        sttStream = null;
        sttStreamKey = null;
        // A finalize in flight can reject ("STT stream closed") when the shared
        // worker's single stream was taken over by a newer session. That is a
        // lost transcript, not a protocol failure: log it and still clean up,
        // rather than letting it escape the message handler as an error.
        try {
          await s.flush();
        } catch (err) {
          traceVoice('flush_failed', { connId: sttConnectionId, turnId: audio.turnId, message: err.message });
          console.warn(`[Realtime AV] flush on stt_stop failed for ${sttConnectionId}: ${err.message}`);
        }
        if (sttService) sttService.removeStreamingSession(sttConnectionId, s);
        console.log(`[Realtime AV] STT streaming stopped for ${sttConnectionId}`);
        return;
      }
      // NO STREAM, STILL A TURN END. The old stream died with its socket (its
      // final was flushed into the closed one), or a second stop arrived after
      // the first finished. Answering nothing left the client waiting out a
      // fixed timer and settling the turn silently; one empty final marked
      // 'no_stream' -- the worker's own word for this case -- ends the wait with
      // a classified loss. Same shape as StreamingSession#_emitFinal.
      noStreamFinals++;
      traceVoice('final_emitted', {
        connId: sttConnectionId, turnId: stopTurnId, chars: 0, reason: 'no_stream', partials: 0,
      });
      safeSend(ws, {
        type: 'stt_final', text: '', reason: 'no_stream',
        chunkId: `stt-${Date.now()}-nostream-${noStreamFinals}`,
        timestamp: new Date().toISOString(), turnId: stopTurnId,
      });
      return;
    }

    // --- TTS control messages ---

    if (msg.type.startsWith('tts_')) {
      await handleTtsMessage(msg, ws, ttsState, {
        ...ttsDeps,
        ttsService,
        sttConnectionId,
      });
      return;
    }

  }

  /**
   * Drain in-flight audio while KEEPING the stream usable. Use this when a turn
   * or session ends but the connection lives on; cleanup() is for disconnect.
   */
  async function flush() {
    // QUEUED, like every message. Called directly by a socket handler, so
    // without this it could observe sttStream === null while an stt_start is
    // still awaiting sttService.start() -- and silently drop the tail audio it
    // exists to finalize.
    return enqueue(async () => {
      if (sttStream) {
        try {
          await sttStream.flush();
        } catch (err) {
          // Same failure mode as stt_stop: a lost tail, not a protocol error.
          // Logged rather than swallowed -- this path ends a live-assist
          // session, where a dropped transcript looks like the agent ignoring you.
          console.warn(`[Realtime AV] flush failed for ${sttConnectionId}: ${err.message}`);
        }
      }
      resetUtterance();
    });
  }

  /**
   * Tear down the STT stream for this connection. Safe to call with no active
   * stream. Mirrors the chat.js disconnect cleanup.
   * @returns {Promise<void>}
   */
  async function cleanup() {
    // Speech stops FIRST and UNQUEUED: the socket is gone, so nothing it asked
    // for may keep the one kokoro worker busy. awaitWsDrain returns on a closed
    // socket, so before this every queued segment of a closed socket's reply was
    // still synthesized into nothing (2026-10-08). tts_stop is the ordinary stop
    // path: it aborts a tts_speak or stream and silences the reply speaker.
    speaker.silence();
    await handleTtsMessage({ type: 'tts_stop' }, ws, ttsState, {
      ...ttsDeps,
      ttsService,
      sttConnectionId,
    });
    // QUEUED for the same reason, and it matters more here: if the socket closes
    // while an stt_start is in flight, an unqueued cleanup sees no stream, does
    // nothing, and the stt_start then registers a session AFTER the connection
    // is gone -- orphaned in STTService for the life of the process, silently,
    // because safeSend no-ops on a closed socket.
    return enqueue(async () => {
      if (sttStream) {
        const s = sttStream;
        sttStream = null;
        sttStreamKey = null;
        try { await s.flush(); } catch { /* ignore on disconnect */ }
        if (sttService) sttService.removeStreamingSession(sttConnectionId, s);
      }
    });
  }

  return {
    handleBinary, handleMessage, flush, cleanup,
    observeReply: (event) => speaker.observe(event),
    joinReply: (streamText) => speaker.join(streamText),
  };
}
