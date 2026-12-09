/**
 * Adversarial probe: what does one chokidar-watched entry cost the KERNEL
 * (paged / nonpaged pool), the process (private bytes), and does a large
 * pending ReadDirectoryChangesW list slow unrelated file writes on the same
 * volume? Synthetic tree under os.tmpdir() only.
 *
 * Usage: node test/manual/_freeze-probe-pool-cost.mjs [files] [dirs]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import chokidar from 'chokidar';

const NFILES = Number(process.argv[2] || 20000);
const NDIRS = Number(process.argv[3] || 200);

function ps(cmd) {
  return execSync(`powershell -NoProfile -Command "${cmd}"`, { encoding: 'utf8' }).trim();
}
function sample() {
  const out = ps(`$p=Get-Process -Id ${process.pid}; $c=Get-Counter '\\Memory\\Pool Nonpaged Bytes','\\Memory\\Pool Paged Bytes'; Write-Output ($p.HandleCount.ToString()+' '+$p.PrivateMemorySize64+' '+$c.CounterSamples[0].CookedValue+' '+$c.CounterSamples[1].CookedValue)`);
  const [h, priv, np, pp] = out.split(/\s+/).map(Number);
  return { h, priv, np, pp };
}
function writeLatency(dir, n = 200) {
  const f = path.join(dir, 'latency-probe.txt');
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i++) { fs.writeFileSync(f, String(i)); }
  const us = Number(process.hrtime.bigint() - t0) / 1000 / n;
  return us;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-cost-'));
const unrelated = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-unrelated-'));
for (let d = 0; d < NDIRS; d++) {
  const dir = path.join(root, `d${d}`);
  fs.mkdirSync(dir);
  for (let f = 0; f < NFILES / NDIRS; f++) fs.writeFileSync(path.join(dir, `f${f}.lance`), 'x');
}
const entries = NFILES + NDIRS;

const latBefore = [writeLatency(unrelated), writeLatency(unrelated), writeLatency(unrelated)];
const a = sample();
const b0 = sample(); // second baseline to see system noise
const watcher = chokidar.watch(root, { ignoreInitial: true, persistent: true });
await new Promise((r) => watcher.once('ready', r));
const b = sample();
const latDuring = [writeLatency(unrelated), writeLatency(unrelated), writeLatency(unrelated)];
const latWatched = [writeLatency(path.join(root, 'd0')), writeLatency(path.join(root, 'd0'))];

const fmtMB = (x) => (x / 1048576).toFixed(1) + 'MB';
console.log(`entries watched          : ${entries}`);
console.log(`baseline noise (np/pp)   : ${fmtMB(b0.np - a.np)} / ${fmtMB(b0.pp - a.pp)}`);
console.log(`handles delta            : ${b.h - b0.h}  (${((b.h - b0.h) / entries).toFixed(3)}/entry)`);
console.log(`private bytes delta      : ${fmtMB(b.priv - b0.priv)}  (${Math.round((b.priv - b0.priv) / entries)} B/entry)`);
console.log(`nonpaged pool delta      : ${fmtMB(b.np - b0.np)}  (${Math.round((b.np - b0.np) / entries)} B/entry)`);
console.log(`paged pool delta         : ${fmtMB(b.pp - b0.pp)}  (${Math.round((b.pp - b0.pp) / entries)} B/entry)`);
console.log(`write latency unrelated dir, same volume: before ${latBefore.map(x => x.toFixed(0)).join('/')}us  during ${latDuring.map(x => x.toFixed(0)).join('/')}us`);
console.log(`write latency INSIDE watched dir         : ${latWatched.map(x => x.toFixed(0)).join('/')}us`);
console.log('');
console.log(`extrapolated to 110000 entries x 3 processes:`);
console.log(`  nonpaged ~ ${fmtMB((b.np - b0.np) / entries * 110000 * 3)}   paged ~ ${fmtMB((b.pp - b0.pp) / entries * 110000 * 3)}   private ~ ${fmtMB((b.priv - b0.priv) / entries * 110000 * 3)}`);

await watcher.close();
const c = sample();
console.log(`after close: handles ${c.h}, nonpaged back to ${fmtMB(c.np - b0.np)} over baseline`);
fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(unrelated, { recursive: true, force: true });
