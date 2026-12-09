/**
 * Server-side Speech-to-Text service.
 * Manages a persistent Python subprocess running transcribe.cpp (ggml) for STT.
 * Provides an async API for transcribing audio buffers and streaming audio chunks.
 */

import { spawn } from 'child_process';
import { createInterface } from 'readline';
import { traceVoice } from './voice-trace.js';
import { findPythonBinary } from './python-binary.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WORKER_SCRIPT = path.join(__dirname, 'stt-worker.py');
// Generous, separate ceiling for the first model load/download -- distinct from
// REQUEST_TIMEOUT_MS so a slow first-time model download is never mistaken for
// a hung transcription request and SIGKILLed mid-fetch. Only governs the
// ready-wait in start(); the already-cached fast path is unaffected (it just
// resolves well under this ceiling).
export const MODEL_LOAD_TIMEOUT_MS = 300000; // 5 minutes
export const REQUEST_TIMEOUT_MS = 30000; // 30s per transcription request (transcribe watchdog)

// The longest clip one transcribe() call is given. A request that overruns
// REQUEST_TIMEOUT_MS makes the watchdog kill and respawn the SHARED worker,
// which deafens every live microphone for the respawn -- so long audio is
// decoded in windows of this length. Used by the WhatsApp voice note and the
// desk dictation helper.
export const TRANSCRIBE_WINDOW_MS = 30_000;

// Default STT model when a client sends no explicit model id (all three WS
// drivers fall back to this). transcribe.cpp is the only engine: parakeet-unified
// (English, streaming) is the default and nemotron-3.5-asr-streaming
// (multilingual) is the other selectable id -- selection, never a silent
// fallback. An id outside the transcribe.cpp table fails loud in the worker.
export const DEFAULT_STT_MODEL = 'parakeet-unified-en-0.6b';

/**
 * The text of a worker `partial`: committed then tentative, CONCATENATED -- the
 * engine's pieces carry their own spacing, so adding a space would split a word
 * the engine split mid-token. The ONE rule for every live-partial consumer.
 * @param {{committed?: string, tentative?: string}} msg
 */
export function partialText(msg) {
  return ((msg.committed || '') + (msg.tentative || '')).trim();
}

const SAMPLE_RATE = 16000;
const MAX_BUFFER_SAMPLES = SAMPLE_RATE * 15;     // 15 seconds max before auto-flush
const MIN_AUDIO_SAMPLES = SAMPLE_RATE * 0.5;     // 500ms minimum to transcribe
const HARD_MAX_BUFFER_SAMPLES = SAMPLE_RATE * 30; // hard ceiling under overload
const STREAM_FEED_SAMPLES = SAMPLE_RATE * 0.25;   // ~250ms coalesced per stream_feed
/**
 * How long the live stream's owner may go without a feed, with no finalize in
 * flight, before liveStreamOwner() calls it abandoned. A capture feeds every
 * ~250 ms (silence is audio too), and every normal ending -- finalize, reset,
 * unregister, a worker restart -- releases the owner at once, so this only
 * catches a session that stopped feeding and never said so (a tab that froze
 * mid-turn). 60x the feed cadence: a live capture never comes near it.
 */
export const STREAM_OWNER_IDLE_MS = 15_000;

/**
 * Attach an 'error' listener to the child's stdin. Without this, a Windows EPIPE
 * on a half-dead worker pipe is an unhandled stream 'error' that crashes Node.
 * @param {import('child_process').ChildProcess | { stdin?: import('events').EventEmitter } | null} proc
 * @param {(err: Error) => void} [onBroken]
 */
export function attachStdinErrorGuard(proc, onBroken) {
  if (!proc || !proc.stdin) return;
  proc.stdin.on('error', (err) => {
    console.error('[STT] stdin error (worker pipe broken):', err && err.message);
    if (onBroken) onBroken(/** @type {Error} */ (err));
  });
}

export class STTService {
  /**
   * @param {{ getBackend?: () => string }} [opts]
   *   `getBackend` is INJECTED rather than read here (the isAllowed /
   *   getTurnThreshold pattern): the answer lives in CONFIG/voice.json
   *   (`input.sttDevice`, mapped by core/voice-config.js#resolveSttBackend),
   *   and importing config into this module would make the service untestable
   *   without a data root. It returns an STT_BACKEND value stt-worker.py
   *   understands ('cpu' | 'auto' | 'vulkan'), re-read on EVERY start() so a
   *   settings change applies at the next worker (re)start -- the same
   *   semantics a model change already has. Absent = the env is left alone,
   *   so every pre-existing `new STTService()` keeps today's behaviour
   *   (worker default 'auto': Vulkan if present).
   */
  constructor({ getBackend } = {}) {
    /** @type {(() => string) | null} */
    this._getBackend = typeof getBackend === 'function' ? getBackend : null;
    /** @type {string | null} The backend the LIVE worker was spawned with. */
    this._backendRequested = null;
    /** @type {import('child_process').ChildProcess | null} */
    this._proc = null;
    /** @type {import('readline').Interface | null} */
    this._rl = null;
    /** @type {Map<string, {resolve: Function, reject: Function, timer: ReturnType<typeof setTimeout>}>} */
    this._pending = new Map();
    /** @type {string | null} */
    this._model = null;
    /** @type {string | null} */
    this._device = null;
    this._ready = false;
    this._starting = false;
    /** @type {Promise<void> | null} In-flight start(); concurrent callers await it. */
    this._startPromise = null;
    this._startKey = null;
    /** @type {((msg: object) => void) | null} */
    this._initResolve = null;
    /** @type {((err: Error) => void) | null} */
    this._initReject = null;
    this._reqCounter = 0;
    this._recovering = false;

    // True when the loaded model is a streaming engine (worker reports it in the
    // ready message). Governs whether StreamingSession streams or batch-decodes.
    this._streaming = false;
    // Streaming routing. Partial handlers persist per session id; a finalize is
    // one at a time per id (request/response with a watchdog, like transcribe()).
    /** @type {Map<string, {onPartial: Function, onError: Function}>} */
    this._streamHandlers = new Map();
    /** @type {Map<string, {resolve: Function, reject: Function, timer: ReturnType<typeof setTimeout>}>} */
    this._pendingFinal = new Map();
    // The id the worker's ONE live stream belongs to (its tc_stream_owner),
    // mirrored here so a would-be feeder can tell it would preempt someone.
    /** @type {string | null} */
    this._streamOwner = null;
    this._streamOwnerFedAt = 0;

    // Injectable seams (tests stub these to avoid a real Python subprocess).
    this._spawnFn = spawn;
    this._resolvePythonBin = findPythonBinary;
    this._requestTimeoutMs = REQUEST_TIMEOUT_MS;
    this._loadTimeoutMs = MODEL_LOAD_TIMEOUT_MS;
    this._now = Date.now;

    // Streaming state per WebSocket connection
    /** @type {Map<string, StreamingSession>} */
    this._streamingSessions = new Map();
  }

  /** Check if the STT service is available (Python + transcribe.cpp installed). */
  get isReady() {
    return this._ready;
  }

  get modelName() {
    return this._model;
  }

  get device() {
    return this._device;
  }

  /** True when a live stream can be fed right now: a ready worker running a streaming model. */
  get canStream() {
    return this._ready && !!this._proc && this._streaming;
  }

  /**
   * The id holding the worker's live stream, or null when it is free. Feeding
   * under any other id PREEMPTS this one (the worker discards its utterance),
   * so a feeder that must never cut anyone off -- desk dictation's live
   * preview -- takes the stream only when this is null. The owner is busy from
   * its first feed until its finalize answers, its reset or unregister, a
   * worker stream error, or a worker restart; and, with no finalize in flight,
   * until STREAM_OWNER_IDLE_MS pass without a feed.
   * @returns {string | null}
   */
  liveStreamOwner() {
    const id = this._streamOwner;
    if (id === null) return null;
    if (!this._pendingFinal.has(id) && this._now() - this._streamOwnerFedAt > STREAM_OWNER_IDLE_MS) return null;
    return id;
  }

  /** Forget the owner when `id` is it (or always, with no id: the worker is gone). */
  _releaseStreamOwner(id) {
    if (id === undefined || id === this._streamOwner) this._streamOwner = null;
  }

  /**
   * Start the STT worker and load a model.
   * @param {string} model - transcribe.cpp model id: 'parakeet-unified-en-0.6b'
   *   (default, English streaming) or 'nemotron-3.5-asr-streaming-0.6b'
   *   (multilingual). Any other id fails loud in the worker.
   * @returns {Promise<void>}
   */
  start(model = DEFAULT_STT_MODEL) {
    // SINGLE-FLIGHT: a start for the SAME model+backend already in flight is
    // awaited, not rejected -- audio feeders hit this every ~300 ms during a
    // respawn. A start for a DIFFERENT model/backend while one is in flight
    // still rejects (the in-flight load cannot be changed under it).
    const backend = this._getBackend ? this._getBackend() : null;
    if (this._ready && this._model === model && this._backendRequested === backend) return Promise.resolve();
    if (this._startPromise) {
      if (this._startKey === `${model}|${backend}`) return this._startPromise;
      return Promise.reject(new Error('STT service is already starting'));
    }
    this._startKey = `${model}|${backend}`;
    const p = this._doStart(model, backend).finally(() => {
      if (this._startPromise === p) { this._startPromise = null; this._startKey = null; }
    });
    this._startPromise = p;
    return p;
  }

  async _doStart(model, backend) {
    // The compute backend is re-resolved on EVERY start, so a changed
    // input.sttDevice restarts the worker on the next stt_start exactly as a
    // changed model does. Without it in this check the setting would be a
    // value every turn re-reads and no worker ever uses -- the
    // endpoint.threshold shape this repo names as its most-repeated defect.
    this._starting = true;

    // Kill existing process
    this._shutdown();

    try {
      // Resolve Python binary (python3 on Linux/Mac, python on Windows)
      const pythonBin = await this._resolvePythonBin();

      // Spawn Python process. STT_BACKEND rides the env -- the same contract
      // capture-worker-pool.js uses for its workers -- and is omitted entirely
      // when no getter was injected, so the worker keeps its own default.
      const proc = this._spawnFn(pythonBin, ['-X', 'utf8', WORKER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...(backend ? { STT_BACKEND: backend } : {}) },
      });
      this._proc = proc;

      proc.stderr.on('data', (data) => {
        const lines = data.toString().trim();
        if (lines) console.log('[STT]', lines);
      });

      attachStdinErrorGuard(proc, () => { if (this._proc === proc) this._ready = false; });

      proc.on('exit', (code) => {
        // A stale event from a worker we already killed/replaced (e.g. after
        // _recoverFromHang respawned) must not clobber the current worker's state.
        if (this._proc !== proc) return;
        console.log(`[STT] Worker exited with code ${code}`);
        this._ready = false;
        this._proc = null;
        this._rl = null;
        this._releaseStreamOwner();
        // Reject all pending requests
        for (const [id, entry] of this._pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('STT worker exited'));
        }
        this._pending.clear();
      });

      proc.on('error', (err) => {
        if (this._proc !== proc) return;
        console.error('[STT] Worker spawn error:', err.message);
        this._ready = false;
        if (this._initReject) {
          this._initReject(err);
          this._initReject = null;
          this._initResolve = null;
        }
      });

      // Read line-delimited JSON from stdout
      this._rl = createInterface({ input: proc.stdout });
      this._rl.on('line', (line) => {
        this._handleLine(line);
      });

      // Wait for "started" message
      await this._waitForMessage((msg) => msg.status === 'started', 10000);

      // Send init command and wait for "ready". Model load/download uses its
      // own generous timeout (_loadTimeoutMs), never the transcribe watchdog.
      this._send({ cmd: 'init', model });

      const readyMsg = await this._waitForMessage(
        (msg) => msg.status === 'ready' || msg.error,
        this._loadTimeoutMs,
      );

      if (readyMsg.error) {
        throw new Error(readyMsg.error);
      }

      this._model = readyMsg.model || model;
      this._device = readyMsg.device || 'cpu';
      this._backendRequested = backend;
      // Capability comes FROM the model (worker reads model.capabilities). Only
      // a streaming model gets the stream_feed/stream_finalize path.
      this._streaming = !!readyMsg.streaming;
      this._ready = true;
      console.log(`[STT] Service ready: model=${this._model}, device=${this._device}`);
    } catch (err) {
      this._shutdown();
      throw err;
    } finally {
      this._starting = false;
    }
  }

  /**
   * Transcribe a PCM audio buffer.
   * @param {Buffer} pcmBuffer - Raw PCM16 audio at 16kHz mono
   * @param {number} numSamples - Number of samples in the buffer
   * @param {string} [language] - Optional decode language (e.g. 'en', 'es'). When
   *   omitted, the `language` key is left out of the worker payload entirely so
   *   the worker's own default (en) applies -- backward-compatible with older
   *   clients that never sent one.
   * @returns {Promise<{text: string, duration_ms: number}>}
   */
  async transcribe(pcmBuffer, numSamples, language) {
    if (!this._ready || !this._proc) {
      await this._ensureReady();
    }

    const id = 'req-' + (++this._reqCounter);
    const audio = pcmBuffer.toString('base64');

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error('STT transcription timeout'));
        // The worker is presumed wedged (it never answered in time). Left
        // alone it would stay _ready=true and every future request would
        // queue into the same dead process and time out forever. Kill it
        // and respawn so the service self-heals instead of hanging permanently.
        this._recoverFromHang();
      }, this._requestTimeoutMs);

      this._pending.set(id, { resolve, reject, timer });
      // Omit the `language` key entirely when not given -- rather than sending
      // `language: undefined` -- so the worker's own default cleanly applies.
      this._send({ cmd: 'transcribe', id, audio, samples: numSamples, ...(language ? { language } : {}) });
    });
  }

  // --- Streaming (transcribe.cpp) -------------------------------------------
  // The worker holds ONE live stream. A session registers a partial handler
  // (persists across turns), feeds PCM chunks, and finalizes on turn end.
  // Interim partials are best-effort (no per-feed watchdog); the finalize is a
  // request/response with the same hung-worker watchdog transcribe() uses.

  /** Register the per-session partial/error handler. Idempotent per id. */
  registerStream(id, { onPartial, onError }) {
    this._streamHandlers.set(id, { onPartial, onError });
  }

  /** Drop a session's stream handler and fail any pending finalize for it. */
  unregisterStream(id) {
    this._streamHandlers.delete(id);
    // Nobody can hear or finalize this stream any more; it holds nothing.
    this._releaseStreamOwner(id);
    const pf = this._pendingFinal.get(id);
    if (pf) {
      clearTimeout(pf.timer);
      this._pendingFinal.delete(id);
      // Loud on purpose: this is a LOST TRANSCRIPT. The worker holds ONE live
      // stream, so this fires when a session is torn down (or preempted by a
      // newer one) while its finalize was still in flight -- exactly the case
      // that looks like "STT worked but nothing happened".
      console.warn(`[STT] pending finalize dropped for ${id} -- stream closed before it returned`);
      pf.reject(new Error('STT stream closed'));
    }
  }

  /**
   * Discard the worker's live stream for a session torn down mid-utterance so
   * the next turn begins clean (prevents an abandoned stream from being resumed
   * by the next feed). Best-effort: a dead worker has no stream to reset.
   */
  streamReset(id) {
    // Owner-scoped, as the worker's stream_reset is.
    this._releaseStreamOwner(id);
    // _send throws if the worker is gone -- swallow it, there's nothing to reset.
    try {
      this._send({ cmd: 'stream_reset', id });
    } catch { /* worker already gone */ }
  }

  /** Feed one coalesced PCM chunk into the live stream (fire-and-forget). */
  async streamFeed(id, pcmBuffer, numSamples) {
    if (!this._ready || !this._proc) await this._ensureReady();
    this._send({ cmd: 'stream_feed', id, audio: pcmBuffer.toString('base64'), samples: numSamples });
    // After the send, so a respawn awaited above cannot clear it; with a ready
    // worker there is no await and this lands synchronously with the call.
    this._streamOwner = id;
    this._streamOwnerFedAt = this._now();
  }

  /**
   * Finalize the live stream for `id` and resolve with the worker's final
   * message. A wedged finalize triggers the same SIGKILL+respawn recovery as a
   * hung transcribe().
   *
   * `reason` is present ONLY on an empty final the worker discarded rather than
   * heard: 'no_stream' (it had no live stream to finalize) or 'not_owner' (this
   * session was preempted). Absent means the turn really was silent.
   * @returns {Promise<{text: string, reason?: string}>}
   */
  streamFinalize(id) {
    if (!this._ready || !this._proc) {
      return Promise.reject(new Error('STT worker not running'));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pendingFinal.delete(id);
        reject(new Error('STT stream finalize timeout'));
        this._recoverFromHang();
      }, this._requestTimeoutMs);
      this._pendingFinal.set(id, { resolve, reject, timer });
      this._send({ cmd: 'stream_finalize', id });
    });
  }

  /**
   * Recover from a hung worker after a transcription timeout: SIGKILL the
   * wedged Python process, fail every other in-flight request (they can
   * never get a response from a process we just killed), and respawn using
   * the existing start()/_ensureReady() path so the next transcribe self-heals.
   */
  _recoverFromHang() {
    if (this._recovering) return;
    this._recovering = true;

    console.error('[STT] Transcription timed out; killing hung worker and respawning');

    const proc = this._proc;
    this._ready = false;
    this._proc = null;
    this._releaseStreamOwner();
    if (this._rl) {
      this._rl.close();
      this._rl = null;
    }
    if (proc) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // already dead
      }
    }

    for (const [, entry] of this._pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('STT worker killed after a hung transcription'));
    }
    this._pending.clear();

    // Fail any in-flight stream finalizes too -- the worker we just killed can
    // never answer them. Partial handlers stay registered so the session's next
    // turn works once the worker respawns.
    for (const [, pf] of this._pendingFinal) {
      clearTimeout(pf.timer);
      pf.reject(new Error('STT worker killed after a hung stream'));
    }
    this._pendingFinal.clear();

    this._ensureReady()
      .catch((err) => {
        console.error('[STT] Respawn after hung worker failed:', err.message);
      })
      .finally(() => {
        this._recovering = false;
      });
  }

  /**
   * Ensure the worker is alive before a transcription. If it died (worker exit
   * or stdin error set _ready=false) and we know the last model, restart it
   * lazily so STT self-heals instead of staying dead until a server restart.
   * @returns {Promise<void>}
   */
  async _ensureReady() {
    if (this._ready && this._proc) return;
    // Callers during a restart AWAIT the start in flight (single-flight);
    // continuations resume in call order, so queued feeds stay ordered.
    if (this._startPromise) {
      await this._startPromise;
      if (this._ready && this._proc) return;
      throw new Error('STT worker not running');
    }
    if (!this._model) throw new Error('STT service not initialized');
    await this.start(this._model);
  }

  /**
   * Create a streaming session for continuous audio input.
   * @param {string} sessionId - Unique session identifier
   * @param {object} options
   * @param {(result: {type: string, text: string, chunkId?: string, timestamp?: string}) => void} options.onResult
   * @param {'auto'|'push-to-talk'} [options.vadMode]
   * @param {number} [options.initialBufferMs]
   * @param {string} [options.language] - Optional decode language forwarded to every transcribe() call.
   * @returns {StreamingSession}
   */
  createStreamingSession(sessionId, { onResult, vadMode, initialBufferMs, language }) {
    if (this._streamingSessions.has(sessionId)) {
      // A second stt_start on the same connection REPLACES the live session.
      // Worth a line: any finalize still in flight for the old one dies here,
      // which reads downstream as an unexplained "STT stream closed".
      console.log(`[STT] streaming session REPLACED for ${sessionId} (duplicate stt_start)`);
      this._streamingSessions.get(sessionId).destroy();
    }

    const session = new StreamingSession(this, sessionId, onResult, { vadMode, initialBufferMs, language });
    this._streamingSessions.set(sessionId, session);
    console.log(`[STT] streaming session created: ${sessionId} (live sessions: ${this._streamingSessions.size}, vad=${vadMode || 'auto'}, lang=${language || 'default'})`);
    return session;
  }

  /**
   * Remove a streaming session. Pass the `session` you created so a stale
   * caller (e.g. an stt_stop that resumed after a newer stt_start already
   * replaced this connection's session) cannot destroy the newer session that
   * now owns the id.
   */
  removeStreamingSession(sessionId, session) {
    const current = this._streamingSessions.get(sessionId);
    if (!current) return;
    if (session && current !== session) {
      console.log(`[STT] remove skipped for ${sessionId} -- a newer session owns this id`);
      return;
    }
    console.log(`[STT] streaming session destroyed: ${sessionId}`);
    current.destroy();
    this._streamingSessions.delete(sessionId);
  }

  /** Shut down the worker process. */
  shutdown() {
    this._shutdown();
  }

  // --- Private ---

  _shutdown() {
    this._ready = false;
    // Also every (re)start, which shuts the old worker down first: a new worker has no stream.
    this._releaseStreamOwner();
    if (this._proc) {
      // Capture the target proc now: if a new start() respawns before this
      // timer fires, this._proc will point at the NEW process by then, and a
      // stale `if (this._proc)` check would SIGTERM-kill it instead of the
      // one this _shutdown() call was actually meant to reap (restart race).
      const proc = this._proc;
      try {
        this._send({ cmd: 'shutdown' });
      } catch { /* ignore */ }
      setTimeout(() => {
        // Force-kill the SPECIFIC proc this _shutdown() was reaping. We target
        // the captured `proc`, never `this._proc`: if a newer start() already
        // replaced it, killing the captured proc still reaps the old (possibly
        // hung) worker without touching the fresh one -- leak-free and race-safe.
        // Guarding on `this._proc !== proc` here would instead LEAK a hung old
        // worker the moment a restart swapped the reference.
        try {
          if (!proc.killed) proc.kill('SIGTERM');
        } catch { /* proc already exited */ }
        if (this._proc === proc) this._proc = null;
      }, 2000);
    }
    if (this._rl) {
      this._rl.close();
      this._rl = null;
    }
  }

  _send(obj) {
    if (!this._proc || !this._proc.stdin.writable) {
      throw new Error('STT worker not running');
    }
    this._proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  _handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.warn('[STT] Invalid JSON from worker:', line);
      return;
    }

    // Streaming turn messages (partial/final) route to the session's stream
    // handler, NOT _pending: one turn emits many partials plus one final.
    if (msg.id && this._streamHandlers.has(msg.id)) {
      const h = this._streamHandlers.get(msg.id);
      if (msg.type === 'partial') {
        h.onPartial(msg);
        return;
      }
      const pf = this._pendingFinal.get(msg.id);
      if (msg.type === 'final') {
        // The worker drops its stream after an owner's finalize, whatever the text.
        this._releaseStreamOwner(msg.id);
        if (pf) { clearTimeout(pf.timer); this._pendingFinal.delete(msg.id); pf.resolve(msg); }
        return;
      }
      if (msg.error) {
        // THE FRAME THAT NAMED THE FAULT AND WAS NEVER RECORDED. On 2026-08-18
        // the worker sent exactly this on a wedged stream and it went to
        // onError and nowhere else -- no file, no console -- so hours were spent
        // proving from the outside what one line here would have said.
        traceVoice('worker_stream_error', {
          sessionId: msg.id, message: String(msg.error), awaitingFinal: !!pf,
        });
        console.error(`[STT] worker stream error for ${msg.id}: ${msg.error}`);
        // A failed feed or finalize resets the worker's stream (stt-worker.py).
        this._releaseStreamOwner(msg.id);
        if (pf) { clearTimeout(pf.timer); this._pendingFinal.delete(msg.id); pf.reject(new Error(msg.error)); }
        else if (h.onError) h.onError(new Error(msg.error));
        return;
      }
    }

    // Check for pending request response
    if (msg.id && this._pending.has(msg.id)) {
      const entry = this._pending.get(msg.id);
      this._pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error));
      } else {
        entry.resolve(msg);
      }
      return;
    }

    // Check for init-phase messages
    if (this._initResolve) {
      this._initResolve(msg);
      this._initResolve = null;
      this._initReject = null;
      return;
    }
  }

  /**
   * Wait for a specific message from the worker.
   * @param {(msg: object) => boolean} predicate
   * @param {number} timeoutMs
   * @returns {Promise<object>}
   */
  _waitForMessage(predicate, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._initResolve = null;
        this._initReject = null;
        reject(new Error('STT worker response timeout'));
      }, timeoutMs);

      this._initResolve = (msg) => {
        if (predicate(msg)) {
          clearTimeout(timer);
          resolve(msg);
        }
      };
      this._initReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  }
}

/**
 * Per-connection audio session with two modes, chosen by the loaded model's
 * capability (service._streaming):
 *  - streaming (transcribe.cpp): coalesced PCM is streamed via stream_feed;
 *    the worker emits interim partials (stt_partial) and a stt_final on flush.
 *  - batch (whisper / onnx-asr parakeet-v3): audio accumulates and is
 *    transcribed on auto-flush / flush, emitting a single stt_final.
 * Client-side Silero VAD marks turn boundaries in both modes (flush == turn end).
 */
class StreamingSession {
  /**
   * @param {STTService} service
   * @param {string} id
   * @param {(result: object) => void} onResult
   * @param {object} [options]
   * @param {'auto'|'push-to-talk'} [options.vadMode]
   * @param {number} [options.initialBufferMs] - accepted for API compat, unused
   * @param {string} [options.language] - Optional decode language forwarded to every transcribe() call.
   */
  constructor(service, id, onResult, options = {}) {
    this._service = service;
    this.id = id;
    this._onResult = onResult;
    this._destroyed = false;
    this._language = options.language;

    /** @type {Buffer[]} */
    this._audioChunks = [];
    this._totalSamples = 0;
    this._chunkCounter = 0;
    this._inFlight = false;
    /** @type {Promise<void> | null} Resolves when the current in-flight transcription settles. */
    this._inFlightDone = null;

    // Streaming-mode state (transcribe.cpp). Coalesce small PCM frames to
    // ~250ms before each stream_feed; register the partial handler once.
    /** @type {Buffer[]} */
    this._streamBuf = [];
    this._streamBufSamples = 0;
    this._streamRegistered = false;
    // The last partial text the user was SHOWN this turn. It is the degraded
    // final when the finalize fails (see _flushStreaming), so it is per-turn
    // state and resets exactly where _turnErrors does (flush / destroy).
    this._lastPartialText = '';

    /** Error messages already reported this turn -> suppressed repeat count. */
    /** @type {Map<string, number>} */
    this._turnErrors = new Map();
  }

  /**
   * Report an error to the client at most ONCE per message per turn. A worker
   * respawn used to turn every audio chunk (~every 300 ms) into its own
   * stt_error. The first is logged and sent; repeats are only counted, and the
   * count is logged once when the turn ends (_endTurnErrors).
   */
  _reportError(message) {
    const seen = this._turnErrors.get(message);
    if (seen !== undefined) {
      this._turnErrors.set(message, seen + 1);
      return;
    }
    this._turnErrors.set(message, 0);
    console.error(`[STT Streaming] error for ${this.id}: ${message}`);
    this._onResult({ type: 'stt_error', message });
  }

  _endTurnErrors() {
    for (const [message, n] of this._turnErrors) {
      if (n > 0) console.error(`[STT Streaming] suppressed ${n} repeat(s) of "${message}" for ${this.id}`);
    }
    this._turnErrors.clear();
  }

  /** True when the loaded worker model streams (drives feed/flush behavior). */
  get _isStreaming() {
    return this._service._streaming;
  }

  _ensureStreamRegistered() {
    if (this._streamRegistered) return;
    this._service.registerStream(this.id, {
      onPartial: (msg) => {
        const text = partialText(msg);
        this._lastPartialText = text;
        this._onResult({ type: 'stt_partial', text });
      },
      onError: (err) => this._reportError(err.message),
    });
    this._streamRegistered = true;
  }

  /** Coalesce and forward PCM to the live stream; partials return async. */
  _feedStreaming(pcmBuffer) {
    this._ensureStreamRegistered();
    this._streamBuf.push(pcmBuffer);
    this._streamBufSamples += pcmBuffer.length / 2;
    if (this._streamBufSamples >= STREAM_FEED_SAMPLES) {
      this._sendStreamChunk();
    }
  }

  _sendStreamChunk() {
    if (this._streamBufSamples === 0) return;
    const buf = Buffer.concat(this._streamBuf);
    const n = this._streamBufSamples;
    this._streamBuf = [];
    this._streamBufSamples = 0;
    this._service.streamFeed(this.id, buf, n).catch((err) => {
      this._reportError(err.message);
    });
  }

  /**
   * Emit one stt_final -- EVEN WHEN THE TEXT IS EMPTY.
   *
   * The final is the turn's END, not merely its text. The client holds the
   * connection's ONE capture stream until it arrives, because a competing
   * stt_start would kill the finalize carrying the transcript. Suppressing the
   * empty final therefore left the microphone claimed for the client's whole 5s
   * deferred-final timeout, and a wake word spoken in that window was refused
   * with "the microphone is busy" -- naming a microphone the user could see was
   * already idle. Consumers that want words still test the text: the capture
   * hook delivers to no sink when it is empty, and live-assist-handler.js only
   * queues a chunk `if (result.text)`.
   *
   * `reason` marks an empty final the worker DISCARDED rather than heard as
   * silence ('no_stream' / 'not_owner'), or a DEGRADED final whose text is the
   * last partial because the finalize failed ('finalize_failed'); see
   * _flushStreaming. It is omitted for a genuinely silent turn,
   * because the client treats its presence as a fault worth showing the user --
   * so attaching it to ordinary silence would put an error on every quiet turn.
   */
  _emitFinal(text, reason) {
    this._chunkCounter++;
    /** @type {Record<string, unknown>} */
    const msg = {
      type: 'stt_final',
      text,
      chunkId: 'stt-' + Date.now() + '-' + this._chunkCounter,
      timestamp: new Date().toISOString(),
    };
    if (reason) msg.reason = reason;
    this._onResult(msg);
  }

  /** End the streaming turn: flush the tail, finalize, emit stt_final. */
  async _flushStreaming() {
    if (this._streamBufSamples > 0) this._sendStreamChunk();
    if (!this._streamRegistered) {
      // Nothing ever reached the worker (the mic never opened, or the press was
      // instant), so there is no stream to finalize -- but the turn still ENDED
      // and the client is still waiting to release the capture stream.
      this._emitFinal('');
      return;
    }
    const finalizeStartedAt = Date.now();
    try {
      const msg = await this._service.streamFinalize(this.id);
      const text = (msg.text || '').trim();
      // THE MILLISECOND THAT SOLVED IT. A real parakeet finalize costs 170-200ms;
      // an instant one means the worker answered from a branch that never touched
      // the model. Measuring it here means the next occurrence says so itself
      // rather than needing a stopwatch bolted on from outside.
      traceVoice('finalize', {
        sessionId: this.id, ms: Date.now() - finalizeStartedAt,
        chars: text.length, reason: msg.reason ?? null,
      });
      // A DISCARDED turn must not look like a quiet one. The worker answers an
      // empty final with a `reason` when it had no stream to finalize, or when
      // this session was preempted -- both mean words may have been lost. That
      // used to arrive as a bare empty string, indistinguishable from silence,
      // and it cost a morning: the wake agent chirped, the user spoke, the
      // partials were correct, and the turn vanished with nothing logged
      // anywhere. One loud line here is the record; the client shows the user.
      if (msg.reason) {
        console.error(`[STT Streaming] turn discarded for ${this.id}: ${msg.reason}`);
      }
      this._emitFinal(text, text ? undefined : msg.reason);
    } catch (err) {
      console.error('[STT Streaming] Finalize error:', err.message);
      // A FAILED FINALIZE STILL ENDS THE TURN, with the words the user saw. This
      // catch is reached by the 30 s watchdog (-> _recoverFromHang) and by a
      // worker stream error while the finalize was pending; it used to send
      // stt_error ONLY, so the client settled the turn on its own timer and the
      // dictation vanished (2026-10-08 15:12:11Z: an 18.7 s finalize, 179 chars
      // lost). The last partial is not a final decode, so it is marked
      // 'finalize_failed' and the client preserves it, never delivers it. Final
      // FIRST so the text is classified before the error can end the client's
      // wait. A destroyed session's turn was torn down, not ended: no final.
      if (!this._destroyed) this._emitFinal(this._lastPartialText, 'finalize_failed');
      this._reportError(err.message);
    }
    // Keep the partial handler registered: the worker re-begins a fresh stream
    // on the next stream_feed, so the same session handles the next turn.
  }

  /**
   * Feed raw PCM16 audio data (16kHz mono, little-endian).
   * Audio is accumulated and auto-flushed at MAX_BUFFER_SAMPLES.
   * Speech boundary detection is handled by faster-whisper's Silero VAD.
   * @param {Buffer} pcmBuffer
   */
  feedAudio(pcmBuffer) {
    if (this._destroyed) return;
    if (this._isStreaming) {
      this._feedStreaming(pcmBuffer);
      return;
    }
    const numSamples = pcmBuffer.length / 2;
    this._audioChunks.push(pcmBuffer);
    this._totalSamples += numSamples;

    // Hard ceiling: even if the shared worker is busy, never retain more than
    // HARD_MAX_BUFFER_SAMPLES. Drop oldest chunks so memory stays bounded.
    while (this._totalSamples > HARD_MAX_BUFFER_SAMPLES && this._audioChunks.length > 1) {
      const dropped = this._audioChunks.shift();
      this._totalSamples -= dropped.length / 2;
    }

    if (this._totalSamples >= MAX_BUFFER_SAMPLES) {
      this._transcribeBuffer();
    }
  }

  /** Flush any remaining audio and transcribe. */
  async flush() {
    if (this._destroyed) return;
    try {
      await this._flush();
    } finally {
      this._endTurnErrors();
      this._lastPartialText = '';
    }
  }

  async _flush() {
    if (this._isStreaming) {
      await this._flushStreaming();
      return;
    }
    // Whether this turn produced a final. An auto-flush mid-turn is NOT a turn
    // end and keeps emitting only when there are words; the turn end below owes
    // the client a final either way. See _emitFinal.
    let emitted = false;
    if (this._totalSamples >= MIN_AUDIO_SAMPLES) {
      if (this._inFlight) {
        // A transcription is already running on the shared Python worker.
        // Wait for it to settle instead of discarding the retained tail
        // audio, then transcribe the tail so a stop-under-load never loses it.
        emitted = await this._inFlightDone;
        if (this._destroyed) return;
        if (this._totalSamples >= MIN_AUDIO_SAMPLES) {
          emitted = (await this._transcribeBuffer()) || emitted;
        }
      } else {
        emitted = await this._transcribeBuffer();
      }
    }
    if (!emitted) this._emitFinal('');
    this._audioChunks = [];
    this._totalSamples = 0;
  }

  destroy() {
    this._destroyed = true;
    this._audioChunks = [];
    this._totalSamples = 0;
    this._streamBuf = [];
    this._streamBufSamples = 0;
    this._endTurnErrors();
    this._lastPartialText = '';
    if (this._streamRegistered) {
      // Discard the worker's live stream FIRST (a session may be destroyed
      // mid-utterance, e.g. on disconnect or replace), then drop the handler.
      this._service.streamReset(this.id);
      this._service.unregisterStream(this.id);
      this._streamRegistered = false;
    }
  }

  /** Transcribe the buffered audio. Resolves to whether it emitted a final, so
   *  the turn end above knows whether it still owes the client one. */
  async _transcribeBuffer() {
    if (this._audioChunks.length === 0) return false;
    if (this._inFlight) {
      // A transcription is already running on the shared Python worker. Skip
      // this flush; the audio stays buffered (capped by feedAudio's ceiling).
      // feedAudio's next auto-flush picks it up, and flush() awaits
      // _inFlightDone then retries so a stop-under-load never drops it. This
      // caps STT concurrency at 1 per session and stops the unbounded
      // fan-out that froze the shared worker.
      return false;
    }
    this._inFlight = true;

    const fullBuffer = Buffer.concat(this._audioChunks);
    const numSamples = this._totalSamples;
    this._audioChunks = [];
    this._totalSamples = 0;

    this._inFlightDone = (async () => {
      try {
        const result = await this._service.transcribe(fullBuffer, numSamples, this._language);
        const text = (result.text || '').trim();
        if (!text) return false;
        this._emitFinal(text);
        return true;
      } catch (err) {
        console.error('[STT Streaming] Transcription error:', err.message);
        this._reportError(err.message);
        return false;
      } finally {
        this._inFlight = false;
      }
    })();

    return await this._inFlightDone;
  }
}

/**
 * Check if server-side STT is available: probe for Python + transcribe.cpp,
 * the only STT engine. onnx-asr and faster-whisper were removed in Phase 1.
 * @returns {Promise<boolean>}
 */
export async function isSTTAvailable() {
  let pythonBin;
  try {
    pythonBin = await findPythonBinary();
  } catch {
    return false;
  }

  return new Promise((resolve) => {
    const proc = spawn(pythonBin, ['-c', 'import transcribe_cpp; print("ok")'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8000,
      windowsHide: true,
    });

    let output = '';
    proc.stdout.on('data', (data) => { output += data.toString(); });
    proc.on('close', (code) => {
      resolve(code === 0 && output.trim() === 'ok');
    });
    proc.on('error', () => {
      resolve(false);
    });
  });
}
