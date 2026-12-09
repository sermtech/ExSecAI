import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

/**
 * Hard cap on the crash log's size, in bytes. Without a cap a fast crash loop
 * (e.g. a zombie process holding the port so the server crashes on every
 * boot) appends forever and the log grows unbounded (seen in the wild at
 * 6.1MB / 14,831 EADDRINUSE records). Once a write would push the log past
 * this cap, the log is rotated to a single `.1` sibling and a fresh log is
 * started.
 */
export const CRASH_LOG_MAX_BYTES = 2 * 1024 * 1024; // 2MB

/**
 * Resolve the crash-log path. Overridable via CRASH_LOG_PATH (used by tests).
 * @param {string} [projectRoot]
 * @returns {string}
 */
export function crashLogPath(projectRoot) {
  if (process.env.CRASH_LOG_PATH) return process.env.CRASH_LOG_PATH;
  const root = projectRoot || process.cwd();
  return path.join(root, 'CONFIG', 'dashboard-crash.log');
}

/**
 * Resolve the health-log path. Overridable via HEALTH_LOG_PATH (used by tests).
 *
 * A SEPARATE file from the crash log on purpose: these two answer different
 * questions and have different lifetimes. The crash log says why the process
 * died; this one says how it was behaving while it was alive, which is the
 * only record that survives a wedge the process RECOVERS from -- or that the
 * owner ends by restarting.
 * @param {string} [projectRoot]
 * @returns {string}
 */
export function healthLogPath(projectRoot) {
  if (process.env.HEALTH_LOG_PATH) return process.env.HEALTH_LOG_PATH;
  const root = projectRoot || process.cwd();
  return path.join(root, 'CONFIG', 'dashboard-health.log');
}

/**
 * If appending `incomingBytes` more would push the log past CRASH_LOG_MAX_BYTES,
 * rotate the current log out to `<logPath>.1` (overwriting any prior rotation)
 * so the next append starts a fresh, empty log. Best-effort: swallows errors
 * (e.g. no existing file yet) so it never blocks the actual log write.
 * @param {string} logPath
 * @param {number} incomingBytes
 */
function rotateIfOversized(logPath, incomingBytes) {
  try {
    const { size } = fs.statSync(logPath);
    if (size + incomingBytes > CRASH_LOG_MAX_BYTES) {
      const rotatedPath = `${logPath}.1`;
      try { fs.rmSync(rotatedPath); } catch { /* no prior rotation; fine */ }
      fs.renameSync(logPath, rotatedPath);
    }
  } catch { /* no existing log yet -- nothing to rotate */ }
}

/**
 * Append a fatal-event record (timestamp, kind, message, stack, memory) to the
 * crash log. Synchronous + best-effort: it must work from inside an
 * uncaughtException handler where the event loop is no longer trustworthy and
 * the console may be a closed window. Never throws. The log is capped at
 * CRASH_LOG_MAX_BYTES via rotateIfOversized so a fast crash loop cannot grow
 * it without bound.
 * @param {string} kind - e.g. 'uncaughtException' | 'unhandledRejection'
 * @param {unknown} err
 * @param {string} [projectRoot]
 */
export function logFatal(kind, err, projectRoot) {
  const at = new Date().toISOString();
  const e = err instanceof Error ? err : new Error(String(err));
  const mem = process.memoryUsage();
  const rssMb = Math.round(mem.rss / 1048576);
  const heapMb = Math.round(mem.heapUsed / 1048576);
  const record =
    `[${at}] [${kind}] ${e.message}\n` +
    `  rss=${rssMb}MB heapUsed=${heapMb}MB\n` +
    `  ${(e.stack || '(no stack)').replace(/\n/g, '\n  ')}\n\n`;
  const logPath = crashLogPath(projectRoot);
  // Stays synchronous: this runs from the uncaughtException path, where the event loop is not trustworthy.
  try {
    rotateIfOversized(logPath, Buffer.byteLength(record));
    fs.appendFileSync(logPath, record);
  } catch {
    try { process.stderr.write(record); } catch { /* last resort; never throw */ }
  }
}

/**
 * Append one health sample to the health log. Same rotation cap and the same
 * never-throw contract as logFatal.
 *
 * WHY THIS EXISTS: `index.js` has had an event-loop delay histogram since the
 * TTS work, printing `[EventLoop] p99=... max=...` every 60 seconds -- the
 * exact number that says whether a wedge was a blocked loop or something else.
 * It went to stdout, and `run_dashboard.bat` redirects stdout nowhere, so it
 * was discarded as fast as it was produced. Every wedge the owner reported
 * during 2026-09 had already measured its own cause and thrown the measurement
 * away. A working instrument nobody can read is this repo's most-repeated
 * defect; this is the reader.
 *
 * ASYNCHRONOUS (2026-10-08): the callers are the stall watchdog, the slow-request
 * hook and the sampler, i.e. they run when the loop is already struggling, and a
 * sync append there made the diagnostic part of the stall. Writes go through ONE
 * module-level promise chain, so lines land in call order and rotation never
 * races an append. Callers ignore the returned promise; a failed write is
 * REPORTED to console.error (not swallowed) and the chain continues, so the
 * promise never rejects. A process that must not lose the tail at shutdown
 * awaits flushHealthLog().
 * @param {string} line - one already-formatted sample, no trailing newline
 * @param {string} [projectRoot]
 * @returns {Promise<void>} resolves once this line is written or its failure reported
 */
export function logHealth(line, projectRoot) {
  const record = `[${new Date().toISOString()}] ${line}\n`;
  const logPath = healthLogPath(projectRoot);
  healthChain = healthChain.then(() => appendHealthRecord(logPath, record));
  return healthChain;
}

/** Resolves once every logHealth call made so far has been written or reported. */
export function flushHealthLog() {
  return healthChain;
}

let healthChain = Promise.resolve();

async function appendHealthRecord(logPath, record) {
  try {
    try {
      const { size } = await fsp.stat(logPath);
      if (size + Buffer.byteLength(record) > CRASH_LOG_MAX_BYTES) {
        const rotatedPath = `${logPath}.1`;
        await fsp.rm(rotatedPath, { force: true });
        await fsp.rename(logPath, rotatedPath);
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err; // no existing log yet -- nothing to rotate
    }
    await fsp.appendFile(logPath, record);
  } catch (err) {
    // Reported, not swallowed: diagnostics must not take the server down, but a
    // dead health log has to be visible somewhere.
    console.error(`[health-log] health log write failed (${logPath}): ${err && err.message}`);
  }
}
