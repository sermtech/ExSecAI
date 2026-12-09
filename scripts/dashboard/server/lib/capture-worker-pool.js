/**
 * capture-worker-pool.js -- the background transcription compute, and the tick
 * that spends it.
 *
 * SEPARATE PROCESSES, SEPARATE SILICON, AND THAT IS THE WHOLE DESIGN. The live
 * voice path (stt-service.js) answers a microphone in real time on the 1080 Ti.
 * A 60-second batch decode queued behind it in the same Python process would
 * show up to the user as Phoenix taking seconds to reply -- the GIL starvation
 * that already forced Smart Turn into its own process. So capture transcription
 * runs in its own worker(s), and by default on OTHER devices.
 *
 * The default is `both` (Intel iGPU + CPU) because it was MEASURED, not assumed
 * (spikes/capture-stt/): iGPU 2.22x realtime, CPU 2.93x, and running them
 * together is genuinely parallel at about 5.1x -- versus 2.22x for the iGPU
 * alone, which is not enough for more than two live lanes. Under concurrent live
 * streaming the 1080 Ti's feed budget moved by 0.6 percent (iGPU) and 3.5
 * percent (CPU), i.e. inside noise.
 *
 * ONE WINDOW IN FLIGHT PER WORKER. Two on the same device merely timeslice it
 * and make both slower, and an unbounded queue is how the live path starves.
 */
import { spawn } from 'child_process';
import { createInterface } from 'readline';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(__dirname, 'capture-stt-worker.py');

/** A cold model load can be slow; a decode that hangs must not be forever. */
const READY_TIMEOUT_MS = 300_000;
const WINDOW_TIMEOUT_MS = 180_000;

/**
 * The concrete workers a `capture.device` setting means.
 *
 * `gpuDevice` is NULL for the CPU backend and must be omitted from the wire, not
 * sent as 0: transcribe.cpp raises InvalidArgument for backend='cpu' with a
 * non-zero gpu_device, and the throughput spike's own documented CPU invocation
 * threw for exactly this reason before it was fixed.
 *
 * @param {'both'|'vulkan1'|'cpu'|'vulkan0'} device
 * @returns {Array<{backend: string, gpuDevice: number|null, label: string}>}
 */
export function resolveWorkerSpecs(device) {
  const igpu = { backend: 'vulkan', gpuDevice: 1, label: 'igpu' };
  const cpu = { backend: 'cpu', gpuDevice: null, label: 'cpu' };
  switch (device) {
    case 'both': return [igpu, cpu];
    case 'vulkan1': return [igpu];
    case 'cpu': return [cpu];
    // The 1080 Ti. Permitted, but it shares with Phoenix streaming and kokoro.
    case 'vulkan0': return [{ backend: 'vulkan', gpuDevice: 0, label: 'gpu' }];
    default:
      throw new Error(`unknown capture device: ${device}`);
  }
}

/** One Python worker: spawn, init, and a single window at a time. */
class Worker {
  constructor(spec, { model, spawnFn }) {
    this.spec = spec;
    this.model = model;
    this._spawnFn = spawnFn;
    this._proc = null;
    this._rl = null;
    this._ready = null;
    this._pending = new Map();
    this._counter = 0;
    this.busy = false;
  }

  async _ensureReady() {
    if (this._ready) return this._ready;
    this._ready = (async () => {
      const proc = this._spawnFn(WORKER_SCRIPT, this.spec);
      this._proc = proc;
      proc.stderr?.on('data', (d) => {
        const s = d.toString().trim();
        if (s) console.log(`[captures/${this.spec.label}]`, s);
      });
      proc.on('exit', () => {
        // Fail every window waiting on a worker that is gone, rather than
        // letting them sit until their own timeout.
        for (const [, p] of this._pending) p.reject(new Error('capture worker exited'));
        this._pending.clear();
        this._proc = null;
        this._ready = null;
      });

      this._rl = createInterface({ input: proc.stdout });
      const started = this._await((m) => m.status === 'started', READY_TIMEOUT_MS);
      this._rl.on('line', (line) => this._onLine(line));
      await started;

      this._send({
        cmd: 'init',
        model: this.model,
        backend: this.spec.backend,
        // Omitted for CPU. See resolveWorkerSpecs.
        ...(this.spec.gpuDevice === null ? {} : { gpu_device: this.spec.gpuDevice }),
      });
      const ready = await this._await((m) => m.status === 'ready' || m.error, READY_TIMEOUT_MS);
      if (ready.error) throw new Error(ready.error);
      console.log(`[captures] worker ready on ${ready.device} (${this.model})`);
    })();
    return this._ready;
  }

  _onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.warn('[captures] non-JSON from worker:', line.slice(0, 120));
      return;
    }
    if (this._initWaiter && (msg.status || msg.error) && !msg.id) {
      const w = this._initWaiter;
      this._initWaiter = null;
      w(msg);
      return;
    }
    const pending = this._pending.get(msg.id);
    if (!pending) return;
    this._pending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.error) pending.reject(new Error(msg.error));
    else pending.resolve(msg.segments || []);
  }

  _await(predicate, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._initWaiter = null;
        reject(new Error('capture worker did not respond in time'));
      }, timeoutMs);
      this._initWaiter = (msg) => {
        if (!predicate(msg)) return;
        clearTimeout(timer);
        resolve(msg);
      };
    });
  }

  _send(obj) {
    if (!this._proc?.stdin?.writable) throw new Error('capture worker not running');
    this._proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  async transcribeWindow(pcm, { language } = {}) {
    // NORMALISED AT THE BOUNDARY. See toModelLanguage: the app setting is a
    // BCP-47 tag and the model wants an ISO-639-1 code, and sending the tag
    // fails EVERY window with "unsupported language".
    const lang = toModelLanguage(language);
    await this._ensureReady();
    const id = `cw-${++this._counter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error('capture window timed out'));
        // A wedged worker is killed rather than left to swallow every later
        // window; the next call respawns it. Same shape as stt-service.js.
        try { this._proc?.kill('SIGKILL'); } catch { /* already gone */ }
      }, WINDOW_TIMEOUT_MS);
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._send({
          cmd: 'transcribe_window', id, audio: pcm.toString('base64'),
          ...(lang ? { language: lang } : {}),
        });
      } catch (err) {
        this._pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  shutdown() {
    if (!this._proc) return;
    try { this._send({ cmd: 'shutdown' }); } catch { /* already gone */ }
    const proc = this._proc;
    setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 2000).unref?.();
    this._rl?.close();
    this._proc = null;
    this._ready = null;
  }
}

/**
 * A pool of capture workers, one per device the setting names.
 *
 * Windows are handed to whichever worker is free; when none is, the caller
 * WAITS. Nothing is queued onto a busy worker.
 */
/**
 * The language code the transcription model will accept.
 *
 * The app's setting is a BCP-47 tag -- `en-US` is what is in a real
 * CONFIG/voice.json -- and transcribe.cpp wants ISO-639-1. Handed the tag it
 * refuses the call outright ("transcribe_run: unsupported language, status 10"),
 * and because a failed window still advances the watermark by design, the result
 * is an EMPTY transcript that reads exactly like a model that heard nothing.
 * That is what it did on the owner's machine on 2026-07-30, on every window of
 * every capture, and only the tick logging made it visible.
 *
 * The live STT path never needed this: `stt-worker.py` carries a per-model
 * `spec["language"]` (parakeet is English-only and takes none) and does not pass
 * the app setting to the model at all. Captures do, so the normalisation lives
 * here, at the one place a value crosses into the worker protocol.
 *
 * Returns undefined for nothing, because the worker reads an ABSENT language as
 * "use the one from init" while an empty string is a value, and not a valid one.
 *
 * @param {string|null|undefined} language
 * @returns {string|undefined}
 */
export function toModelLanguage(language) {
  if (typeof language !== 'string') return undefined;
  const primary = language.trim().toLowerCase().split(/[-_]/)[0];
  // voice.json 'auto' is no language code: omitted, the model detects it, where
  // 'auto' itself failed every window as an unsupported language.
  if (primary === 'auto') return undefined;
  return primary || undefined;
}

export class CaptureWorkerPool {
  /**
   * @param {{device: string, model: string, python?: string, spawnFn?: Function, spawnImpl?: Function}} opts
   *   python: the interpreter from findPythonBinary (required unless spawnFn is injected).
   */
  constructor({ device, model, python, spawnFn, spawnImpl = spawn }) {
    if (!spawnFn && !python) throw new Error('CaptureWorkerPool needs a python path (findPythonBinary)');
    // The settings this pool WAS BUILT WITH, kept here so the one thing that
    // compares them (createCapturePoolManager) asks the live pool rather than a
    // bookkeeping copy that could drift from it.
    this.device = device;
    this.model = model;
    const realSpawn = (script, spec) => spawnImpl(python, ['-X', 'utf8', script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', STT_BACKEND: spec.backend },
    });
    this._workers = resolveWorkerSpecs(device)
      .map(spec => new Worker(spec, { model, spawnFn: spawnFn || realSpawn }));
    this._waiting = [];
  }

  stats() {
    return {
      workers: this._workers.length,
      inFlight: this._workers.filter(w => w.busy).length,
      waiting: this._waiting.length,
    };
  }

  /** Wait for a free worker. Resolves with one, in arrival order. */
  _acquire() {
    const free = this._workers.find(w => !w.busy);
    if (free) {
      free.busy = true;
      return Promise.resolve(free);
    }
    return new Promise((resolve) => this._waiting.push(resolve));
  }

  _release(worker) {
    const next = this._waiting.shift();
    if (next) {
      next(worker);          // stays busy, handed straight on
      return;
    }
    worker.busy = false;
  }

  /**
   * Transcribe one window on the next free worker.
   * @param {Buffer} pcm
   * @param {{language?: string}} [opts]
   * @returns {Promise<Array>}
   */
  async transcribeWindow(pcm, opts = {}) {
    const worker = await this._acquire();
    try {
      return await worker.transcribeWindow(pcm, opts);
    } finally {
      this._release(worker);
    }
  }

  async shutdown() {
    for (const w of this._workers) w.shutdown();
  }
}

/**
 * Owns the ONE live pool and decides when it must be replaced.
 *
 * The engine and the device are settings, so the pool built from them has to be
 * disposable -- otherwise the model picker writes a new value into voice.json,
 * every pass dutifully re-reads it, and every window still decodes on whatever
 * the first pass after boot happened to see. That was the bug: index.js guarded
 * the pool with `if (!_capturesPool)` and nothing ever nulled it.
 *
 * BUT THE SWAP HAPPENS BETWEEN PASSES, NEVER DURING ONE. The pool owns Python
 * children; shutting one down mid-window loses that window, and a lost window is
 * lost AUDIO -- transcribeCapture advances its watermark past failed windows by
 * design, so the span reads as covered, is never redone, and at day 7 retention
 * deletes the bytes that could have refilled it. A transcript can be regenerated
 * from audio and never the reverse.
 *
 * In-flight passes are COUNTED rather than assumed to be at most one, because
 * `captureTranscribeLock` is per capture id: the route's "Transcribe now" on one
 * capture genuinely overlaps the background tick on another. While any pass
 * holds the pool the change is simply deferred -- the next pass that starts with
 * nothing in flight performs it.
 *
 * @param {{create: (settings: {device: string, model: string, python?: string}) => object}} deps
 */
export function createCapturePoolManager({ create }) {
  let pool = null;
  let inFlight = 0;

  return {
    /** The live pool, or null if none has been built. For shutdown wiring. */
    current: () => pool,
    stats: () => ({
      inFlight,
      device: pool ? pool.device : null,
      model: pool ? pool.model : null,
    }),

    /**
     * Run one pass against the pool these settings describe.
     *
     * @param {{device: string, model: string, python?: string}} settings
     * @param {(pool: object) => Promise<any>} use
     */
    async runPass(settings, use) {
      const stale = pool && (pool.device !== settings.device || pool.model !== settings.model);
      if (stale && inFlight === 0) {
        const old = pool;
        // Dropped BEFORE the await so an overlapping pass cannot hand out a pool
        // that is being torn down; it builds the replacement instead.
        pool = null;
        console.log(`[captures] transcription settings changed (device=${old.device}` +
          ` -> ${settings.device}, model=${old.model} -> ${settings.model}) --` +
          ' rebuilding the pool');
        await old.shutdown();
      }
      // Built LAZILY, so a machine that never records never spawns Python or
      // loads a 1.6 GB model.
      if (!pool) pool = create(settings);

      // Pinned for the duration: this pass decodes on the pool it started with,
      // whatever a later pass does to the setting.
      const mine = pool;
      inFlight += 1;
      try {
        return await use(mine);
      } finally {
        inFlight -= 1;
      }
    },
  };
}

/**
 * One scheduler tick: pick a capture and do a bounded amount of its work.
 *
 * EVERY FAILURE IS RETURNED, NOT THROWN. This runs on a setInterval in a server
 * where an uncaught exception is fatal by design (lib/crash-log.js), so one bad
 * capture must take down neither the dashboard nor the ticks that follow it.
 *
 * The pool is NOT a dependency here: which worker runs a window is the caller's
 * business, inside its `transcribe`. This function owns only the decision to
 * spend a tick and the promise that a failure comes back as a value.
 *
 * @param {{pickCapture: () => (string|null), transcribe: (id: string) => Promise<object>}} deps
 * @returns {Promise<{ran: boolean, captureId?: string, windows?: number,
 *   failed?: number, measured?: number, error?: string}>}
 */
export async function runTranscriptionTick({ pickCapture, transcribe }) {
  let captureId;
  try {
    captureId = pickCapture();
  } catch (err) {
    return { ran: false, error: err.message };
  }
  if (!captureId) return { ran: false };

  try {
    const out = await transcribe(captureId);
    return { ran: true, captureId, ...out };
  } catch (err) {
    console.warn(`[captures] transcription tick failed for ${captureId}: ${err.message}`);
    return { ran: true, captureId, error: err.message };
  }
}
