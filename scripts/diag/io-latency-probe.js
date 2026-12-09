#!/usr/bin/env node
/**
 * Out-of-process filesystem latency probe (plan 2026-10-08-voice-smoothness-and-stalls,
 * task F0). The dashboard's [Stall] lines show tiny synchronous writes taking up to
 * 122 s on C: and E: in the same minutes; this answers whether the DISKS stall for every
 * process, independent of the dashboard's event loop.
 *
 * Every --interval-ms (default 1000) it appends one line to a probe file in each --dirs
 * entry and fsyncs it, timing the pair. Samples >= --slow-ms (default 250) go to --out
 * at once; an hourly summary per dir (count, p50, p99, max) goes there too. Probe files
 * are truncated when they pass 1 MB.
 *
 * Usage:
 *   node scripts/diag/io-latency-probe.js --dirs=C:/Users/user/.io-probe,E:/_io-probe --out=TMP/io-probe.log
 *
 * Sync calls on purpose: the probe MEASURES how long a blocking write takes, which is
 * exactly what the dashboard suffers. Each directory is created if missing.
 */
import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback === undefined) throw new Error(`missing --${name}=`);
  return fallback;
}

const dirs = arg('dirs').split(',').map((d) => d.trim()).filter(Boolean);
const out = arg('out');
const intervalMs = Number(arg('interval-ms', '1000'));
const slowMs = Number(arg('slow-ms', '250'));
const PROBE_MAX_BYTES = 1024 * 1024;
const SUMMARY_MS = 60 * 60 * 1000;

const log = (line) => fs.appendFileSync(out, `[${new Date().toISOString()}] ${line}\n`);

const targets = dirs.map((dir) => {
  fs.mkdirSync(dir, { recursive: true });
  return { dir, file: path.join(dir, 'io-probe.dat'), samples: [] };
});

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function sample(t) {
  const start = performance.now();
  const fd = fs.openSync(t.file, 'a');
  try {
    fs.writeSync(fd, `${Date.now()}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const ms = performance.now() - start;
  t.samples.push(ms);
  if (ms >= slowMs) log(`SLOW ${t.dir} ${ms.toFixed(1)}ms`);
  if (fs.statSync(t.file).size > PROBE_MAX_BYTES) fs.writeFileSync(t.file, '');
}

function summarize() {
  for (const t of targets) {
    const s = [...t.samples].sort((a, b) => a - b);
    log(`SUMMARY ${t.dir} n=${s.length} p50=${percentile(s, 50).toFixed(1)}ms `
      + `p99=${percentile(s, 99).toFixed(1)}ms max=${(s[s.length - 1] ?? 0).toFixed(1)}ms`);
    t.samples = [];
  }
}

log(`START pid=${process.pid} dirs=${dirs.join(',')} interval=${intervalMs}ms slow>=${slowMs}ms`);
setInterval(() => { for (const t of targets) sample(t); }, intervalMs);
setInterval(summarize, SUMMARY_MS);
process.on('SIGINT', () => { summarize(); log('STOP'); process.exit(0); });
