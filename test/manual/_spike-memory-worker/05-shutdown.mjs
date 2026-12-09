// Spike 5: terminate the host Worker mid-embed; does the nested embed worker die, does the process exit on its own?
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { seedSparse } from './seed.mjs';
import { startHost } from './rpc.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike5-'));
seedSparse(dir, 200);
const t0 = Date.now();
const h = startHost(dir, { quiet: true });
await h.ready;
const syncP = h.call('sync').catch((e) => 'sync rejected: ' + String(e.message).slice(0, 80));
await new Promise((r) => setTimeout(r, 12000));           // let the nested embed worker load + be busy
const thr = () => process.getActiveResourcesInfo().filter((x) => x !== 'PipeWrap').join(',');
console.log('t=12s active resources (main):', thr(), '| sync still pending:', await Promise.race([syncP, 'pending']) === 'pending');
const exitCode = new Promise((r) => h.w.once('exit', r));
const tt = Date.now();
await h.w.terminate();
console.log('host terminate() resolved in ms:', Date.now() - tt, 'exit code:', await exitCode);
console.log('pending sync outcome:', await Promise.race([syncP, new Promise((r) => setTimeout(() => r('STILL PENDING after 3s (promise orphaned)'), 3000))]));
fs.rmSync(dir, { recursive: true, force: true });
console.log('main is now idle; process must exit by itself. remaining resources:', thr());
const started = Date.now();
process.on('exit', (c) => console.log(`process exited by itself, code ${c}, ${Date.now() - started}ms after idle`));
