/**
 * How every process OTHER than the dashboard's memory host touches the memory
 * index: read-only, with mutations sent to the one writer (C2 of
 * `docs/plans/2026-09-29-memory-robustness.md`).
 *
 * - `withWriterLease(memDir, owner, fn)`: take the writer lease, hand `fn` a WRITER
 *   `MemoryIndex`, then stop it and release. Throws `INDEX_WRITER_HELD` (fail fast)
 *   when a live writer exists. A stop that times out KEEPS the lease (the write is
 *   still running; releasing would allow a second writer).
 * - `syncIfNoLiveWriter`: a CLI-style run (supervisor with the dashboard down) syncs
 *   under the lease; with a live writer it skips, because that writer keeps the
 *   index current.
 * - `RoutedReaderIndex`: what `pi-mcp-server`, the supervisor and automation steps
 *   hold. Reads go to an in-process READER index (no host child, no watcher, no
 *   sync). `enrichDocument` / `enrichAll` are the mutators tools call: with a live
 *   writer they go to the dashboard's loopback `/api/memory/graph/enrich`; with none
 *   the process takes the lease for that one call. `markDirty` is a no-op (the
 *   writer's watcher sees the file). Every other mutator reaches the reader, which
 *   throws its "read-only; the writer is <owner>" error -- there is no route for it.
 */
import { MemoryIndex } from './memory-index.js';
import { MEMORY_INDEX_METHODS, NOTIFY, CLOSE } from './memory-index-proxy.js';
import { acquireIndexWriterLease, readIndexWriterLease } from './locks.js';
import { withLocalAuth } from './local-token.js';

const defaultLog = (line) => console.error(line);

/**
 * @template T
 * @param {string} memDir
 * @param {string} owner
 * @param {(idx: MemoryIndex) => Promise<T>} fn
 * @param {{ log?: (line: string) => void, stopTimeoutMs?: number, onLost?: () => void }} [opts]
 * @returns {Promise<T>}
 */
export async function withWriterLease(memDir, owner, fn, { log = defaultLog, stopTimeoutMs = 30_000, onLost } = {}) {
  /** @type {MemoryIndex | null} */
  let idx = null;
  const lease = acquireIndexWriterLease(memDir, owner, {
    onLost: () => {
      log(`[memory-index] writer lease LOST while ${owner} was writing; stopping`);
      idx?.stop({ timeoutMs: 5_000 }).catch(() => {});
      onLost?.();
    },
  });
  idx = new MemoryIndex(memDir, { mode: 'writer' });
  try {
    return await fn(idx);
  } finally {
    let idle = true;
    try { idle = (await idx.stop({ timeoutMs: stopTimeoutMs })).state === 'idle'; } catch { /* stopping anyway */ }
    if (idle) lease.release();
    else log(`[memory-index] ${owner} could not stop its write within ${stopTimeoutMs}ms; keeping the writer lease until this process exits`);
  }
}

/**
 * @param {string} memDir
 * @param {string} owner
 * @param {{ log?: (line: string) => void }} [opts]
 * @returns {Promise<{ skipped: boolean, holder?: object | null }>}
 */
export async function syncIfNoLiveWriter(memDir, owner, { log = defaultLog } = {}) {
  const lease = readIndexWriterLease(memDir);
  if (lease && lease.alive) {
    log(`[memory-index] sync skipped: ${lease.owner || 'a writer'} (pid ${lease.pid}) holds the writer lease and keeps the index current`);
    return { skipped: true, holder: lease };
  }
  try {
    await withWriterLease(memDir, owner, (idx) => idx.sync(), { log });
    return { skipped: false };
  } catch (err) {
    if (err.code === 'INDEX_WRITER_HELD') {
      log(`[memory-index] sync skipped: ${err.holder?.owner || 'another process'} took the writer lease first`);
      return { skipped: true, holder: err.holder ?? null };
    }
    throw err;
  }
}

/** Mutators a reader process can still get done, and the loopback request body for each. */
const DASHBOARD_ROUTES = Object.freeze({
  enrichDocument: { path: '/api/memory/graph/enrich', body: (file) => ({ file }) },
  enrichAll: { path: '/api/memory/graph/enrich', body: () => ({ all: true }) },
});

export class RoutedReaderIndex {
  /**
   * @param {string} memoryDir
   * @param {object} [opts]
   * @param {string} [opts.owner] lease label when this process takes the lease itself
   * @param {string} [opts.baseUrl] dashboard origin (default: same expression as settings_set)
   * @param {typeof fetch} [opts.fetchFn]
   * @param {(line: string) => void} [opts.log]
   */
  constructor(memoryDir, opts = {}) {
    this.memoryDir = memoryDir;
    this._owner = opts.owner || `${process.title || 'process'} pid ${process.pid}`;
    this._baseUrl = opts.baseUrl || `http://127.0.0.1:${process.env.PORT || 3001}`;
    this._fetch = withLocalAuth(opts.fetchFn || globalThis.fetch, { dataRoot: opts.dataRoot });
    this._log = opts.log || defaultLog;
    this._reader = new MemoryIndex(memoryDir, { mode: 'reader' });
  }

  get closed() { return this._reader._closed; }
  get syncing() { return false; }
  get mode() { return 'reader'; }

  /** Same shape as MemoryIndexProxy#status(), for the status route. */
  status() {
    return {
      alive: !this.closed, pid: process.pid, pending: 0, syncing: false, filesIndexed: 0,
      lastSyncCompletedAt: 0, lastError: null, restarts: 0, closed: this.closed,
      writer: { role: 'reader', held: false }, index: this._reader.getStatus(),
    };
  }

  markDirty() { /* the writer's file watcher sees the change */ }

  close() {
    this._reader.close();
    return Promise.resolve();
  }

  /** One mutation, sent to the live writer, or done under a lease this process takes for it. */
  async _routed(method, args) {
    const lease = readIndexWriterLease(this.memoryDir);
    if (lease && lease.alive) return this._viaDashboard(method, args, lease);
    try {
      return await withWriterLease(this.memoryDir, this._owner, (idx) => idx[method](...args), { log: this._log });
    } catch (err) {
      if (err.code === 'INDEX_WRITER_HELD') return this._viaDashboard(method, args, err.holder);
      throw err;
    }
  }

  async _viaDashboard(method, args, holder) {
    const route = DASHBOARD_ROUTES[method];
    const url = `${this._baseUrl}${route.path}`;
    const who = `${holder?.owner || 'the writer'} (pid ${holder?.pid})`;
    let res;
    try {
      res = await this._fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(route.body(...args)),
      });
    } catch (err) {
      throw new Error(`${method}: ${who} holds the memory writer lease but the dashboard at ${url} is unreachable: ${err.message}. Nothing was changed.`);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method}: the writer (${who}) refused it (${res.status}): ${body.error || 'unknown error'}`);
    return body;
  }
}

// Reads and unrouted mutators go straight to the reader; routed mutators go through _routed.
for (const method of Object.keys(MEMORY_INDEX_METHODS)) {
  const kind = MEMORY_INDEX_METHODS[method];
  if (kind === NOTIFY || kind === CLOSE) continue;
  RoutedReaderIndex.prototype[method] = DASHBOARD_ROUTES[method]
    ? function (...args) { return this._routed(method, args); }
    : function (...args) { return this._reader[method](...args); };
}

/**
 * @param {string} memoryDir
 * @param {ConstructorParameters<typeof RoutedReaderIndex>[1]} [opts]
 * @returns {RoutedReaderIndex & Pick<MemoryIndex, 'search'|'graphSearch'|'getEntity'|'findPath'|'getGraphStats'|'getFullGraph'|'analyzeGraph'|'getEntityImpact'|'getAllEntities'|'_supersededEntityIds'|'updateEntity'|'supersedeEntity'|'supersedeRelationship'|'deleteEntity'|'addRelationship'|'updateRelationship'|'deleteRelationship'|'enrichDocument'|'sync'|'compact'|'compactIfDue'|'enrichAll'>}
 */
export function createRoutedReader(memoryDir, opts) {
  return /** @type {any} */ (new RoutedReaderIndex(memoryDir, opts));
}
