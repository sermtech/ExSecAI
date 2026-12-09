/**
 * Process-wide singleton for the embedding worker thread.
 *
 * Embedding is performed in a worker thread (see memory-index-worker.js)
 * to keep the ONNX runtime off the main event loop -- a single chunk costs
 * ~100-400ms of pure CPU and would otherwise stall the dashboard.
 */
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';

const EMBED_MODEL = 'Xenova/all-MiniLM-L6-v2';

// ---- Worker-thread embedding client (process-wide singleton) ----
let _embedWorker = null;
let _embedNextId = 1;
const _embedPending = new Map();
let _embedDraining = false;

function _failAllPending(err) {
  for (const p of _embedPending.values()) p.reject(err);
  _embedPending.clear();
  _embedWorker = null;
}

// Linux: onnxruntime-node's binding cannot be loaded a second time in one process once a worker
// that loaded it has gone ("Module did not self-register", measured on linux-arm64 2026-11-26;
// transformers.js#651, sherpa-onnx#4273). Loading it once on the main thread first keeps it
// registered, so a replacement worker (after a crash or a drain) loads it again. No session runs
// on the main thread. Windows and macOS do not need this and are left as they were.
let _ortPreloaded = false;
function _preloadOrtOnLinux() {
  if (_ortPreloaded || process.platform !== 'linux') return;
  createRequire(import.meta.url)('onnxruntime-node');
  _ortPreloaded = true;
}

function _ensureEmbedWorker() {
  if (_embedWorker) return _embedWorker;
  _preloadOrtOnLinux();
  _embedWorker = new Worker(new URL('./memory-index-worker.js', import.meta.url));
  _embedWorker.on('message', ({ id, ok, vector, error }) => {
    const p = _embedPending.get(id);
    if (!p) return;
    _embedPending.delete(id);
    if (ok) p.resolve(vector); else p.reject(new Error(error));
  });
  _embedWorker.on('error', (err) => _failAllPending(err));
  _embedWorker.on('exit', (code) => _failAllPending(new Error(`Embed worker exited (code ${code})`)));
  return _embedWorker;
}

/**
 * Embed text using the worker thread. Returns a Promise<number[]>.
 */
export function embedInWorker(text) {
  if (_embedDraining) {
    return Promise.reject(new Error('Embed worker is shutting down; embed refused'));
  }
  const w = _ensureEmbedWorker();
  w.ref(); // a drain that timed out unref'd it; new work makes it a live handle again
  const id = _embedNextId++;
  return new Promise((resolve, reject) => {
    _embedPending.set(id, { resolve, reject });
    w.postMessage({ id, type: 'embed', payload: { text, model: EMBED_MODEL } });
  });
}

/** Number of embeds posted to the worker that have not answered yet. */
export function embedsInFlight() {
  return _embedPending.size;
}

/**
 * Terminate the embedding worker. Safe to call multiple times.
 * Should be called from server shutdown so the worker thread does not
 * keep the Node process alive after the dashboard exits.
 *
 * Terminating a worker MID-INFERENCE crashes the WHOLE process (0xC0000409 on
 * Windows, measured 2026-09-29), so this first DRAINS: new embeds are refused
 * and the embeds already posted are given up to `drainTimeoutMs` to answer.
 * If they do not, the worker is NOT terminated -- it is unref-ed (so it cannot
 * keep the process alive) and left running, and this throws naming the count,
 * because a crash at shutdown is worse than a worker that outlives its caller.
 *
 * @param {{ drainTimeoutMs?: number }} [options]
 */
export async function terminateMemoryIndexWorker({ drainTimeoutMs = 10_000 } = {}) {
  if (!_embedWorker) return;
  const w = _embedWorker;
  _embedDraining = true;
  try {
    const deadline = Date.now() + drainTimeoutMs;
    while (_embedPending.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (_embedPending.size > 0) {
      const n = _embedPending.size;
      w.unref();
      throw new Error(
        `embed worker still has ${n} embed(s) in flight after ${drainTimeoutMs}ms; `
        + 'left running (unref-ed) because terminating mid-inference crashes the process',
      );
    }
    if (_embedWorker !== w) return; // already replaced or torn down while draining
    // Detach handlers before terminate(): the async exit event would otherwise
    // fire while a new worker may have already been spawned by an in-flight
    // _ensureEmbedWorker() caller, and _failAllPending would reject pending
    // entries belonging to that fresh worker.
    w.removeAllListeners('error');
    w.removeAllListeners('exit');
    _failAllPending(new Error('Worker terminated'));
    try { await w.terminate(); } catch { /* already gone */ }
  } finally {
    _embedDraining = false;
  }
}
