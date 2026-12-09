/**
 * MemoryIndex embedding worker.
 *
 * Runs the @huggingface/transformers ONNX pipeline in a worker thread so the
 * main event loop stays responsive while indexing. A single chunk costs
 * ~100-400ms of CPU; without this isolation, syncing a single MEMORY/*.md
 * file blocked the dashboard for 1-3 seconds (idle-CPU investigation
 * 2026-05-01 / 2026-05-05).
 *
 * Thread-cap rationale (2026-05-08): the ORT-Node backend defaults to one
 * intra-op thread per physical core. On an 8-core machine that turned a
 * single MEMORY/*.md change into a 7+ core, 5-minute storm (1518
 * user-CPU-sec) -- profile captured in .diag/run-2026-05-08/. We cap to
 * 1 intra/inter op thread and set OMP_NUM_THREADS=1 BEFORE any transformer
 * import so the model loads with the bounded pool from the start. Embed
 * throughput on all-MiniLM-L6-v2 (22M params) drops ~20-30% but peak burn
 * is now bounded to one core regardless of batch size.
 *
 * Protocol:
 *   parent -> worker: { id, type: 'init'|'embed', payload: { model, text? } }
 *   worker -> parent: { id, ok: true,  vector: number[] }
 *                  or { id, ok: false, error: string }
 */
// MUST be set before the first @huggingface/transformers / onnxruntime-node
// import. ORT reads OMP_NUM_THREADS at native init time; setting it after
// the first inference run has no effect.
process.env.OMP_NUM_THREADS = process.env.OMP_NUM_THREADS || '1';

import { parentPort } from 'node:worker_threads';

const SESSION_OPTIONS = {
  intraOpNumThreads: 1,
  interOpNumThreads: 1,
  executionMode: 'sequential',
};

let pipelineFn = null;
let embedder = null;

async function getEmbedder(model) {
  if (!pipelineFn) {
    const transformers = await import('@huggingface/transformers');
    pipelineFn = transformers.pipeline;
  }
  if (!embedder) {
    console.log('[MemoryIndexWorker] Loading embedding model (intra/inter=1, OMP=1)...');
    // session_options is passed straight through to the underlying ORT
    // InferenceSession. If the transformers.js version on disk does not
    // accept it, the import throws and we surface the error to the parent
    // -- better than silently re-burning 7 cores.
    embedder = await pipelineFn('feature-extraction', model, {
      session_options: SESSION_OPTIONS,
    });
    console.log('[MemoryIndexWorker] ready');
  }
  return embedder;
}

parentPort.on('message', async ({ id, type, payload }) => {
  try {
    if (type === 'init') {
      await getEmbedder(payload.model);
      parentPort.postMessage({ id, ok: true });
      return;
    }
    if (type === 'embed') {
      const e = await getEmbedder(payload.model);
      const out = await e(payload.text, { pooling: 'mean', normalize: true });
      parentPort.postMessage({ id, ok: true, vector: Array.from(out.data) });
      return;
    }
    parentPort.postMessage({ id, ok: false, error: `unknown type: ${type}` });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
});
