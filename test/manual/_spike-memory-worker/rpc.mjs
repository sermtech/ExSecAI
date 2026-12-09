import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export function startHost(memoryDir, { quiet = false } = {}) {
  const w = new Worker(new URL('./host-worker.mjs', import.meta.url), { workerData: { repoRoot, memoryDir, quiet } });
  const pending = new Map(); let nid = 1;
  const ready = new Promise((res, rej) => { w.once('message', (m) => m.ready ? res() : rej(new Error('bad first msg'))); w.once('error', rej); });
  w.on('message', (m) => { if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.ok ? p.res(m) : p.rej(new Error(m.error)); } });
  w.on('error', (e) => { for (const p of pending.values()) p.rej(e); pending.clear(); });
  const call = (method, ...args) => new Promise((res, rej) => { const id = nid++; pending.set(id, { res, rej }); w.postMessage({ id, method, args }); });
  return { w, ready, call };
}
