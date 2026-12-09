/**
 * Smart Turn (end-of-turn) service -- the Node side of turn-worker.py.
 *
 * Answers "does this utterance sound finished?" so endpointing waits through a
 * thinking pause instead of cutting the user off after a fixed silence. It runs
 * SERVER-SIDE because the server already has the audio, and because in-browser
 * inference is fragile on mobile WebKit.
 *
 * Two constraints below are MEASURED, not stylistic (see
 * spikes/unified-stt and docs/plans/2026-07-24-voice-architecture-cleanup.md):
 *
 *  1. It must be its OWN process. Sharing a process with streaming STT inflates
 *     feature extraction from ~30 ms to ~2200 ms: onnxruntime releases the GIL
 *     for the whole Run(), but the numpy feature pipeline re-acquires it
 *     constantly and loses to the STT worker thread. A thread pool cannot fix
 *     this; a process can.
 *  2. Its child must run SINGLE-THREADED BLAS. Otherwise numpy's threaded
 *     matmul oversubscribes the cores transcribe.cpp's ggml workers already
 *     hold (261 ms -> 6 ms once pinned).
 *
 * End-to-end round trip with both applied, measured over a real socket: ~33 ms.
 *
 * Failure policy: a missing model fails LOUD at start() -- endpointing silently
 * degrading to a fixed timer is worse than a clear boot error. A failed
 * inference rejects, and the caller answers "not complete" so the client's
 * max-wait cap still ends the turn (a hung turn is worse than a late one).
 */
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WORKER_SCRIPT = path.join(__dirname, 'turn-worker.py');
export const SMART_TURN_MODEL_PATH = path.join(__dirname, '..', 'models', 'smart-turn-v3.2-cpu.onnx');

/** Cold model load + first graph allocation; generous, it only happens at boot. */
const WARM_TIMEOUT_MS = 120_000;
/** A warm check is ~33 ms; this is a liveness backstop, not a normal path. */
const SCORE_TIMEOUT_MS = 10_000;

export class TurnService {
  /**
   * @param {{ spawnFn?: Function, modelPath?: string, pythonBin?: string }} [opts]
   */
  constructor({ spawnFn, modelPath, pythonBin } = {}) {
    this._spawnFn = spawnFn || nodeSpawn;
    this._modelPath = modelPath || SMART_TURN_MODEL_PATH;
    this._pythonBin = pythonBin || null;
    this._proc = null;
    this._ready = false;
    this._nextId = 1;
    /** @type {Map<string, {resolve: Function, reject: Function, timer: any}>} */
    this._pending = new Map();
    this._buf = '';
  }

  get isReady() {
    return this._ready;
  }

  /**
   * Spawn the worker and wait until its model is loaded and warm.
   * @param {string} [pythonBin] resolved python binary (same one the STT worker uses)
   */
  async start(pythonBin) {
    if (this._ready) return;
    if (!fs.existsSync(this._modelPath)) {
      throw new Error(`Smart Turn model not found: ${this._modelPath}`);
    }
    const bin = pythonBin || this._pythonBin || 'python';

    this._proc = this._spawnFn(bin, ['-X', 'utf8', WORKER_SCRIPT, this._modelPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        // See constraint 2 in the module doc -- load-bearing, measured.
        OMP_NUM_THREADS: '1',
        MKL_NUM_THREADS: '1',
        OPENBLAS_NUM_THREADS: '1',
        NUMEXPR_NUM_THREADS: '1',
      },
    });

    this._proc.stdout.on('data', (chunk) => this._onStdout(chunk));
    this._proc.stderr?.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) console.error('[TurnService worker]', text);
    });
    this._proc.on('exit', (code) => this._onExit(code));
    this._proc.on('error', (err) => this._onExit(-1, err));

    await this._call({ cmd: 'warm' }, WARM_TIMEOUT_MS);
    this._ready = true;
    console.log('[TurnService] Smart Turn worker ready');
  }

  /**
   * Score how likely the utterance is finished.
   * @param {Buffer} pcm16 raw little-endian PCM16, 16 kHz mono
   * @returns {Promise<{ p: number, featMs: number, inferMs: number }>}
   */
  async score(pcm16) {
    if (!this._ready) throw new Error('TurnService not started');
    const reply = await this._call({ cmd: 'score', audio: Buffer.from(pcm16).toString('base64') },
      SCORE_TIMEOUT_MS);
    return { p: reply.p, featMs: reply.feat_ms, inferMs: reply.infer_ms };
  }

  shutdown() {
    this._ready = false;
    this._rejectAllPending('TurnService shut down');
    if (this._proc) {
      try { this._proc.kill(); } catch { /* already gone */ }
      this._proc = null;
    }
  }

  // -- internals ------------------------------------------------------------

  _call(payload, timeoutMs) {
    const id = String(this._nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`Smart Turn worker did not answer within ${timeoutMs}ms`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._proc.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  _onStdout(chunk) {
    this._buf += String(chunk);
    let idx;
    while ((idx = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, idx).trim();
      this._buf = this._buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        console.error('[TurnService] non-JSON from worker:', line.slice(0, 200));
        continue;
      }
      const call = this._pending.get(String(msg.id));
      if (!call) continue;
      this._pending.delete(String(msg.id));
      clearTimeout(call.timer);
      if (msg.error) call.reject(new Error(msg.error));
      else call.resolve(msg);
    }
  }

  _onExit(code, err) {
    this._ready = false;
    const reason = err ? err.message : `worker exited (code ${code})`;
    this._rejectAllPending(`Smart Turn ${reason}`);
  }

  /**
   * Fail every in-flight call. Both shutdown and an unexpected worker exit land
   * here -- a pending score must never be left hanging, or the caller's turn
   * never ends. (reject() on a settled promise is a no-op, so no guard needed.)
   * @param {string} reason
   */
  _rejectAllPending(reason) {
    for (const call of this._pending.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(reason));
    }
    this._pending.clear();
  }
}
