// Spike 2: real MemoryIndex inside a Worker over a temp MEMORY (50 files).
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { seedMemory } from './seed.mjs';
import { startHost } from './rpc.mjs';
const n = Number(process.argv[2] || 50);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike2-'));
seedMemory(dir, n);
const log = (l, m) => console.log(l, JSON.stringify(m));
const t0 = Date.now();
const h = startHost(dir);
try {
  await h.ready; log('worker-ready-ms', Date.now() - t0);
  log('sync', await h.call('sync'));
  log('search', await h.call('search', 'Alice Johnson Acme Corporation Boston', 3));
  log('graphSearch', await h.call('graphSearch', 'Who did Alice Johnson meet', { maxResults: 5 }));
  log('getGraphStats', await h.call('getGraphStats'));
  log('search2 (warm)', await h.call('search', 'Globex Industries Denver contract', 3));
  log('threads-in-host', await h.call('threads'));
  log('mem', await h.call('memory'));
} catch (e) { console.log('FAIL', e.stack || e); process.exitCode = 1; }
finally {
  await h.call('close').catch(() => {});
  await h.w.terminate();
  console.log('total ms', Date.now() - t0);
  setTimeout(() => { fs.rmSync(dir, { recursive: true, force: true }); console.log('resources still active:', process.getActiveResourcesInfo()); }, 500);
}
