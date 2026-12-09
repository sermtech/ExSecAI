// Worker half of stall-watchdog.js. Runs on its own thread so it keeps running
// while the main thread is blocked. Reads the main thread's heartbeat counter
// from a SharedArrayBuffer (no help needed from the blocked loop), and when the
// counter stops moving for thresholdMs, captures the main thread's JS stack with
// the inspector (connectToMainThread -> Debugger.pause). The debugger is enabled
// ONLY for the capture and disabled again immediately after.
import { workerData, parentPort } from 'node:worker_threads';
import inspector from 'node:inspector';

const { sab, thresholdMs, pollMs } = workerData;
const beat = new Int32Array(sab);

const MAX_FRAMES = 8;
/**
 * A pause on a thread running JS lands within milliseconds. One that takes
 * longer than this was requested while the thread sat in NATIVE code (a big
 * synchronous read, spawnSync, a GC) and landed on the first JS after it -- the
 * caller of the native call -- so the frames are reported tagged `late`.
 * Before 2026-10-07 the capture gave up here and named nothing ("stack capture
 * FAILED"), which was 60% of that day's stalls.
 */
const PROMPT_PAUSE_MS = 1000;
/** Only a main thread that never runs JS again outlasts this; then fail loud. */
const LATE_CAPTURE_LIMIT_MS = 10 * 60_000;

function shortUrl(url) {
  if (!url) return '(native)';
  return url.replace(/^file:\/\/\//, '').replace(/\\/g, '/');
}

function post(msg) {
  parentPort.postMessage(msg);
}

function sessionPost(session, method, params) {
  return new Promise((resolve, reject) => {
    session.post(method, params, (err, res) => (err ? reject(err) : resolve(res)));
  });
}

// Pause the main thread, read its call frames, resume, disable. Always leaves
// the debugger disabled, success or not. Returns { frames, lateMs } where
// lateMs is null for a prompt pause and the wait in ms for a late one.
async function captureMainStack() {
  const session = new inspector.Session();
  session.connectToMainThread();
  let timer = null;
  try {
    // CallFrame.url is empty in Node's inspector; the url only arrives on
    // Debugger.scriptParsed (replayed on enable), keyed by scriptId.
    const urls = new Map();
    const paused = new Promise((resolve, reject) => {
      session.on('inspectorNotification', (note) => {
        if (note.method === 'Debugger.scriptParsed') urls.set(note.params.scriptId, note.params.url);
        else if (note.method === 'Debugger.paused') resolve(note.params);
      });
      timer = setTimeout(() => reject(new Error(`no Debugger.paused within ${LATE_CAPTURE_LIMIT_MS}ms`)), LATE_CAPTURE_LIMIT_MS);
    });
    paused.catch(() => {}); // rejection is handled by the await below
    // Queue enable AND pause back to back, never awaiting enable first. A main
    // thread in native code processes no inspector message at all, enable
    // included; awaiting it sent the pause one round trip AFTER the thread
    // came back, so it landed on whatever ran next (measured: a GC observer
    // callback) instead of the caller, and the clock started too late to see
    // that the wait had been long.
    const requestedAt = Date.now();
    const enabled = sessionPost(session, 'Debugger.enable');
    const pauseRequested = sessionPost(session, 'Debugger.pause');
    await enabled;
    await pauseRequested;
    const params = await paused;
    const waitedMs = Date.now() - requestedAt;
    const frames = params.callFrames.map((f) => ({
      fn: f.functionName || '(anonymous)',
      file: shortUrl(urls.get(f.location.scriptId) || f.url),
      line: f.location.lineNumber + 1,
    }));
    return { frames, lateMs: waitedMs >= PROMPT_PAUSE_MS ? waitedMs : null };
  } finally {
    if (timer) clearTimeout(timer);
    try { await sessionPost(session, 'Debugger.resume'); } catch { /* not paused */ }
    try { await sessionPost(session, 'Debugger.disable'); } catch { /* best effort */ }
    session.disconnect();
  }
}

let lastBeat = Atomics.load(beat, 0);
let lastChangeAt = Date.now();
let captured = false;
let frames = null;
let lateMs = null;
let captureError = null;
let capturing = false;
let stopped = false;

async function tick() {
  if (stopped || capturing) return;
  const now = Date.now();
  const cur = Atomics.load(beat, 0);
  if (cur !== lastBeat) {
    if (captured) {
      post({ type: 'stall', blockedMs: now - lastChangeAt, startedAt: lastChangeAt, endedAt: now, frames, lateMs, captureError });
    }
    lastBeat = cur;
    lastChangeAt = now;
    captured = false;
    frames = null;
    lateMs = null;
    captureError = null;
    return;
  }
  if (!captured && now - lastChangeAt >= thresholdMs) {
    captured = true; // once per stall, even if the capture fails
    capturing = true;
    try {
      ({ frames, lateMs } = await captureMainStack());
    } catch (err) {
      captureError = err && err.message ? err.message : String(err);
    } finally {
      capturing = false;
    }
  }
}

const timer = setInterval(() => { tick().catch((e) => post({ type: 'error', message: String(e && e.message || e) })); }, pollMs);

parentPort.on('message', (m) => {
  if (m === 'stop') {
    stopped = true;
    clearInterval(timer);
    parentPort.close();
  }
});
