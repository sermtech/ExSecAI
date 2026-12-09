// Spike 5b: which termination scenario hard-crashes the process (0xC0000409)?
// usage: node --import tsx/esm 05b-terminate-bisect.mjs <variant>
//  embed-direct-inflight : main thread uses embed-worker-client, terminate it mid-embed (production baseline, no host)
//  embed-direct-idle     : same, terminate while idle after the model has loaded
//  host-idle             : host worker (MemoryIndex) terminated after sync finished, nothing in flight
//  host-inflight-embed   : host terminated during sync while the nested embed worker is busy (the crash)
//  host-close-first      : host: close() + terminateNestedEmbed via RPC, THEN terminate
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
import { seedSparse } from './seed.mjs';
import { startHost, repoRoot } from './rpc.mjs';
const v = process.argv[2];
process.on('exit', (c) => console.log(`[variant ${v}] process exit handler reached, code ${c}`));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike5b-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  if (v.startsWith('embed-direct')) {
    const c = await import(pathToFileURL(path.join(repoRoot, 'scripts/core/embed-worker-client.js')).href);
    await c.embedInWorker('warm up the model');
    console.log('model loaded');
    if (v === 'embed-direct-inflight' || v === 'embed-direct-drain') { for (let i = 0; i < 300; i++) c.embedInWorker('lots of text to embed '.repeat(30) + i).catch(() => {}); await sleep(300); if (v === 'embed-direct-drain') { while (c._pendingCount?.() > 0) await sleep(50); } }
    if (v === 'embed-direct-drain') { await sleep(20); }
    await c.terminateMemoryIndexWorker();
    console.log('terminated');
  } else {
    seedSparse(dir, v === 'host-idle' ? 10 : 200);
    const h = startHost(dir, { quiet: true }); await h.ready;
    const p = h.call('sync').catch(() => 'rejected');
    if (v === 'host-idle') await p; else await sleep(12000);
    if (v === 'host-close-first') {
      const t = Date.now();
      await h.call('close'); console.log('close() returned, ms', Date.now() - t);
      const r = await Promise.race([p, sleep(20000).then(() => 'sync STILL running 20s after close()')]);
      console.log('sync outcome after close():', typeof r === 'string' ? r : JSON.stringify(r).slice(0, 100), '| waited ms', Date.now() - t);
      await sleep(1000);
    }
    console.log('terminating host');
    await h.w.terminate();
    console.log('host terminated');
  }
  await sleep(500);
  console.log('clean; remaining resources:', process.getActiveResourcesInfo().filter((x) => x !== 'PipeWrap'));
} finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
