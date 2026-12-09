// Spike 1: @lancedb/lancedb inside a worker_threads Worker on a temp dir.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (isMainThread) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike1-'));
  const t0 = Date.now();
  const w = new Worker(new URL(import.meta.url), { workerData: { dir } });
  w.on('message', (m) => console.log(JSON.stringify(m)));
  w.on('error', (e) => { console.log('WORKER ERROR', e); process.exitCode = 1; });
  w.on('exit', (c) => {
    console.log(`worker exit ${c} after ${Date.now() - t0}ms`);
    fs.rmSync(dir, { recursive: true, force: true });
  });
} else {
  const step = async (name, fn) => { const t = performance.now(); try { const v = await fn(); parentPort.postMessage({ step: name, ok: true, ms: +(performance.now() - t).toFixed(1), v }); } catch (e) { parentPort.postMessage({ step: name, ok: false, error: String(e && e.stack || e) }); throw e; } };
  const lancedb = await import('@lancedb/lancedb');
  const vec = (i) => Array.from({ length: 8 }, (_, k) => Math.sin(i + k));
  let db, table;
  await step('connect', async () => { db = await lancedb.connect(workerData.dir); });
  await step('createTable', async () => { table = await db.createTable('t', Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, text: `row ${i} apple`, vector: vec(i) }))); });
  await step('add', async () => { await table.add([{ id: 'r20', text: 'row 20 banana', vector: vec(20) }]); return await table.countRows(); });
  await step('vectorSearch', async () => (await table.search(vec(3)).limit(3).toArray()).map((r) => r.id));
  await step('ftsIndex+search', async () => { await table.createIndex('text', { config: lancedb.Index.fts(), replace: true }); return (await table.search('banana', 'fts', 'text').limit(3).toArray()).map((r) => r.id); });
  await step('mergeInsert', async () => { await table.mergeInsert('id').whenMatchedUpdateAll().whenNotMatchedInsertAll().execute([{ id: 'r1', text: 'row 1 CHANGED', vector: vec(1) }, { id: 'r99', text: 'new', vector: vec(99) }]); return await table.countRows(); });
  await step('delete', async () => { await table.delete("id = 'r99'"); return await table.countRows(); });
  await step('checkoutLatest', async () => { await table.checkoutLatest(); return await table.version(); });
  await step('optimize', async () => { const s = await table.optimize(); return Object.keys(s); });
  await step('openTable', async () => { const t2 = await db.openTable('t'); return await t2.countRows(); });
}
