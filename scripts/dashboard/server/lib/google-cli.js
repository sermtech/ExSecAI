/**
 * Run google-all's CLI in BATCH mode: many requests, ONE python start-up
 * (`google_cli.py batch`, JSON lines on stdin, one JSON answer per line out, in
 * order). Home "Today" reads agenda + tasks + mail for every account this way
 * (docs/plans/2026-10-28-home-today.md).
 *
 * calendar-service.js#_spawnCli and trigger-daemon.js#runGoogleCli each spawn
 * single google-all commands with their own copy of the spawn; folding them onto
 * this module is a proposed dedupe, not done here.
 */
import { spawn } from 'node:child_process';

const TIMEOUT_MS = 180_000;

/**
 * @param {string} stdout
 * @param {number} expected - number of requests sent
 * @returns {{status: string, data?: any, error?: string}[]}
 */
export function parseBatchOutput(stdout, expected) {
  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const out = lines.map((l) => {
    try { return JSON.parse(l); } catch { throw new Error(`google-all batch line is not JSON: ${l.slice(0, 120)}`); }
  });
  if (out.length !== expected) throw new Error(`google-all batch gave ${out.length} answers for ${expected} requests`);
  return out;
}

/**
 * @param {string} skillDir - the google-all skill directory
 * @param {{command: string, args: object}[]} requests
 * @param {{spawnImpl?: any, timeoutMs?: number}} [opts]
 */
export function runGoogleBatch(skillDir, requests, { spawnImpl = spawn, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl('uv', ['--directory', skillDir, 'run', 'python', '-X', 'utf8', 'google_cli.py', 'batch'], {
      cwd: skillDir,
      windowsHide: true,
      timeout: timeoutMs,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      // Fail fast: a non-zero exit is an error even with partial stdout.
      if (code !== 0) return reject(new Error(`google-all batch exited ${code}: ${(stderr || stdout).slice(0, 300)}`));
      try { resolve(parseBatchOutput(stdout, requests.length)); } catch (e) { reject(e); }
    });
    child.stdin.end(requests.map((r) => JSON.stringify(r)).join('\n') + '\n');
  });
}
