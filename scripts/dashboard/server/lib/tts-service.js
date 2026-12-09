/**
 * Server-side Text-to-Speech service (pool manager).
 *
 * This module used to run kokoro-js directly on the Node main thread, which
 * starved the event loop (LLM streaming, WebSocket I/O, routes, scheduler)
 * during synthesis. It now owns a pool of child_process workers that each
 * hold their own kokoro instance. The public API is preserved so existing
 * call sites (chat.js, live-assist-handler.js, tts.js REST, telegram.js) work
 * unchanged.
 *
 * Why child_process and not worker_threads: kokoro's ONNX runs in a native
 * addon. When the watchdog must kill a worker hung inside native generate(),
 * terminating a worker_thread mid-native-call crashes the entire Node process
 * (Windows 0xC0000409). A child_process is SIGKILLed cleanly by the OS, so a
 * hung synthesis costs one dropped message instead of the whole dashboard.
 *
 * Pool size: max(1, min(2, floor(cpuCount / 4))), overridable via env
 * `TTS_WORKER_POOL_SIZE` or via CONFIG/advanced-settings.json key
 * `tts_worker_pool_size` (applied by the caller of start()). Each child's ONNX
 * thread budget is set via `TTS_ONNX_THREADS` (see _ttsThreads).
 */

import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyHighQos } from './win-qos.js';
import { armLiveDeadline } from './tts/policies/live-deadline.js';
import { abortError, TtsError } from './tts/contract.js';
import { PriorityLane } from './tts/policies/priority-lane.js';
import { IdleRelease } from './tts/policies/idle-release.js';
import { ttsThreadBudget } from './tts/policies/thread-budget.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_PATH = path.join(__dirname, 'tts-worker.js');

/**
 * Respawn circuit breaker (F12). If a worker slot's child crashes and gets
 * respawned more than MAX_WORKER_RESPAWNS times within RESPAWN_WINDOW_MS, the
 * runtime is presumed persistently broken (e.g. a bad ONNX/kokoro binding)
 * rather than a one-off crash. Without a breaker the pool would kill-respawn
 * that slot forever, reloading an ~80MB model every cycle, pinning CPU and
 * never surfacing the failure. Once tripped, the slot is marked dead and
 * excluded from routing instead of being respawned again.
 */
const MAX_WORKER_RESPAWNS = 3;
const RESPAWN_WINDOW_MS = 60_000;

/**
 * Cold-start timeout for a `start` call (model load + ONNX warm-up), kept
 * SEPARATE from the 30s per-synthesis watchdog. A first-boot kokoro load can
 * take far longer than a warm synthesis on a slow/contended machine; reusing
 * the 30s synth watchdog for it would SIGKILL a worker that is merely loading,
 * which then respawns into another cold load and, after MAX_WORKER_RESPAWNS,
 * trips the circuit breaker mid-answer and silences the rest of the reply. A
 * generous start budget breaks that cascade.
 */
const START_TIMEOUT_MS = 180_000;

/**
 * How long a worker may go without answering a synthesis before it is presumed
 * hung inside native generate() and killed. Kept on the instance
 * (`_synthTimeoutMs`) so a test can shorten it.
 */
const SYNTH_TIMEOUT_MS = 30_000;

/**
 * Valid kokoro/onnx dtypes. fp32 is the default: measured ~6x faster and ~140x
 * less jittery than q8 on x86 CPU (int8 kernels are poorly optimized), which
 * fixes both the latency and the run-to-run non-determinism. q8 remains
 * selectable but is not recommended on this hardware.
 */
const VALID_TTS_DTYPES = ['fp32', 'fp16', 'q8', 'q4', 'q4f16'];
const DEFAULT_TTS_DTYPE = 'fp32';

/**
 * synthesize() priorities. 'live' (the default) is a reply someone is waiting
 * to hear; 'background' is work nobody is listening to yet (cue renders).
 */
const TTS_PRIORITIES = ['live', 'background'];

/**
 * @typedef {Object} SynthesizeResult
 * @property {Buffer} audio - WAV audio buffer
 * @property {number} sampleRate
 * @property {number} duration_ms
 */

/**
 * @typedef {Object} StreamChunk
 * @property {Buffer} audio - raw PCM16 LE bytes
 * @property {number} sampleRate
 * @property {number} sentenceIndex
 * @property {string} text
 * @property {boolean} isFinal
 */

/**
 * @typedef {Object} WorkerEntry
 * @property {import('node:child_process').ChildProcess} worker
 * @property {Map<number, PendingCall>} pending
 * @property {number} pendingCount
 * @property {boolean} started
 * @property {boolean} [dead] - true once the respawn circuit breaker has tripped for this slot
 * @property {boolean} [dying] - SIGKILLed by a watchdog, exit not yet seen; never sent work
 * @property {Promise<WorkerEntry|null>} [replaced] - settles with the replacement (null = none coming)
 * @property {(replacement: WorkerEntry|null) => void} [resolveReplaced]
 * @property {Promise<any>} [startPromise] - this worker's 'start' call; awaited before sending it work
 */

/**
 * @typedef {Object} PendingCall
 * @property {(msg: any) => void} resolve
 * @property {(err: Error) => void} reject
 * @property {((msg: any) => void) | null} onChunk
 * @property {(() => void) | null} onEnd
 */

export class TTSService {
  /**
   * @param {{ isAllowed?: () => boolean, idleMs?: number }} [opts]
   *   `isAllowed` is INJECTED rather than read here: the answer lives in
   *   CONFIG/voice.json (`output.enabled`), and importing config into this
   *   module would make the pool untestable without a data root. Absent = always
   *   allowed, so every pre-existing `new TTSService()` keeps its behaviour.
   *   `idleMs` is the quiet period after which the pool is released; 0 (the
   *   default) means the pool stays warm forever, as it always has.
   *   `applyQos(pid)` opts a forked kokoro child out of Windows power
   *   throttling (win-qos.js); injectable so tests need no real child.
   */
  constructor({ isAllowed = () => true, idleMs = 0, applyQos = applyHighQos } = {}) {
    /** @type {(pid: number) => Promise<boolean>} */
    this._applyQos = applyQos;
    /** @type {() => boolean} */
    this._isAllowed = isAllowed;
    /** Releases a pool nobody has used for `idleMs` (0 = never). */
    this._idle = new IdleRelease(idleMs, (reason) => this.release(reason));
    /**
     * Bumped by every release(). A cold start can take tens of seconds, so a
     * start in flight must be able to tell that the pool it is warming has been
     * dropped underneath it (see the guard in _doStart).
     */
    this._generation = 0;
    this._ready = false;
    /** @type {Promise<void>|null} In-flight start() promise so concurrent callers coalesce. */
    this._startingPromise = null;
    /** @type {string} */
    this._voice = 'af_heart';
    /** @type {string} Resolved kokoro dtype for every worker start (set in _doStart). */
    this._dtype = DEFAULT_TTS_DTYPE;
    /** @type {string[]} */
    this._voiceList = [];
    /** @type {WorkerEntry[]} */
    this._workers = [];
    /** Next correlation id for worker messages. */
    this._nextId = 1;
    /** Resolved pool size. */
    this._poolSize = 0;
    this._shutdown = false;
    /** @type {number[][]} Per-slot respawn timestamps (ms) for the circuit breaker. */
    this._respawnTimestamps = [];
    /** @type {Set<number>} Slots whose respawn circuit breaker has tripped. */
    this._deadSlots = new Set();
    /** Per-call hang budget for synthesize/synthesizeStream (see SYNTH_TIMEOUT_MS). */
    this._synthTimeoutMs = SYNTH_TIMEOUT_MS;
    /**
     * The priority lane (tts/policies/priority-lane.js): live calls never wait
     * behind background (cue) renders; background jobs go to a worker one at a
     * time and only while no live call is in flight.
     */
    this._lane = new PriorityLane((text, opts, signal) => this._synthesizeOnWorker(text, opts, signal));
  }

  /** @returns {boolean} */
  get isReady() {
    return this._ready;
  }

  /** @returns {boolean} Whether Voice settings currently allow TTS (start() refuses otherwise). */
  get isAllowed() {
    return this._isAllowed();
  }

  /** @returns {string} */
  get currentVoice() {
    return this._voice;
  }

  /**
   * Compute pool size: env override > default formula.
   * @param {number|undefined} override
   * @returns {number}
   */
  _resolvePoolSize(override) {
    if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
      return Math.min(8, Math.floor(override));
    }
    if (process.env.TTS_WORKER_POOL_SIZE) {
      const n = parseInt(process.env.TTS_WORKER_POOL_SIZE, 10);
      if (Number.isFinite(n) && n >= 1) return Math.min(8, n);
    }
    // Default to ONE persistent warm worker. On a CPU box shared with the LLM
    // stream + STT + embedding workers, a pool of 2 only doubles onnxruntime
    // thread pressure and buys nothing (kokoro serializes per worker anyway);
    // the single-warm-worker + FIFO pattern is what deterministic local TTS
    // servers use. A user can still opt into >1 via TTS_WORKER_POOL_SIZE or the
    // tts_worker_pool_size advanced setting (the override paths above).
    return 1;
  }

  /**
   * Resolve the kokoro dtype: explicit override > TTS_DTYPE env > fp32 default.
   * Unlike pool size / thread count (which only clamp), an invalid dtype must
   * throw -- a bad value reaching onnxruntime produces a cryptic native error.
   * @param {string|undefined} override
   * @returns {string}
   */
  _resolveDtype(override) {
    if (override !== undefined) {
      if (!VALID_TTS_DTYPES.includes(override)) {
        throw new Error(`Invalid tts_dtype: ${override} (expected one of ${VALID_TTS_DTYPES.join(', ')})`);
      }
      return override;
    }
    if (process.env.TTS_DTYPE !== undefined) {
      if (!VALID_TTS_DTYPES.includes(process.env.TTS_DTYPE)) {
        throw new Error(`Invalid TTS_DTYPE env: ${process.env.TTS_DTYPE} (expected one of ${VALID_TTS_DTYPES.join(', ')})`);
      }
      return process.env.TTS_DTYPE;
    }
    return DEFAULT_TTS_DTYPE;
  }

  /**
   * ONNX intra/inter-op thread budget for each kokoro child process, exported via
   * the child's OMP_NUM_THREADS (the shared budget: tts/policies/thread-budget.js).
   * @returns {number}
   */
  _ttsThreads() {
    return ttsThreadBudget();
  }

  /**
   * fork() options for a kokoro child. `serialization: 'advanced'` makes the IPC
   * channel use v8 structured clone so audio Buffers cross efficiently (the
   * default 'json' mode would balloon a Buffer into a {type,data:[...]} array).
   * @returns {import('node:child_process').ForkOptions}
   */
  _forkOptions() {
    return {
      serialization: 'advanced',
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, OMP_NUM_THREADS: String(this._ttsThreads()) },
    };
  }

  /**
   * Start the pool: spawn workers, pre-warm the first one, return.
   * Other workers finish their start() in the background.
   *
   * Concurrent callers coalesce on the same in-flight promise so multiple
   * WebSocket connections arriving during warmup all wait for one start.
   *
   * @param {string} [voiceId]
   * @param {{ poolSize?: number, dtype?: string }} [opts]
   * @returns {Promise<void>}
   */
  start(voiceId, opts = {}) {
    if (this._ready) return Promise.resolve();
    if (this._startingPromise) return this._startingPromise;
    this._startingPromise = this._doStart(voiceId, opts).finally(() => {
      this._startingPromise = null;
    });
    return this._startingPromise;
  }

  /**
   * @param {string|undefined} voiceId
   * @param {{ poolSize?: number, dtype?: string }} opts
   * @returns {Promise<void>}
   */
  async _doStart(voiceId, opts) {
    // Refuse BEFORE the try: a gate that fired after the fork loop would pay the
    // ~723MB a warm kokoro worker costs and then tear it down again. Every
    // existing caller already handles a rejected start().
    if (!this._isAllowed()) throw new TtsError('ENGINE_DISABLED', 'TTS is disabled in Voice settings');
    // shutdown() is TERMINAL and this makes that true. It matters now that
    // `tts_speak` starts a cold pool by itself: the dashboard's shutdown sequence
    // kills this service several seconds before it stops accepting sockets, so a
    // late message could otherwise fork a kokoro child with a 180s start budget
    // into a process that is about to exit -- and a fork()ed child on Windows
    // outlives its parent, orphaning the exact 723MB this service exists to free.
    if (this._shutdown) throw new Error('TTS service is shut down');
    const gen = this._generation;
    try {
      const poolSize = this._resolvePoolSize(opts.poolSize);
      this._poolSize = poolSize;
      // Resolve dtype + intra-op thread budget once and deliver them to every
      // worker on its 'start' message (the worker fails fast without them).
      this._dtype = this._resolveDtype(opts.dtype);
      const threads = this._ttsThreads();
      console.log(`[TTS] Spawning kokoro worker pool (size=${poolSize}, dtype=${this._dtype}, threads=${threads})...`);

      for (let i = 0; i < poolSize; i++) {
        this._workers.push(this._spawnWorker(i));
      }

      // Pre-warm the first worker synchronously so start() resolves with a
      // known-good voice list and a warm ONNX session.
      const first = this._workers[0];
      const firstStart = await this._callOnce(first, { type: 'start', voice: voiceId, dtype: this._dtype, threads }, START_TIMEOUT_MS);
      if (firstStart.voice) this._voice = firstStart.voice;
      this._voiceList = firstStart.voices || [];
      first.started = true;

      // Kick the rest off in the background so the service is usable as soon as worker[0] is ready.
      for (let i = 1; i < this._workers.length; i++) {
        const w = this._workers[i];
        w.startPromise = this._callOnce(w, { type: 'start', voice: this._voice, dtype: this._dtype, threads }, START_TIMEOUT_MS);
        w.startPromise
          .then(() => { w.started = true; })
          .catch((err) => {
            console.error(`[TTS] Worker ${i} start failed:`, err.message);
          });
      }

      if (gen !== this._generation) {
        // release() ran while this cold load was in flight -- the user toggled
        // TTS off, or the idle timer fired. The workers this call spawned are
        // already dead (release tore them down), so flipping _ready would leave
        // a service claiming to be ready over an empty pool.
        //
        // THROW rather than return quietly: every caller reads a resolved
        // start() as "the pool is ready" and goes straight on to use it. The
        // REST voices route would answer 200 with a stale list, and a chat
        // surface would report the failure as a synthesis error two attempts
        // later instead of naming what happened. It falls into the ordinary
        // rollback below, whose teardown is a no-op here because release()
        // already emptied the pool.
        throw new Error('TTS start superseded by a release');
      }

      this._ready = true;
      // Arm the idle clock HERE as well as on each request. Every chat surface
      // sends tts_start the moment it connects, so opening a tab warms a pool
      // that may never be asked to say anything; without this the common case
      // (auto-play off, nobody presses play) would hold the model resident for
      // the life of the process, which is precisely what idleMs exists to stop.
      this._idle.arm();
      console.log(`[TTS] Pool ready: ${this._voiceList.length} voices, default=${this._voice}`);
    } catch (err) {
      // Roll back: shut down any half-started workers so a retry gets a clean slate.
      this._tearDownWorkers();
      const msg = err && err.message ? err.message : String(err);
      const isBindingError = msg.includes('cannot run %1') || msg.includes('not a valid Win32');
      const finalMsg = isBindingError
        ? `ONNX native binding failed to load. Try: npm rebuild onnxruntime-node -- Original: ${msg}`
        : msg;
      console.error('[TTS] Failed to start pool:', finalMsg);
      throw new Error(finalMsg);
    }
  }

  /** @returns {string[]} */
  listVoices() {
    return this._voiceList;
  }

  /**
   * One-shot synthesis.
   *
   * `priority` 'live' (default) goes to a worker at once; 'background' waits in
   * the parent-side lane (see `_lane`) behind every live call. An
   * unknown priority throws rather than silently picking one: a cue render
   * mislabelled live is exactly the 2026-10-08 stall.
   *
   * `signal`: aborted before dispatch rejects with an AbortError and nothing is
   * sent to a worker; aborted after dispatch, the synthesis is let finish (the
   * worker has no cancel for a one-shot) and its result is discarded with an
   * AbortError.
   *
   * @param {string} text
   * @param {{ voice?: string, speed?: number, priority?: 'live' | 'background', signal?: AbortSignal }} [options]
   * @returns {Promise<SynthesizeResult>}
   */
  async synthesize(text, { voice, speed, priority = 'live', signal } = {}) {
    if (!TTS_PRIORITIES.includes(priority)) {
      throw new Error(`Invalid TTS priority: ${priority} (expected one of ${TTS_PRIORITIES.join(', ')})`);
    }
    if (!this._ready) throw new Error('TTS service not ready');
    if (signal?.aborted) throw abortError('TTS synthesis aborted before dispatch');
    if (priority === 'background') return this._lane.enqueueBackground(text, { voice, speed }, signal);
    return this._lane.runLive(() => this._synthesizeOnWorker(text, { voice, speed }, signal));
  }

  /**
   * @param {string} text
   * @param {{ voice?: string, speed?: number }} opts
   * @param {AbortSignal} [signal]
   * @returns {Promise<SynthesizeResult>}
   */
  async _synthesizeOnWorker(text, { voice, speed }, signal) {
    let entry = this._acquireWorker();
    if (entry instanceof Promise) entry = await entry;
    const reply = await this._callOnce(entry, {
      type: 'synthesize',
      text,
      opts: { voice: voice || this._voice, speed },
    });
    if (signal?.aborted) throw abortError('TTS synthesis aborted; result discarded');
    return {
      audio: Buffer.from(reply.audio),
      sampleRate: reply.sampleRate,
      duration_ms: reply.duration_ms,
    };
  }

  /**
   * Stream synthesis sentence by sentence. Always live priority.
   * Yields StreamChunk objects matching the pre-pool contract.
   *
   * The whole stream counts as ONE live call, from before its worker is
   * acquired until the consumer is done (or breaks out), so no background job
   * is sent between its sentences and queued in front of the rest of the reply.
   *
   * @param {string} text
   * @param {{ voice?: string, speed?: number }} [options]
   * @returns {AsyncGenerator<StreamChunk>}
   */
  async *synthesizeStream(text, options = {}) {
    if (!this._ready) throw new Error('TTS service not ready');
    yield* this._lane.runLiveStream(() => this._streamOnWorker(text, options));
  }

  /**
   * @param {string} text
   * @param {{ voice?: string, speed?: number }} options
   * @returns {AsyncGenerator<StreamChunk>}
   */
  async *_streamOnWorker(text, { voice, speed }) {
    let entry = this._acquireWorker();
    if (entry instanceof Promise) entry = await entry;
    const id = this._nextId++;
    entry.pendingCount++;

    /** @type {Array<{ done: boolean, value?: any }>} */
    const queue = [];
    /** @type {Array<{ resolve: (v: any) => void, reject: (e: Error) => void }>} */
    const waiters = [];
    let ended = false;
    /** @type {Error | null} */
    let streamError = null;

    const push = (item) => {
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(item);
      else queue.push(item);
    };

    entry.pending.set(id, {
      resolve: () => { /* stream uses onChunk/onEnd */ },
      reject: (err) => {
        streamError = err;
        // Wake every waiter so none hang.
        while (waiters.length > 0) {
          const w = waiters.shift();
          w.reject(err);
        }
      },
      onChunk: (msg) => push({ done: false, value: msg }),
      onEnd: () => {
        ended = true;
        push({ done: true });
      },
    });

    entry.worker.send({
      type: 'synthesizeStream',
      id,
      text,
      opts: { voice: voice || this._voice, speed },
    });

    try {
      while (true) {
        if (streamError) throw streamError;
        let item;
        if (queue.length > 0) {
          item = queue.shift();
        } else if (ended) {
          break;
        } else {
          // Race the chunk waiter against a watchdog. If no chunk or streamEnd
          // arrives within the timeout the kokoro ONNX session is hung. Terminate
          // the worker so _handleWorkerExit respawns it, then reject so the caller's
          // for-await loop receives a thrown error and chat.js can emit tts_error.
          item = await new Promise((resolve, reject) => {
            const budgetMs = this._synthTimeoutMs;
            const disarm = armLiveDeadline(budgetMs, () => {
              console.error(`[TTS] Synthesis timeout: no chunk in ${budgetMs / 1000}s, killing hung worker`);
              // SIGKILL a child_process stuck in a native ONNX generate(): the OS
              // reaps it without touching the parent (a worker_thread terminate()
              // here would crash the whole dashboard). _handleWorkerExit respawns.
              this._killHung(entry);
              reject(new TtsError('ENGINE_HUNG', `TTS synthesis timeout: kokoro worker unresponsive after ${budgetMs / 1000}s`));
            });
            waiters.push({
              resolve: (v) => { disarm(); resolve(v); },
              reject: (e) => { disarm(); reject(e); },
            });
          });
        }
        if (item.done) break;
        const msg = item.value;
        // Re-arm per chunk: a long answer must not be released out from under
        // itself mid-sentence just because it started before the idle deadline.
        this._idle.arm();
        yield {
          audio: Buffer.from(msg.audio),
          sampleRate: msg.sampleRate,
          sentenceIndex: msg.sentenceIndex,
          text: msg.text,
          isFinal: !!msg.isFinal,
        };
      }
    } finally {
      // Drop the pending entry so the worker doesn't leak reference counts.
      if (entry.pending.has(id)) {
        entry.pending.delete(id);
        entry.pendingCount = Math.max(0, entry.pendingCount - 1);
      }
      // If the consumer broke out mid-stream, TELL the worker. Until 2026-07-26
      // this only stopped forwarding and let the worker synthesize the whole
      // abandoned answer, which is what killed the voice after two or three
      // barge-ins: with the pool at its default of one worker the next answer
      // queued behind the orphan until the 30s no-chunk watchdog SIGKILLed the
      // worker, and the retry had nowhere healthy to land. The worker honours
      // this between sentences (lib/tts-sentence-stream.js).
      //
      // Not sent when the stream ended on its own, and not sent when it failed
      // or the watchdog killed the worker: then the worker is already gone,
      // which is also why the send is guarded -- an abort must never be the
      // thing that throws.
      if (!ended && !streamError && !entry.dying) {
        try {
          entry.worker.send({ type: 'abort', id });
        } catch { /* the worker died; nothing left to cancel */ }
      }
    }
  }

  /**
   * Drop the worker pool WITHOUT ending the service.
   *
   * This exists separately from shutdown() because `_shutdown` is permanent: it
   * is what stops _handleWorkerExit from respawning, so a pool started after a
   * shutdown() would never replace a crashed worker. An idle unload, and a
   * settings toggle, must both be able to start a working pool later -- hence a
   * teardown that leaves that flag alone. shutdown() delegates here so there is
   * exactly ONE teardown path.
   *
   * @param {string} reason
   */
  release(reason) {
    // Queued background work belongs to the pool being dropped; a job already
    // on a worker is rejected by the teardown below.
    this._lane.drop(`TTS pool released (${reason})`);
    if (this._workers.length === 0 && !this._ready) return;
    this._idle.cancel();
    this._tearDownWorkers();
    this._ready = false;
    // Tell any start still in flight that the pool it is warming is gone.
    this._generation++;
    console.log(`[TTS] Pool released (${reason})`);
  }

  /** Shut down all workers and release resources. Terminal: no restart after this. */
  shutdown() {
    this._shutdown = true;
    this.release('shutdown');
    this._voiceList = [];
    console.log('[TTS] Service shut down');
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  _tearDownWorkers() {
    for (const entry of this._workers) {
      try {
        entry.worker.removeAllListeners();
        entry.worker.kill('SIGKILL');
      } catch { /* ignore */ }
      // Reject any in-flight calls so callers see an error instead of hanging.
      for (const pending of entry.pending.values()) {
        try { pending.reject(new Error('TTS worker terminated')); } catch { /* ignore */ }
      }
      entry.pending.clear();
      entry.pendingCount = 0;
      // Listeners are gone, so this entry's exit will never be seen: anyone
      // waiting for its replacement must hear now that none is coming.
      entry.resolveReplaced?.(null);
    }
    this._workers = [];
    // Clean slate for a retry: the circuit breaker's history belongs to the
    // old pool instance, not the fresh one about to be spawned.
    this._respawnTimestamps = [];
    this._deadSlots = new Set();
  }

  /**
   * Opt a freshly forked child out of power throttling (E-core demotion), on
   * the first start AND every respawn since both go through _spawnWorker.
   * Fire-and-forget: a performance setting must never fail or delay a spawn,
   * but a failure is logged loudly.
   * @param {import('node:child_process').ChildProcess} worker
   */
  _applyWorkerQos(worker) {
    const pid = worker.pid;
    if (typeof pid !== 'number') return;
    Promise.resolve()
      .then(() => this._applyQos(pid))
      .then((applied) => {
        if (applied) console.log(`[TTS] worker ${pid} high QoS (power throttling off)`);
      })
      .catch((err) => console.error(`[TTS] worker ${pid} high QoS FAILED, synthesis may be throttled to E-cores: ${err.message}`));
  }

  /**
   * @param {number} index
   * @returns {WorkerEntry}
   */
  _spawnWorker(index) {
    const worker = fork(WORKER_PATH, [], this._forkOptions());
    this._applyWorkerQos(worker);
    /** @type {WorkerEntry} */
    const entry = {
      worker,
      pending: new Map(),
      pendingCount: 0,
      started: false,
    };
    worker.on('message', (msg) => this._handleWorkerMessage(entry, msg));
    worker.on('error', (err) => this._handleWorkerError(entry, index, /** @type {Error} */ (err)));
    worker.on('exit', (code, signal) => this._handleWorkerExit(entry, index, code, signal));
    return entry;
  }

  /**
   * @param {WorkerEntry} entry
   * @param {any} msg
   */
  _handleWorkerMessage(entry, msg) {
    if (!msg || typeof msg.id !== 'number') return;
    const call = entry.pending.get(msg.id);
    if (!call) return;

    if (msg.type === 'chunk') {
      if (call.onChunk) call.onChunk(msg);
      return;
    }
    if (msg.type === 'streamEnd') {
      entry.pending.delete(msg.id);
      entry.pendingCount = Math.max(0, entry.pendingCount - 1);
      if (call.onEnd) call.onEnd();
      return;
    }
    if (msg.type === 'error') {
      entry.pending.delete(msg.id);
      entry.pendingCount = Math.max(0, entry.pendingCount - 1);
      call.reject(new Error(msg.message || 'Worker error'));
      return;
    }
    // One-shot replies: 'result', 'started', 'voices', 'aborted'.
    entry.pending.delete(msg.id);
    entry.pendingCount = Math.max(0, entry.pendingCount - 1);
    call.resolve(msg);
  }

  /**
   * @param {WorkerEntry} entry
   * @param {number} index
   * @param {Error} err
   */
  _handleWorkerError(entry, index, err) {
    console.error(`[TTS] Worker ${index} error:`, err && err.message);
    // All pending calls on this worker are toast.
    for (const call of entry.pending.values()) {
      try { call.reject(new Error(`TTS worker ${index} error: ${err && err.message}`)); } catch { /* ignore */ }
    }
    entry.pending.clear();
    entry.pendingCount = 0;
  }

  /**
   * @param {WorkerEntry} entry
   * @param {number} index
   * @param {number|null} code
   * @param {string|null} [signal]
   */
  _handleWorkerExit(entry, index, code, signal) {
    console.warn(`[TTS] Worker ${index} exited (code=${code} signal=${signal || 'none'})`);
    for (const call of entry.pending.values()) {
      try { call.reject(new Error(`TTS worker ${index} exited (code ${code})`)); } catch { /* ignore */ }
    }
    entry.pending.clear();
    entry.pendingCount = 0;
    // Replace the crashed worker in-place so the pool size stays stable.
    const replacement = this._replaceExited(entry);
    // A caller routed here while the worker was dying is waiting for whatever
    // takes its slot -- or to hear that nothing will.
    entry.resolveReplaced?.(replacement);
  }

  /**
   * @param {WorkerEntry} entry
   * @returns {WorkerEntry|null} the replacement, or null when none is spawned
   */
  _replaceExited(entry) {
    if (this._shutdown) return null;
    const slot = this._workers.indexOf(entry);
    if (slot === -1) return null;

    if (this._deadSlots.has(slot)) {
      // Breaker already tripped for this slot: never respawn again.
      entry.dead = true;
      return null;
    }

    // Circuit breaker bookkeeping: count this crash against the slot's
    // rolling respawn window before deciding whether to respawn again.
    const now = Date.now();
    const recent = (this._respawnTimestamps[slot] || []).filter((t) => now - t < RESPAWN_WINDOW_MS);
    recent.push(now);
    this._respawnTimestamps[slot] = recent;

    if (recent.length > MAX_WORKER_RESPAWNS) {
      this._deadSlots.add(slot);
      entry.dead = true;
      const msg = `TTS worker slot ${slot} crashed ${recent.length} times within ${RESPAWN_WINDOW_MS}ms; ` +
        `circuit breaker tripped, respawning stopped (persistently broken TTS runtime).`;
      console.error(`[TTS] ${msg}`);
      return null;
    }

    const replacement = this._spawnWorker(slot);
    this._workers[slot] = replacement;
    // Restart it so the replacement is warm. Carry the same dtype + thread
    // budget the pool started with so a respawn never silently reverts them.
    replacement.startPromise = this._callOnce(replacement, { type: 'start', voice: this._voice, dtype: this._dtype, threads: this._ttsThreads() }, START_TIMEOUT_MS);
    replacement.startPromise
      .then(() => { replacement.started = true; console.log(`[TTS] Worker ${slot} respawned`); })
      .catch((startErr) => console.error(`[TTS] Worker ${slot} respawn start failed:`, startErr.message));
    return replacement;
  }

  /**
   * SIGKILL a worker a watchdog has given up on, and mark it DYING at once.
   * kill() is asynchronous: until the exit event swaps in a replacement the
   * entry still sits in its slot, and with a pool of one, routing ignored that
   * -- the chat handler's immediate retry went to the worker being killed and
   * failed as "TTS worker 0 exited (code null)" (2026-10-07).
   * @param {WorkerEntry} entry
   */
  _killHung(entry) {
    if (!entry.dying) {
      entry.dying = true;
      entry.replaced = new Promise((resolve) => { entry.resolveReplaced = resolve; });
    }
    try { entry.worker.kill('SIGKILL'); } catch { /* already dead */ }
  }

  /**
   * The worker to send the next call to, READY to take it: a dying worker is
   * swapped for its replacement, and a worker still loading its model is
   * waited on, so neither the kill nor the cold load is charged to the call's
   * hang budget.
   *
   * Returns the entry itself when it is ready, and a promise ONLY when there is
   * something to wait for. Least-busy routing reads pendingCount, which a call
   * bumps only once it is dispatched; an unconditional await let a burst of
   * calls all pick before any had dispatched, so every one landed on worker 0
   * (caught by the storm test). Callers must therefore await only a promise.
   * @returns {WorkerEntry | Promise<WorkerEntry>}
   */
  _acquireWorker() {
    const entry = this._pickWorker();
    if (entry.dying || (!entry.started && entry.startPromise)) return this._whenReady(entry);
    return entry;
  }

  /**
   * Bounded: a replacement's start has START_TIMEOUT_MS, and a teardown or a
   * tripped breaker settles the wait for a replacement with null.
   * @param {WorkerEntry} entry
   * @returns {Promise<WorkerEntry>}
   */
  async _whenReady(entry) {
    if (entry.dying) {
      const replacement = await entry.replaced;
      if (!replacement) throw new Error('TTS worker was killed and the pool did not replace it');
      entry = replacement;
    }
    if (!entry.started && entry.startPromise) await entry.startPromise;
    return entry;
  }

  /**
   * Least-busy routing. With workers capped at 1-2, the loop is trivial.
   * @returns {WorkerEntry}
   */
  _pickWorker() {
    if (this._workers.length === 0) throw new Error('TTS worker pool is empty');
    const alive = this._workers.filter((w) => !w.dead);
    if (alive.length === 0) {
      throw new Error(
        `TTS worker pool exhausted: circuit breaker tripped on all ${this._workers.length} worker(s), ` +
        `TTS is unavailable`,
      );
    }
    // A dying worker is picked only when it is all there is: _acquireWorker
    // then waits for its replacement instead of sending it anything.
    const healthy = alive.filter((w) => !w.dying);
    const candidates = healthy.length > 0 ? healthy : alive;
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      if (candidates[i].pendingCount < best.pendingCount) best = candidates[i];
    }
    // The one routing seam both synthesize() and synthesizeStream() pass
    // through, so arming the idle timer here covers every use of the pool.
    this._idle.arm();
    return best;
  }

  /**
   * Send a one-shot message to a specific worker and await its single reply.
   * Used for start/synthesize/listVoices (not for streams). A watchdog mirrors
   * synthesizeStream: if no reply arrives within timeoutMs the kokoro ONNX
   * session is presumed hung, so we terminate the worker (triggering
   * _handleWorkerExit -> respawn) and reject instead of hanging forever.
   *
   * @param {WorkerEntry} entry
   * @param {any} payload
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  _callOnce(entry, payload, timeoutMs = this._synthTimeoutMs) {
    const id = this._nextId++;
    entry.pendingCount++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const disarm = armLiveDeadline(timeoutMs, () => {
        if (settled) return;
        settled = true;
        if (entry.pending.has(id)) {
          entry.pending.delete(id);
          entry.pendingCount = Math.max(0, entry.pendingCount - 1);
        }
        console.error(`[TTS] _callOnce timeout after ${timeoutMs}ms; killing worker`);
        this._killHung(entry);
        reject(new TtsError('ENGINE_HUNG', `TTS worker unresponsive after ${timeoutMs}ms`));
      });

      // Clear pool bookkeeping idempotently on settle. In the normal flow
      // _handleWorkerMessage already deletes this id and decrements
      // pendingCount before invoking resolve/reject; the guard below makes
      // the wrappers safe whether or not that happened (delete is a no-op on
      // an already-removed id; the count is floored at 0).
      const clearPending = () => {
        if (entry.pending.has(id)) {
          entry.pending.delete(id);
          entry.pendingCount = Math.max(0, entry.pendingCount - 1);
        }
      };

      entry.pending.set(id, {
        resolve: (msg) => { if (settled) return; settled = true; disarm(); clearPending(); resolve(msg); },
        reject: (err) => { if (settled) return; settled = true; disarm(); clearPending(); reject(err); },
        onChunk: null,
        onEnd: null,
      });

      try {
        entry.worker.send({ ...payload, id });
      } catch (err) {
        if (!settled) { settled = true; disarm(); }
        entry.pending.delete(id);
        entry.pendingCount = Math.max(0, entry.pendingCount - 1);
        reject(err);
      }
    });
  }
}

/**
 * Check if kokoro-js is available (can be dynamically imported).
 * @returns {Promise<boolean>}
 */
export async function isTTSAvailable() {
  try {
    // @ts-ignore - kokoro-js is an optional dependency
    await import('kokoro-js');
    return true;
  } catch {
    return false;
  }
}
