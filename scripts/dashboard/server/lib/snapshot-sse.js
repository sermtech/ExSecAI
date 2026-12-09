import { EventEmitter } from 'events';

/**
 * Generalized snapshot-SSE helper. Emits whole-payload JSON snapshots whenever
 * the watched source changes. Complements setupSSE/setupJsonlSSE (which tail
 * append-only files) for state that is best expressed as a full object.
 *
 *   setupSnapshotSSE(req, res, {
 *     compute: () => any,                   // builds the payload (sync or async)
 *     watch:   string[] | EventEmitter,     // file paths OR in-process emitter
 *     event:   string,                      // event name if watch is an EventEmitter (default 'change')
 *     emitters: Array<{ emitter, event }>,  // additional emitters to subscribe to
 *     debounceMs?: number,                  // default 200
 *     awaitWriteFinish?: object | false,    // chokidar option; default {200ms stability, 250ms poll}
 *     ignored?: (path) => boolean,          // chokidar 4: a function/regex (globs were removed)
 *     heartbeatMs?: number,                 // default 25000
 *   })
 *
 * Behavior:
 *   - Writes SSE headers + initial snapshot on connect
 *   - Recomputes + sends on every watcher event, debounced
 *   - Heartbeat comment line keeps proxies from closing idle connections
 *   - Cleans up watcher + timers on req close
 *
 * The watcher/debounce/compute core lives in `createSnapshotSource` so that the
 * multiplexed hub (lib/stream-hub.js) drives identical behaviour per topic from
 * this one implementation rather than a second copy.
 */

export const SSE_HEADERS = Object.freeze({
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  'Connection': 'keep-alive',
  'X-Accel-Buffering': 'no',
});

export const DEFAULT_HEARTBEAT_MS = 25000;

// pollInterval raised from 100ms -> 250ms (idle CPU investigation 2026-05-01).
// A source whose writers are atomic (tmp file + rename) can pass `false` and
// skip the ~0.5 s of settling this adds.
const DEFAULT_AWAIT_WRITE_FINISH = Object.freeze({ stabilityThreshold: 200, pollInterval: 250 });

/**
 * Build one snapshot source: compute + watchers + debounce, with no transport
 * knowledge. `start()` sends the initial snapshot and subscribes; `close()`
 * tears every subscription down and stops further snapshots.
 *
 * @param {object} opts { compute, watch, event, emitters, debounceMs }
 * @param {object} handlers { onSnapshot(payload), onError(message) }
 */
export function createSnapshotSource(opts, handlers) {
  const {
    compute,
    watch,
    event = 'change',
    emitters = [],
    debounceMs = 200,
    awaitWriteFinish = DEFAULT_AWAIT_WRITE_FINISH,
    ignored,
  } = opts;
  const { onSnapshot, onError } = handlers;

  if (typeof compute !== 'function') throw new Error('createSnapshotSource requires a compute function');
  if (typeof onSnapshot !== 'function') throw new Error('createSnapshotSource requires an onSnapshot handler');
  if (typeof onError !== 'function') throw new Error('createSnapshotSource requires an onError handler');

  let closed = false;
  let debounceTimer = null;
  let fileWatcher = null;
  const emitterSubs = []; // [{ emitter, event, handler }]

  async function sendSnapshot() {
    if (closed) return;
    let payload;
    try {
      payload = await compute();
    } catch (err) {
      // Reported as an ERROR, never as a snapshot, so the client's last-good
      // state is not clobbered by a failed recompute.
      onError(String((err && err.message) || err));
      return;
    }
    if (closed) return;
    onSnapshot(payload);
  }

  function scheduleSnapshot() {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      sendSnapshot();
    }, debounceMs);
  }

  function subscribeEmitter(em, ev) {
    em.on(ev, scheduleSnapshot);
    emitterSubs.push({ emitter: em, event: ev, handler: scheduleSnapshot });
  }

  function start() {
    // Initial snapshot
    sendSnapshot();

    if (watch instanceof EventEmitter) {
      subscribeEmitter(watch, event);
    } else if (Array.isArray(watch) && watch.length > 0) {
      // Lazy-load chokidar so sources without file watching do not pay the cost
      import('chokidar').then(({ default: chokidar }) => {
        if (closed) return;
        const w = chokidar.watch(watch, {
          ignoreInitial: true,
          persistent: true,
          awaitWriteFinish,
          ...(ignored ? { ignored } : {}),
        });
        // Re-check after watch() returns: the source may have closed during the
        // import microtask, in which case close() already ran with
        // fileWatcher === null and will not close this one.
        if (closed) { w.close().catch(() => {}); return; }
        fileWatcher = w;
        fileWatcher
          .on('add', scheduleSnapshot)
          .on('change', scheduleSnapshot)
          .on('unlink', scheduleSnapshot)
          .on('addDir', scheduleSnapshot)
          .on('unlinkDir', scheduleSnapshot)
          .on('error', () => { /* keep stream alive on transient fs errors */ });
      }).catch(() => { /* chokidar unavailable -- source remains initial-snapshot-only */ });
    }

    // Additional emitters (for sources that watch both fs AND an emitter)
    for (const e of emitters) {
      if (e && e.emitter instanceof EventEmitter) {
        subscribeEmitter(e.emitter, e.event || 'change');
      }
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    for (const sub of emitterSubs) sub.emitter.off(sub.event, sub.handler);
    emitterSubs.length = 0;
    if (fileWatcher) { fileWatcher.close().catch(() => {}); fileWatcher = null; }
  }

  return { start, close };
}

export function setupSnapshotSSE(req, res, opts) {
  const { heartbeatMs = DEFAULT_HEARTBEAT_MS, ...sourceOpts } = opts;

  res.writeHead(200, { ...SSE_HEADERS });

  let closed = false;
  const write = (chunk) => { if (!closed) res.write(chunk); };

  const source = createSnapshotSource(sourceOpts, {
    onSnapshot: (payload) => write(`data: ${JSON.stringify(payload)}\n\n`),
    // Send errors as a NAMED SSE event so EventSource.onmessage does not
    // receive them and clobber the last-good snapshot in client state.
    onError: (message) => write(`event: snapshot_error\ndata: ${JSON.stringify({ message })}\n\n`),
  });
  source.start();

  const heartbeat = setInterval(() => write(`: heartbeat ${Date.now()}\n\n`), heartbeatMs);

  req.on('close', () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    source.close();
  });
}
