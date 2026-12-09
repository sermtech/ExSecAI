import { Worker } from 'node:worker_threads';
import { PerformanceObserver, performance, constants as perfConstants } from 'node:perf_hooks';

/** Main-thread heartbeat older than this counts as a stall. */
export const STALL_THRESHOLD_MS = 2000;
/** How often the main thread bumps the shared heartbeat counter. */
export const STALL_HEARTBEAT_MS = 250;
/** How often the worker checks the counter. */
const STALL_POLL_MS = 100;
const MAX_REPORTED_FRAMES = 8;
/** A GC pause at least this long gets its own `[GC]` line. */
export const GC_LOG_THRESHOLD_MS = 250;
/** GC pauses are kept this long so a stall reported after it can find them. */
const GC_HISTORY_MS = 15 * 60_000;
/**
 * The worker's stall report and the GC entries for the same window are both
 * delivered after the main thread resumes, in no guaranteed order; waiting this
 * long before measuring the overlap lets the GC entries arrive first.
 */
const GC_SETTLE_MS = 100;

const GC_KINDS = new Map([
  [perfConstants.NODE_PERFORMANCE_GC_MAJOR, 'major'],
  [perfConstants.NODE_PERFORMANCE_GC_MINOR, 'minor'],
  [perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL, 'incremental'],
  [perfConstants.NODE_PERFORMANCE_GC_WEAKCB, 'weakcb'],
]);

/**
 * Format one stall into the single `[Stall]` log line. `[late N ms]` says the
 * pause landed only after native code returned, so the frames are its CALLER;
 * `[gc N ms]` is how much of the stall was garbage collection -- printed even
 * at 0, because "it was not GC" is as much an answer as "it was".
 * @param {{ blockedMs: number, frames: {fn:string,file:string,line:number}[]|null,
 *   lateMs: number|null, gcMs: number, captureError: string|null }} stall
 */
export function formatStallLine({ blockedMs, frames, lateMs, gcMs, captureError }) {
  const ms = Math.round(blockedMs);
  const gc = ` [gc ${Math.round(gcMs)}ms]`;
  if (!frames) return `[Stall] blocked ${ms}ms, stack capture FAILED: ${captureError}${gc}`;
  const top = frames.slice(0, MAX_REPORTED_FRAMES)
    .map((f) => `${f.fn}@${f.file}:${f.line}`)
    .join(' < ');
  const late = lateMs === null ? '' : ` [late ${Math.round(lateMs)}ms]`;
  return `[Stall] blocked ${ms}ms at ${top}${late}${gc}`;
}

/**
 * Milliseconds of GC inside [startMs, endMs] (epoch ms).
 * @param {{start:number,end:number}[]} entries epoch-ms GC intervals
 * @param {number} startMs
 * @param {number} endMs
 */
export function gcOverlapMs(entries, startMs, endMs) {
  let total = 0;
  for (const e of entries) {
    const overlap = Math.min(e.end, endMs) - Math.max(e.start, startMs);
    if (overlap > 0) total += overlap;
  }
  return total;
}

/**
 * Start the stall watchdog. A worker thread watches a SharedArrayBuffer
 * heartbeat the main thread bumps every STALL_HEARTBEAT_MS. When it goes stale
 * for thresholdMs the worker pauses the main thread through the inspector,
 * reads its call frames and resumes it; when the main thread recovers, onStall
 * is called ONCE with the blocked duration, the captured frames, how late the
 * pause landed and the GC time inside the stall. The debugger is enabled only
 * during the capture itself. Every GC pause >= gcLogThresholdMs goes to onGc.
 *
 * Fail fast: a capture failure is reported through onStall (line says FAILED),
 * a worker crash through onError.
 *
 * @param {{
 *   thresholdMs?: number, heartbeatMs?: number, gcLogThresholdMs?: number,
 *   onStall: (info: {blockedMs:number, frames:Array|null, lateMs:number|null, gcMs:number,
 *     captureError:string|null, line:string}) => void,
 *   onGc?: (info: {kind:string, durationMs:number, line:string}) => void,
 *   onError?: (err: Error) => void,
 * }} opts
 * @returns {{ stop: () => Promise<void> }}
 */
export function startStallWatchdog({
  thresholdMs = STALL_THRESHOLD_MS,
  heartbeatMs = STALL_HEARTBEAT_MS,
  gcLogThresholdMs = GC_LOG_THRESHOLD_MS,
  onStall,
  onGc = () => {},
  onError = (err) => console.error('[Stall] watchdog worker failed:', err),
}) {
  /** @type {{start:number,end:number}[]} epoch-ms GC intervals, oldest first */
  const gcHistory = [];
  const gcObserver = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const start = performance.timeOrigin + entry.startTime;
      gcHistory.push({ start, end: start + entry.duration });
      if (entry.duration >= gcLogThresholdMs) {
        const kind = GC_KINDS.get(/** @type {any} */ (entry).detail?.kind) ?? 'unknown';
        const heapMb = Math.round(process.memoryUsage().heapUsed / 1e6);
        onGc({ kind, durationMs: entry.duration, line: `[GC] ${kind} ${Math.round(entry.duration)}ms heapUsed=${heapMb}MB` });
      }
    }
    const horizon = Date.now() - GC_HISTORY_MS;
    while (gcHistory.length > 0 && gcHistory[0].end < horizon) gcHistory.shift();
  });
  gcObserver.observe({ entryTypes: ['gc'] });

  const sab = new SharedArrayBuffer(4);
  const beat = new Int32Array(sab);
  const worker = new Worker(new URL('./stall-watchdog-worker.js', import.meta.url), {
    workerData: { sab, thresholdMs, pollMs: STALL_POLL_MS },
    execArgv: [], // do not inherit the parent's loader / --eval flags
  });
  worker.unref();
  worker.on('message', (m) => {
    if (m.type === 'stall') {
      setTimeout(() => {
        const stall = {
          blockedMs: m.blockedMs,
          frames: m.frames,
          lateMs: m.lateMs,
          gcMs: gcOverlapMs(gcHistory, m.startedAt, m.endedAt),
          captureError: m.captureError,
        };
        onStall({ ...stall, line: formatStallLine(stall) });
      }, GC_SETTLE_MS).unref();
    } else if (m.type === 'error') {
      onError(new Error(m.message));
    }
  });
  worker.on('error', onError);

  const timer = setInterval(() => { Atomics.add(beat, 0, 1); }, heartbeatMs);
  timer.unref();

  return {
    async stop() {
      clearInterval(timer);
      gcObserver.disconnect();
      worker.postMessage('stop');
      await worker.terminate();
    },
  };
}
