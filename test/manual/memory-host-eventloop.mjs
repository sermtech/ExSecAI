// Instrument: main-thread event-loop delay while a full sync + graph rebuild runs over a
// synthetic MEMORY in a temp dir.
//   host : through MemoryIndexProxy (the memory host child process)
//   main : MemoryIndex directly on this thread (the old behaviour, for comparison)
// usage: node test/manual/memory-host-eventloop.mjs <host|main> [nFiles=300]
// ~1400 files gives roughly the live size (~11k entities). Temp root only, never a live one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { seedMemory } from '../helpers/memory-seed.js';

const mode = process.argv[2];
const nFiles = Number(process.argv[3] || 300);
if (mode !== 'host' && mode !== 'main') {
  console.error('usage: node test/manual/memory-host-eventloop.mjs <host|main> [nFiles]');
  process.exit(2);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), `memory-host-el-${mode}-`));
seedMemory(dir, nFiles);

const h = monitorEventLoopDelay({ resolution: 10 });
h.enable();
// Independent probe: a 50ms ticker that records how late each tick fired.
let maxLate = 0;
let last = performance.now();
const stalls = [];
const t0 = performance.now();
const ticker = setInterval(() => {
  const now = performance.now();
  const late = now - last - 50;
  if (late > 100) stalls.push({ atSec: +((now - t0) / 1000).toFixed(1), lateMs: Math.round(late) });
  maxLate = Math.max(maxLate, late);
  last = now;
}, 50);

let index;
let stats;
try {
  if (mode === 'host') {
    const { MemoryIndexProxy } = await import('../../scripts/core/memory-index-proxy.js');
    index = new MemoryIndexProxy(dir, { log: () => {} });
    await index.sync();
  } else {
    const { MemoryIndex } = await import('../../scripts/core/memory-index.js');
    const log = console.log;
    console.log = () => {};
    index = new MemoryIndex(dir);
    await index.sync();
    console.log = log;
  }
  const wallSec = (performance.now() - t0) / 1000;
  h.disable();
  clearInterval(ticker);
  const ms = (x) => +(x / 1e6).toFixed(1);
  stats = await index.getGraphStats();
  console.log(JSON.stringify({
    mode, files: nFiles, wallSec: +wallSec.toFixed(1),
    elMaxMs: ms(h.max), elP99Ms: ms(h.percentile(99)), elP50Ms: ms(h.percentile(50)),
    tickerMaxLateMs: +maxLate.toFixed(1), stallsOver100ms: stalls, graph: stats,
  }));
} finally {
  if (mode === 'host') {
    await index.close();
  } else {
    index.close();
    const { terminateMemoryIndexWorker } = await import('../../scripts/core/embed-worker-client.js');
    await terminateMemoryIndexWorker();
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
