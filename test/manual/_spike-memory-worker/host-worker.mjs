// Worker entry: owns ONE MemoryIndex, answers {id, method, args} RPC. Instrument only.
import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = workerData.repoRoot;
const { MemoryIndex } = await import(pathToFileURL(path.join(root, 'scripts/core/memory-index.js')).href);
const idx = new MemoryIndex(workerData.memoryDir);
const quiet = workerData.quiet;
if (quiet) { console.log = () => {}; }

parentPort.on('message', async ({ id, method, args = [] }) => {
  const t = performance.now();
  try {
    let v;
    if (method === 'memory') v = process.memoryUsage();
    else if (method === 'threads') v = process.getActiveResourcesInfo();
    else v = await idx[method](...args);
    parentPort.postMessage({ id, ok: true, ms: +(performance.now() - t).toFixed(1), v: summarize(v) });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, ms: +(performance.now() - t).toFixed(1), error: String(e && e.stack || e) });
  }
});
function summarize(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && ('entities' in v || 'relationships' in v)) return { entities: (v.entities || []).map((e) => e.id || e.name || e.entity_name).slice(0, 5), nEnt: (v.entities || []).length, nRel: (v.relationships || []).length };
  if (Array.isArray(v)) return { n: v.length, first: v.slice(0, 2).map((r) => r.source || r.text?.slice(0, 40) || r) };
  return v;
}
parentPort.postMessage({ ready: true });
