/**
 * TTS websocket message handlers for the chat socket, extracted from chat.js.
 * All mutable TTS state lives in the ttsState object owned by the connection
 * handler in chat.js -- these functions mutate it in place.
 *
 * Option B (2026-07-23 rebuild): the client plays audio through a single
 * AudioWorklet queue that self-heals on underrun, so the SERVER no longer runs
 * any app-level backpressure -- there is no `tts_buffer_status`, no flow-state
 * map, and no high-water condvar. It just streams the whole answer as fast as
 * synthesis produces it (bounded only by `awaitWsDrain`, a stateless transport
 * safety that caps un-drained Node send-buffer bytes). A segment that fails is
 * retried ONCE on a fresh worker; deterministic re-synthesis means the retry
 * yields the same chunk sequence, so we skip the chunks already sent (dedup by
 * sent-count) and emit only the new ones. A segment that fails twice emits
 * tts_error and STOPS -- a dropped section is never silent.
 *
 * Two ways in, one synthesis loop (`synthesizeSegment`):
 *   tts_speak   -- a WHOLE text: a manual replay, or auto-play in 'final' mode.
 *   tts_stream  -- a reply spoken WHILE IT IS WRITTEN (2026-10-07, ported from
 *                  Butler). `open` announces one session, each `push` appends a
 *                  complete sentence, `end` closes it. Since 2026-10-08 the
 *                  server's reply speaker (lib/reply-speaker.js) sends these on a
 *                  socket that opted in with tts_auto; a client may still send
 *                  them itself (an old cached bundle). Pieces
 *                  queue onto the ONE session in order -- a second tts_speak
 *                  would preempt the first and clear the client's playback
 *                  queue -- and a drained queue reports `tts_idle`, so the
 *                  client stops counting itself as talking through a long tool
 *                  call instead of holding the wake gate and tripping its
 *                  speech watchdog. Only AFTER the first push: an idle for a
 *                  stream nothing was pushed to yet made the client call the
 *                  reply over before any audio existed (see runStream).
 * Both cut text with `segmentForSpeech`, with the speaking engine's `pieces`
 * (core/tts-engines.js): kokoro's FIRST piece is at most 8 words, because it
 * cannot play a piece until it has generated all of it; pocket gets whole
 * sentences.
 */
import { safeSend, awaitWsDrain, WS_BUFFER_LIMIT_BYTES } from '../../lib/ws-helpers.js';
import { normalizeTextForTts, MAX_TTS_INPUT_CHARS } from '../../lib/tts-text-normalizer.js';
import { segmentForSpeech } from '../../lib/tts-segmentation.js';
import { TTSCache, getSharedTTSCache } from '../../lib/tts-cache.js';
import { snapshotProcessMetrics } from '../../../../core/profiling.js';
import { SERVER_TTS_ENGINES } from '../../../../core/tts-engines.js';

/** Attempts per segment: one try + one retry on a fresh worker. */
const SEGMENT_ATTEMPTS = 2;

/**
 * Returns the initial TTS state bundle for a connection. Mutated in place by the
 * handlers in this module.
 */
export function createTtsState() {
  return {
    active: false,
    // A client may name a voice or speed (tts_start config); left undefined, the
    // speech service takes the selected engine's own from voice.json, the one
    // source -- a client value is a second copy of that setting.
    voice: undefined,
    speed: undefined,
    abortController: null,
    /** The open tts_stream, or null. See handleStreamMessage. */
    stream: null,
  };
}

/**
 * Push one PCM chunk over the wire: a JSON header frame immediately followed by
 * the raw PCM16 LE binary frame (paired in order by the client).
 * `totalSegments` is null on a stream, whose length is not known up front.
 */
function sendChunkToClient(ws, { ttsSessionId, messageId, totalSegments }, chunk, segmentIndex, sequence) {
  if (ws.readyState !== ws.OPEN) return;
  const durationMs = Math.round(((chunk.audio.length / 2) / chunk.sampleRate) * 1000);
  safeSend(ws, {
    type: 'tts_audio_header',
    ttsSessionId,
    messageId,
    chunkId: `${ttsSessionId}:${segmentIndex + 1}:${sequence}`,
    sequence,
    segmentIndex: segmentIndex + 1,
    totalSegments,
    sampleRate: chunk.sampleRate,
    byteLength: chunk.audio.length,
    durationMs,
    text: chunk.text,
    isFinal: false,
  });
  try {
    ws.send(chunk.audio, { binary: true });
  } catch { /* socket dropped mid-send */ }
}

/**
 * Synthesize ONE segment onto the socket, retrying once on a fresh worker.
 * Deterministic re-synthesis means a retry yields the same chunk sequence, so
 * the chunks already sent are skipped. On the second failure it sends tts_error
 * and returns 'fatal' -- never a silent skip.
 *
 * `seq` ({ n }) is the session's running chunk sequence, advanced in place;
 * `onChunk` sees every chunk sent (tts_speak's cache capture).
 *
 * @param {any} a
 * @returns {Promise<'done' | 'aborted' | 'fatal'>}
 */
async function synthesizeSegment({ ws, ttsService, ttsState, meta, text, segmentIndex, label, seq, signal, onChunk }) {
  // Audio bytes of this segment already on the wire. A retry skips exactly that
  // much, by BYTES not chunks: kokoro re-cuts a retry identically, but pocket's
  // chunks follow network reads, so a chunk count would replay or drop audio.
  let sentBytes = 0;
  for (let attempt = 0; attempt < SEGMENT_ATTEMPTS; attempt++) {
    if (signal.aborted) return 'aborted';
    let passed = 0; // bytes of THIS attempt seen so far
    try {
      for await (const chunk of ttsService.synthesizeStream(text, { voice: ttsState.voice, speed: ttsState.speed })) {
        if (signal.aborted) return 'aborted';
        const len = chunk.audio.length;
        // Skip what a prior attempt already sent (dedup); split a chunk that straddles it.
        if (passed + len <= sentBytes) { passed += len; continue; }
        const out = passed < sentBytes ? { ...chunk, audio: chunk.audio.subarray(sentBytes - passed) } : chunk;
        passed += len;
        await awaitWsDrain(ws, { threshold: WS_BUFFER_LIMIT_BYTES, signal });
        if (signal.aborted) return 'aborted';
        onChunk?.(out);
        seq.n += 1;
        sentBytes = passed;
        sendChunkToClient(ws, meta, out, segmentIndex, seq.n);
      }
      return signal.aborted ? 'aborted' : 'done';
    } catch (segErr) {
      if (attempt < SEGMENT_ATTEMPTS - 1) {
        console.warn(`[Chat WS] TTS segment ${label} attempt ${attempt + 1} failed, retrying:`, segErr.message);
        continue;
      }
      // Fail LOUD: never a silent skip, never a tts_done that pretends the
      // answer was fully read. The failed worker was SIGKILLed by the pool
      // watchdog; the retry (fresh/other worker) also failed, so the runtime is
      // genuinely broken for this segment.
      console.error(`[Chat WS] TTS segment ${label} failed after ${SEGMENT_ATTEMPTS} attempts:`, segErr.message);
      safeSend(ws, {
        type: 'tts_error',
        ttsSessionId: meta.ttsSessionId,
        messageId: meta.messageId,
        message: `TTS failed on segment ${label} after ${SEGMENT_ATTEMPTS} attempts: ${segErr.message}`,
      });
      return 'fatal';
    }
  }
  return 'aborted';
}

/** Minimum gap between two warm-up syntheses on one service. */
const WARM_INTERVAL_MS = 60_000;
/** When each service last ran a warm-up. Keyed by service so tests stay apart. */
const lastWarmAt = new WeakMap();

/**
 * `tts_start { warm: true }`, sent as a reply is requested: page a LOADED but
 * idle worker back into RAM before the reply needs it. Windows trims an idle
 * process's working set -- measured on Butler's identical kokoro worker after
 * 22h idle: 46 MB resident of 733 MB, and the first synthesis took 868 ms
 * against 525 ms warm. One discarded synthesis pays that now, in parallel with
 * the model thinking. Best-effort: a failure here costs nothing but the
 * warm-up, so it is logged, never sent to the client as an error.
 */
function warmPageIn(ttsService, ttsState) {
  if (typeof ttsService.synthesize !== 'function' || ttsService.isAllowed === false) return;
  const now = Date.now();
  if (now - (lastWarmAt.get(ttsService) ?? 0) < WARM_INTERVAL_MS) return;
  lastWarmAt.set(ttsService, now);
  Promise.resolve(ttsService.synthesize('Ready.', { voice: ttsState.voice, speed: ttsState.speed }))
    .catch((err) => console.warn('[Chat WS] TTS warm-up failed:', err.message));
}

/** A cold pool is normal: start it, or report why it cannot start. */
async function ensureTtsReady(ws, ttsService, ttsState, ids = {}) {
  if (ttsService.isReady) return true;
  try {
    await ttsService.start(ttsState.voice);
    return true;
  } catch (err) {
    safeSend(ws, { type: 'tts_error', ...ids, message: err.message });
    return false;
  }
}

/** Abort whatever is speaking on this connection (a tts_speak or a stream). */
function preemptCurrent(ttsState) {
  if (ttsState.abortController) ttsState.abortController.abort();
  ttsState.stream = null;
}

/**
 * tts_stream { op: 'open' | 'push' | 'end', ttsSessionId, messageId?, text? }.
 * A push or end that does not name the OPEN stream is dropped: after a stop, a
 * preempting tts_speak or a newer open, the client may still be sending pieces
 * of the reply the user already silenced, and speaking them would talk over him.
 */
async function handleStreamMessage(msg, ws, ttsState, { ttsService, profile }) {
  const { op, ttsSessionId, messageId } = msg;
  if (!ttsSessionId) {
    safeSend(ws, { type: 'tts_error', messageId, message: 'Missing ttsSessionId' });
    return;
  }

  if (op === 'open') {
    if (!(await ensureTtsReady(ws, ttsService, ttsState, { ttsSessionId, messageId }))) return;
    preemptCurrent(ttsState);
    const controller = new AbortController();
    ttsState.abortController = controller;
    const stream = {
      ttsSessionId, messageId, controller,
      queue: [], ended: false, isFirst: true,
      // Pushes received, spoken or not. tts_idle carries it so the client can
      // tell an idle that answers its LAST push from one that crossed a newer
      // push on the wire (which must not mark the surface quiet).
      received: 0,
      wake: null,
      // When the reply this stream reads began streaming. Set only by the
      // server's reply speaker (lib/reply-speaker.js), which drives live speech;
      // it is what first_delta_to_first_audio_ms is measured from.
      firstDeltaAt: typeof msg.firstDeltaAt === 'number' ? msg.firstDeltaAt : null,
      openedAt: Date.now(),
    };
    ttsState.stream = stream;
    controller.signal.addEventListener('abort', () => stream.wake?.());
    safeSend(ws, { type: 'tts_started', ttsSessionId, messageId, totalSegments: null, streaming: true });
    profile.event('tts_stream_opened', { ttsSessionId, messageId });
    runStream(stream, ws, ttsState, ttsService, profile);
    return;
  }

  const stream = ttsState.stream;
  if (!stream || stream.ttsSessionId !== ttsSessionId || stream.controller.signal.aborted) return;

  if (op === 'push') {
    stream.received += 1;
    const text = typeof msg.text === 'string' ? msg.text : '';
    // An unspeakable piece (a fenced code block, bare markdown) normalizes to
    // nothing; that is the normalizer's decision, not an error.
    const normalized = normalizeTextForTts(text);
    if (!normalized) { stream.wake?.(); return; }
    const { engine } = ttsService.resolve();
    const pieces = segmentForSpeech(normalized, { ...SERVER_TTS_ENGINES[engine].pieces, isFirst: stream.isFirst });
    if (pieces.length === 0) { stream.wake?.(); return; }
    stream.isFirst = false;
    stream.queue.push(...pieces);
    stream.wake?.();
    return;
  }

  if (op === 'end') {
    stream.ended = true;
    stream.wake?.();
  }
}

/** The stream's synthesis loop: drain the queue, report idle, wait, repeat. */
function runStream(stream, ws, ttsState, ttsService, profile) {
  const { signal } = stream.controller;
  const meta = { ttsSessionId: stream.ttsSessionId, messageId: stream.messageId, totalSegments: null };
  const seq = { n: 0 };
  let segmentIndex = 0;
  /** The `received` count the last tts_idle carried; -1 = none sent yet. */
  let idleReportedAt = -1;
  const startedAt = Date.now();
  let firstAudioSent = false;
  /** Once per run: how long the owner waited from the first word written to the first sound. */
  const onChunk = () => {
    if (firstAudioSent) return;
    firstAudioSent = true;
    if (stream.firstDeltaAt === null) return;
    const at = Date.now();
    profile.event('first_delta_to_first_audio_ms', {
      ttsSessionId: stream.ttsSessionId,
      ms: at - stream.firstDeltaAt,
      openToFirstAudioMs: at - stream.openedAt,
    });
  };

  (async () => {
    try {
      while (!signal.aborted) {
        if (stream.queue.length > 0) {
          const text = stream.queue.shift();
          const outcome = await synthesizeSegment({
            ws, ttsService, ttsState, meta, text, segmentIndex, label: `${segmentIndex + 1}`, seq, signal, onChunk,
          });
          segmentIndex += 1;
          if (outcome !== 'done') return;
          continue;
        }
        if (stream.ended) {
          safeSend(ws, { type: 'tts_done', ttsSessionId: stream.ttsSessionId, messageId: stream.messageId });
          profile.event('tts_stream_completed', {
            ttsSessionId: stream.ttsSessionId, segmentCount: segmentIndex, durationMs: Date.now() - startedAt,
          });
          return;
        }
        // NEVER before the first push (2026-10-18). The reply speaker opens the
        // stream at the run's first complete piece and pushes it in the same
        // dispatch (serialised by realtime-av's avChain), so an idle for ZERO
        // pushes describes no real gap -- and what it did to the client was
        // measured in CONFIG/voice-trace.log 18:49:08: tts_started, this idle
        // 30 ms later, the wake gate's quick quiet window re-armed the mic, and
        // the first PCM played ~2 s after that into an armed microphone.
        if (stream.received > 0 && idleReportedAt !== stream.received) {
          idleReportedAt = stream.received;
          safeSend(ws, {
            type: 'tts_idle', ttsSessionId: stream.ttsSessionId, messageId: stream.messageId, received: stream.received,
          });
        }
        await new Promise((resolve) => { stream.wake = resolve; });
        stream.wake = null;
      }
    } catch (err) {
      if (!signal.aborted) {
        console.error('[Chat WS] TTS stream error:', err.message);
        safeSend(ws, { type: 'tts_error', ttsSessionId: stream.ttsSessionId, messageId: stream.messageId, message: err.message });
      }
    } finally {
      // Ownership guard, as for tts_speak: a newer session may already own the
      // slots, and clobbering its controller would make a later tts_stop a no-op.
      if (ttsState.stream === stream) ttsState.stream = null;
      if (ttsState.abortController === stream.controller) ttsState.abortController = null;
    }
  })();
}

/**
 * Handle a tts_* websocket message. Mutates ttsState in place.
 * @param {any} msg - the parsed JSON message
 * @param {import('ws').WebSocket} ws
 * @param {ReturnType<typeof createTtsState>} ttsState
 * @param {{ ttsService: any, sttConnectionId: string, profile: any }} deps
 */
export async function handleTtsMessage(msg, ws, ttsState, deps) {
  const { ttsService, sttConnectionId, profile } = deps;

  switch (msg.type) {
    case 'tts_start': {
      if (!ttsService) {
        safeSend(ws, { type: 'tts_error', message: 'TTS service not configured' });
        return;
      }
      const ttsConfig = msg.config || {};
      ttsState.voice = ttsConfig.voice || undefined;
      ttsState.speed = typeof ttsConfig.speed === 'number' ? ttsConfig.speed : undefined;
      ttsState.active = true;

      try {
        if (!ttsService.isReady) {
          await ttsService.start(ttsState.voice);
        } else if (ttsConfig.warm === true) {
          warmPageIn(ttsService, ttsState);
        }
        const voice = ttsState.voice ?? ttsService.currentVoice;
        safeSend(ws, { type: 'tts_ready', voice, voices: ttsService.listVoices() });
        console.log(`[Chat WS] TTS activated for ${sttConnectionId}, voice=${voice}`);
      } catch (err) {
        console.error('[Chat WS] TTS start error:', err.message);
        safeSend(ws, { type: 'tts_error', message: err.message });
        ttsState.active = false;
      }
      return;
    }

    case 'tts_stop': {
      ttsState.active = false;
      preemptCurrent(ttsState);
      ttsState.abortController = null;
      console.log(`[Chat WS] TTS deactivated for ${sttConnectionId}`);
      return;
    }

    case 'tts_stream': {
      if (!ttsService) {
        safeSend(ws, { type: 'tts_error', message: 'TTS service not configured' });
        return;
      }
      await handleStreamMessage(msg, ws, ttsState, { ttsService, profile });
      return;
    }

    case 'tts_speak': {
      if (!ttsService) {
        safeSend(ws, { type: 'tts_error', message: 'TTS service not configured' });
        return;
      }
      // A cold pool is now NORMAL rather than a fault: it is released after an
      // idle period and whenever the shared speech switch goes off. Erroring
      // here would silence this surface until a reload, because the client only
      // sends tts_start on connect and on a settings change -- neither of which
      // happens when the reply that needs speaking arrives. A start refused by
      // the gate (switch off) throws, and that is reported as-is.
      if (!(await ensureTtsReady(ws, ttsService, ttsState))) return;
      const { text: speakText, messageId, ttsSessionId } = msg;
      if (!ttsSessionId) {
        safeSend(ws, { type: 'tts_error', messageId, message: 'Missing ttsSessionId' });
        return;
      }
      if (!speakText) {
        safeSend(ws, { type: 'tts_error', ttsSessionId, messageId, message: 'No text to speak' });
        return;
      }
      // The ONLY sanctioned truncation point on this path is the normalizer's
      // MAX_TTS_INPUT_CHARS event-loop-protection cap -- and when it fires it is
      // surfaced explicitly on tts_started (inputTruncated), never silent.
      const inputTruncated = speakText.length > MAX_TTS_INPUT_CHARS;
      const normalizedSpeakText = normalizeTextForTts(speakText);
      if (!normalizedSpeakText) {
        safeSend(ws, { type: 'tts_error', ttsSessionId, messageId, message: 'No speakable text after normalization' });
        return;
      }

      // Cut for the engine that will speak (segmentForSpeech + its `pieces`).
      // Each piece is one short call, far under the 30s watchdog. NO piece-count
      // cap: a finite one silently dropped the tail of long answers. Total work
      // is bounded upstream by MAX_TTS_INPUT_CHARS.
      const spoken = ttsService.resolve({ voice: ttsState.voice, speed: ttsState.speed });
      const segments = segmentForSpeech(normalizedSpeakText, SERVER_TTS_ENGINES[spoken.engine].pieces);
      if (segments.length === 0) {
        safeSend(ws, { type: 'tts_error', ttsSessionId, messageId, message: 'No speakable text after segmentation' });
        return;
      }

      profile.event('tts_request_received', {
        messageId,
        ttsSessionId,
        originalLength: speakText.length,
        normalizedLength: normalizedSpeakText.length,
        segmentCount: segments.length,
        inputTruncated,
        process: snapshotProcessMetrics(),
      });

      preemptCurrent(ttsState);
      // Keep a local reference: the finally below may run AFTER a newer
      // tts_speak has installed its own controller, and must never clobber it
      // (a clobbered ttsState.abortController made a later tts_stop a no-op --
      // Stop kept playing the rest of the answer).
      const myAbortController = new AbortController();
      ttsState.abortController = myAbortController;
      const { signal } = myAbortController;
      const ttsStartedAt = Date.now();
      const meta = { ttsSessionId, messageId, totalSegments: segments.length };

      safeSend(ws, {
        type: 'tts_started',
        ttsSessionId,
        messageId,
        totalSegments: segments.length,
        inputTruncated,
        ...(inputTruncated ? { inputChars: speakText.length, spokenChars: MAX_TTS_INPUT_CHARS } : {}),
      });

      // LRU cache key over the full normalized text (not per segment). A replay
      // of the same message is a single lookup that fans out into all segments.
      // Keyed on what will actually speak (engine, voice, speed), resolved by the
      // speech service, so a switch of engine or voice can never replay old audio.
      const cacheKey = TTSCache.keyFor(spoken.engine, normalizedSpeakText, spoken.voice, spoken.speed);
      const ttsCache = getSharedTTSCache();
      const cachedChunks = ttsCache.get(cacheKey);

      (async () => {
        try {
          if (cachedChunks) {
            // Cache hit: replay without touching the worker pool.
            profile.event('tts_cache_hit', { ttsSessionId, messageId, chunks: cachedChunks.length });
            let sequence = 0;
            for (const chunk of cachedChunks) {
              if (signal.aborted) break;
              await awaitWsDrain(ws, { threshold: WS_BUFFER_LIMIT_BYTES, signal });
              if (signal.aborted) break;
              sequence += 1;
              sendChunkToClient(ws, meta, chunk, 0, sequence);
            }
            if (!signal.aborted) {
              safeSend(ws, { type: 'tts_done', ttsSessionId, messageId });
            }
            return;
          }

          // Cache miss: synthesize each segment, retrying once on a fresh worker.
          profile.event('tts_cache_miss', { ttsSessionId, messageId });
          const captured = [];
          const seq = { n: 0 };
          let outcome = 'done';
          for (let segmentIndex = 0; segmentIndex < segments.length && outcome === 'done'; segmentIndex++) {
            outcome = await synthesizeSegment({
              ws, ttsService, ttsState, meta, signal, seq,
              text: segments[segmentIndex],
              segmentIndex,
              label: `${segmentIndex + 1}/${segments.length}`,
              onChunk: (chunk) => captured.push({
                audio: chunk.audio,
                sampleRate: chunk.sampleRate,
                sentenceIndex: captured.length + 1,
                text: chunk.text,
                isFinal: false,
              }),
            });
          }

          // Only cache a fully successful, un-aborted stream.
          if (outcome === 'done' && !signal.aborted) {
            if (captured.length > 0) ttsCache.set(cacheKey, captured);
            safeSend(ws, { type: 'tts_done', ttsSessionId, messageId });
            profile.event('tts_request_completed', {
              messageId,
              ttsSessionId,
              segmentCount: segments.length,
              durationMs: Date.now() - ttsStartedAt,
              process: snapshotProcessMetrics(),
            });
          }
        } catch (err) {
          if (!signal.aborted) {
            console.error('[Chat WS] TTS synthesis error:', err.message);
            safeSend(ws, { type: 'tts_error', ttsSessionId, messageId, message: err.message });
          }
        } finally {
          // Ownership guard: only clear the shared slot if it still holds THIS
          // loop's controller. A stale loop draining after a preempting
          // tts_speak must leave the live controller in place so tts_stop can
          // still abort it.
          if (ttsState.abortController === myAbortController) {
            ttsState.abortController = null;
          }
        }
      })();
      return;
    }

    default:
      return;
  }
}
