// Spike 4: does a reader handle (in another Worker, and on main) see a writer Worker's commit after checkoutLatest()?
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const vec = (i) => Array.from({ length: 8 }, (_, k) => Math.sin(i + k));
if (isMainThread) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike4-'));
  const lancedb = await import('@lancedb/lancedb');
  const db = await lancedb.connect(dir);
  await db.createTable('t', Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, vector: vec(i) })));
  const mainTable = await db.openTable('t');   // MAIN reader handle, opened before the write
  const spawn = (role) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { dir, role } });
    const pend = new Map(); let n = 1;
    w.on('message', (m) => { pend.get(m.id)?.(m); pend.delete(m.id); });
    w.on('error', (e) => console.log('worker error', role, e));
    return { w, call: (cmd, arg) => new Promise((res) => { const id = n++; pend.set(id, res); w.postMessage({ id, cmd, arg }); }) };
  };
  const reader = spawn('reader'), writer = spawn('writer');
  await reader.call('open'); await writer.call('open');
  const out = {};
  out.before = { main: await mainTable.countRows(), reader: (await reader.call('count')).v, writer: (await writer.call('count')).v };
  const wr = await writer.call('write'); out.writerAdded = wr.v;
  out.afterWrite_noRefresh = { main: await mainTable.countRows(), reader: (await reader.call('count')).v };
  const tv = performance.now();
  await mainTable.checkoutLatest(); out.mainRefreshMs = +(performance.now() - tv).toFixed(1);
  const rr = await reader.call('refresh'); out.readerRefreshMs = rr.ms;
  out.afterCheckoutLatest = { main: await mainTable.countRows(), reader: (await reader.call('count')).v, readerSeesNewRow: (await reader.call('has', 'w-new')).v, mainSeesNewRow: (await mainTable.countRows("id = 'w-new'")) === 1 };
  // reader searching while writer streams 20 commits
  const wp = writer.call('burst');
  let searches = 0, errs = 0; const t = performance.now();
  while (performance.now() - t < 3000) { const r = await reader.call('searchRefresh'); searches++; if (!r.ok) errs++; }
  out.burst = { writerCommits: (await wp).v, readerSearchesDuringBurst: searches, readerErrors: errs };
  await mainTable.checkoutLatest(); out.finalMainCount = await mainTable.countRows(); out.finalReaderCount = (await (async () => { await reader.call('refresh'); return reader.call('count'); })()).v;
  console.log(JSON.stringify(out, null, 1));
  await reader.w.terminate(); await writer.w.terminate();
  fs.rmSync(dir, { recursive: true, force: true });
} else {
  const lancedb = await import('@lancedb/lancedb');
  const db = await lancedb.connect(workerData.dir); let table;
  parentPort.on('message', async ({ id, cmd, arg }) => {
    const t = performance.now();
    try {
      let v;
      if (cmd === 'open') table = await db.openTable('t');
      else if (cmd === 'count') v = await table.countRows();
      else if (cmd === 'write') { await table.add([{ id: 'w-new', vector: vec(100) }]); v = await table.countRows(); }
      else if (cmd === 'refresh') await table.checkoutLatest();
      else if (cmd === 'has') v = (await table.countRows(`id = '${arg}'`)) === 1;
      else if (cmd === 'searchRefresh') { await table.checkoutLatest(); v = (await table.search(vec(1)).limit(3).toArray()).length; }
      else if (cmd === 'burst') { for (let i = 0; i < 20; i++) { await table.add([{ id: `b${i}`, vector: vec(200 + i) }]); await new Promise((r) => setTimeout(r, 100)); } v = 20; }
      parentPort.postMessage({ id, ok: true, v, ms: +(performance.now() - t).toFixed(1) });
    } catch (e) { parentPort.postMessage({ id, ok: false, v: String(e), ms: 0 }); }
  });
}
