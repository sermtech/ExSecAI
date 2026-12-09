/**
 * The priority lane: live speech never waits behind background synthesis.
 * Extracted from TTSService (2026-10-30) so every speech engine uses this one
 * rule; layer L2, imports only the port.
 *
 * WHY. An engine is a serial FIFO (a kokoro worker's `workerBusy`; pocket's
 * server answers one request at a time, measured 2026-10-30), so anything sent
 * to it stands in front of every later call. On 2026-10-08 a voice save sent a
 * 258-file cue render straight to the one kokoro worker: each reply sentence
 * queued behind every cue (the audible pause), and the 30 s watchdog, which
 * counts queue time, SIGKILLed two live calls. Background jobs therefore wait
 * HERE, in the parent, and go to the engine one at a time and only while no live
 * call is in flight or waiting for the engine -- so a live call waits behind at
 * most the ONE background synthesis already on it.
 */
import { abortError } from '../contract.js';

export class PriorityLane {
  /**
   * @param {(text: string, opts: object, signal?: AbortSignal) => Promise<any>} runBackground
   *   sends one background job to the engine
   */
  constructor(runBackground) {
    this._runBackground = runBackground;
    /** @type {Array<{ text: string, opts: object, signal?: AbortSignal, onAbort: () => void, resolve: (r: any) => void, reject: (e: Error) => void }>} */
    this._queue = [];
    /** True while one background job is on the engine (or acquiring it). */
    this._running = false;
    /** Live calls in flight or waiting for the engine. */
    this._liveInFlight = 0;
  }

  /**
   * Run one live call. Counted from BEFORE the engine is acquired: a live call
   * waiting for a respawned worker's cold load is still a live call, and a
   * background job sent in that window would land in front of it.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async runLive(fn) {
    this._liveInFlight++;
    try {
      return await fn();
    } finally {
      this._liveInFlight--;
      this._pump();
    }
  }

  /**
   * A whole stream counts as ONE live call, from its first chunk request until
   * the consumer is done (or breaks out), so no background job is sent between
   * its pieces and queued in front of the rest of the reply.
   * @template T
   * @param {() => AsyncIterable<T>} make
   * @returns {AsyncGenerator<T>}
   */
  async *runLiveStream(make) {
    this._liveInFlight++;
    try {
      yield* make();
    } finally {
      this._liveInFlight--;
      this._pump();
    }
  }

  /**
   * Queue a background job. Aborted while still queued, it is dropped here, so a
   * superseded cue render never costs the engine a single synthesis.
   * @param {string} text
   * @param {object} opts
   * @param {AbortSignal} [signal]
   */
  enqueueBackground(text, opts, signal) {
    return new Promise((resolve, reject) => {
      const job = { text, opts, signal, resolve, reject, onAbort: () => {} };
      job.onAbort = () => {
        const i = this._queue.indexOf(job);
        if (i === -1) return;
        this._queue.splice(i, 1);
        reject(abortError('TTS background synthesis aborted before dispatch'));
      };
      signal?.addEventListener('abort', job.onAbort, { once: true });
      this._queue.push(job);
      this._pump();
    });
  }

  /**
   * Reject every queued job (the engine they were waiting for is gone); a job
   * already on the engine is the engine's to fail.
   * @param {string} reason
   */
  drop(reason) {
    for (const job of this._queue.splice(0)) {
      job.signal?.removeEventListener('abort', job.onAbort);
      job.reject(new Error(reason));
    }
  }

  /**
   * Send the next background job, if the lane is free: none already running and
   * no live call in flight. Called on enqueue, when a background job settles, and
   * when a live call ends. Synchronous up to the engine send, so a live call
   * arriving right after cannot be overtaken by a second job.
   */
  _pump() {
    if (this._running || this._liveInFlight > 0) return;
    const job = this._queue.shift();
    if (!job) return;
    job.signal?.removeEventListener('abort', job.onAbort);
    this._running = true;
    // An engine failure under this job rejects it like any call; the lane then
    // moves on to the next job.
    this._runBackground(job.text, job.opts, job.signal)
      .then(job.resolve, job.reject)
      .finally(() => {
        this._running = false;
        this._pump();
      });
  }
}
