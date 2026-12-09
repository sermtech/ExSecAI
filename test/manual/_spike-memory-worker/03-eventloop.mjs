// Spike 3: main-thread event-loop delay while a full sync + graph rebuild runs
//   mode=worker : MemoryIndex in a Worker (host-worker.mjs)
//   mode=main   : MemoryIndex directly on the main thread
// usage: node --import tsx/esm 03-eventloop.mjs <worker|main> <nFiles>
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { seedSparse } from './seed.mjs';
import { startHost, repoRoot } from './rpc.mjs';
const mode = process.argv[2]; const n = Number(process.argv[3] || 300);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), `spike3-${mode}-`));
seedSparse(dir, n);
const h = monitorEventLoopDelay({ resolution: 10 }); h.enable();
// independent probe: a 50ms ticker measuring how late each tick fires
let maxLate = 0, last = performance.now(); const stalls = []; const tStart = performance.now();
const tick = setInterval(() => { const now = performance.now(); const late = now - last - 50; if (late > 100) stalls.push({ atSec: +((now - tStart) / 1000).toFixed(1), lateMs: Math.round(late) }); maxLate = Math.max(maxLate, late); last = now; }, 50);
let idx, host;
const t0 = performance.now();
try {
  if (mode === 'worker') { host = startHost(dir, { quiet: true }); await host.ready; await host.call('sync'); }
  else {
    const log = console.log; console.log = () => {};
    const { MemoryIndex } = await import(pathToFileURL(path.join(repoRoot, 'scripts/core/memory-index.js')).href);
    idx = new MemoryIndex(dir); await idx.sync(); console.log = log;
  }
  const wall = performance.now() - t0;
  h.disable(); clearInterval(tick);
  const ms = (x) => +(x / 1e6).toFixed(1);
  console.log(JSON.stringify({ mode, files: n, wallSec: +(wall / 1000).toFixed(1), elMaxMs: ms(h.max), elP99Ms: ms(h.percentile(99)), elP50Ms: ms(h.percentile(50)), elMeanMs: ms(h.mean), tickerMaxLateMs: +maxLate.toFixed(1), stallsOver100ms: stalls }));
  if (host) { console.log('stats', JSON.stringify((await host.call('getGraphStats')).v)); }
  else console.log('stats', JSON.stringify(await idx.getGraphStats()));
} catch (e) { console.log('FAIL', e.stack || e); process.exitCode = 1; }
finally {
  if (host) { await host.call('close').catch(() => {}); await host.w.terminate(); } else { idx.close(); const { terminateMemoryIndexWorker } = await import(pathToFileURL(path.join(repoRoot, 'scripts/core/embed-worker-client.js')).href); await terminateMemoryIndexWorker(); }
  fs.rmSync(dir, { recursive: true, force: true });
}
