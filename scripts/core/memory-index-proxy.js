/**
 * MemoryIndexProxy: the SAME async method surface callers use on `MemoryIndex`,
 * served by a CHILD PROCESS (`memory-index-host.js`) over the IPC channel.
 *
 * WHY A PROCESS: a full knowledge-graph rebuild blocked the dashboard's event
 * loop for 30 s twice (measured 2026-09-29), and a worker THREAD was rejected
 * because terminating a busy one kills the whole process (0xC0000409). A child
 * process is killable, its crashes are contained, and it is already the separate
 * process the single-writer lock assumes. See
 * `docs/plans/2026-09-29-memory-robustness.md` section B.
 *
 * CONTRACTS
 * - `MEMORY_INDEX_METHODS` is the ONE list of what crosses the boundary, with the
 *   deadline class of each. `test/memory-index-proxy-surface.test.js` fails when a
 *   caller in `scripts/` uses a method that is not on it.
 * - READ and WRITE calls carry a deadline and reject with `MemoryCallTimeoutError`;
 *   LONG calls (sync, compaction, enrichment) have none -- they are tracked, and
 *   callers must not await them on a request path. A timed-out call cannot be
 *   cancelled in the child; its late reply is ignored.
 * - A child exit (crash or kill) rejects every pending call with
 *   `MemoryHostExitedError`. The NEXT call starts a fresh child, after a back-off
 *   that doubles per consecutive unhealthy exit, so a crash loop cannot spin.
 * - Values cross IPC as JSON with the embedding `vector` fields dropped (they stay
 *   in the child); the one exception is a Set (`_supersededEntityIds`), which the
 *   channel's structured-clone ("advanced") serialization carries natively.
 * - The child is lazy (first call), and the channel is only ref'd while a call is
 *   pending, so an idle proxy never keeps its process alive; when the parent dies
 *   the child sees the channel close and exits.
 */
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { armLiveDeadline } from './live-deadline.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MEMORY_HOST_PATH = path.join(HERE, 'memory-index-host.js');

/** Deadline classes. `notify` = fire-and-forget, `close` = lifecycle (never an RPC). */
export const READ = 'read';
export const WRITE = 'write';
export const LONG = 'long';
export const NOTIFY = 'notify';
export const CLOSE = 'close';

/**
 * Every MemoryIndex method a caller may use through the proxy. Derived from the
 * callers of `getSharedMemoryIndex` / `MemoryIndexManager.getOrCreate()` in
 * `scripts/`: routes/content/memory.js, routes/realtime/chat.js, agent-bootstrap.js,
 * workspace-agent-manager.js, backends/pi-mcp-server.js (via shared-agent-tools.js),
 * supervisor/automation-llm.js (via agent-bootstrap.js) and supervisor.js (which
 * builds its own MemoryIndex but hands it to the same tools).
 */
export const MEMORY_INDEX_METHODS = Object.freeze({
  // reads
  search: READ,
  graphSearch: READ,
  getEntity: READ,
  findPath: READ,
  getGraphStats: READ,
  getFullGraph: READ,
  analyzeGraph: READ,
  getEntityImpact: READ,
  getAllEntities: READ,
  _supersededEntityIds: READ,
  // graph edits
  updateEntity: WRITE,
  supersedeEntity: WRITE,
  supersedeRelationship: WRITE,
  deleteEntity: WRITE,
  addRelationship: WRITE,
  updateRelationship: WRITE,
  deleteRelationship: WRITE,
  enrichDocument: WRITE,
  // long-running, tracked, no deadline
  sync: LONG,
  compact: LONG,
  compactIfDue: LONG,
  enrichAll: LONG,
  // fire-and-forget and lifecycle
  markDirty: NOTIFY,
  close: CLOSE,
});

export const DEFAULT_DEADLINES = Object.freeze({ [READ]: 10_000, [WRITE]: 60_000, [LONG]: 0 });
export const DEFAULT_BACKOFF = Object.freeze({ baseMs: 1_000, maxMs: 30_000, healthyMs: 60_000 });
export const DEFAULT_GRACE_MS = 10_000;

export class MemoryCallTimeoutError extends Error {
  constructor(method, ms) {
    super(`memory call ${method} exceeded ${ms}ms`);
    this.name = 'MemoryCallTimeoutError';
    this.method = method;
    this.deadlineMs = ms;
  }
}

/** True for the errors that mean the index could not answer, as opposed to a bug. */
export function isMemoryUnavailable(err) {
  return err instanceof MemoryCallTimeoutError
    || err instanceof MemoryHostExitedError
    || err instanceof MemoryProxyClosedError;
}

export class MemoryHostExitedError extends Error {
  constructor(method, code, signal) {
    super(`memory host exited (code=${code}, signal=${signal}) during ${method}`);
    this.name = 'MemoryHostExitedError';
    this.method = method;
    this.code = code;
    this.signal = signal;
  }
}

export class MemoryProxyClosedError extends Error {
  constructor(method) {
    super(`memory index proxy is closed (${method})`);
    this.name = 'MemoryProxyClosedError';
    this.method = method;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// stderr, never stdout: pi-mcp-server speaks MCP on stdout.
const defaultLog = (line) => console.error(line);

export class MemoryIndexProxy {
  /**
   * @param {string} memoryDir the MEMORY directory the host's MemoryIndex owns
   * @param {object} [opts]
   * @param {string} [opts.hostPath] child entry (tests point it at a fake)
   * @param {typeof fork} [opts.forkFn]
   * @param {(line: string) => void} [opts.log]
   * @param {Partial<Record<string, number>>} [opts.deadlines] per class, 0 = none
   * @param {{baseMs?: number, maxMs?: number, healthyMs?: number}} [opts.backoff]
   * @param {number} [opts.graceMs] shutdown grace before the child is killed
   * @param {string} [opts.owner] label the host writes into the writer lease ("dashboard pid 123")
   */
  constructor(memoryDir, opts = {}) {
    this.memoryDir = memoryDir;
    this._hostPath = opts.hostPath || MEMORY_HOST_PATH;
    this._forkFn = opts.forkFn || fork;
    this._log = opts.log || defaultLog;
    this._deadlines = { ...DEFAULT_DEADLINES, ...opts.deadlines };
    this._backoff = { ...DEFAULT_BACKOFF, ...opts.backoff };
    this._graceMs = opts.graceMs ?? DEFAULT_GRACE_MS;
    this._owner = opts.owner || null;
    this._hostState = null; // last {writer, index} the host reported

    this._child = null;
    this._starting = null;
    this._startedAt = 0;
    this._starts = 0;
    this._failures = 0;
    this._notBefore = 0;
    this._stopping = false;
    this._closed = false;
    this._closePromise = null;

    this._pending = new Map();
    this._nextId = 0;
    this._syncsInFlight = 0;
    this._filesIndexed = 0;
    this._lastSyncCompletedAt = 0;
    this._lastError = null;
  }

  get closed() { return this._closed; }

  /** True while a sync call is outstanding (tracked locally, so it is true the instant sync() is called). */
  get syncing() { return this._syncsInFlight > 0; }

  /** Synchronous snapshot for status endpoints. */
  status() {
    const child = this._child;
    return {
      alive: !!child && child.connected,
      pid: child ? child.pid : null,
      pending: this._pending.size,
      syncing: this.syncing,
      filesIndexed: this._filesIndexed,
      lastSyncCompletedAt: this._lastSyncCompletedAt,
      lastError: this._lastError,
      // Single-writer state from the host: role, lease held/lost, holder; and the
      // host index's own getStatus() (mode, activeOp, queued, lastError).
      writer: this._hostState?.writer ?? null,
      index: this._hostState?.index ?? null,
      restarts: Math.max(0, this._starts - 1),
      closed: this._closed,
    };
  }

  /**
   * Call one MemoryIndex method in the host.
   * @param {string} method a key of MEMORY_INDEX_METHODS
   * @param {any[]} [args] structured-cloneable
   * @param {{deadlineMs?: number}} [options] per-call override; 0 = no deadline
   */
  call(method, args = [], { deadlineMs } = {}) {
    const kind = MEMORY_INDEX_METHODS[method];
    if (kind === undefined || kind === NOTIFY || kind === CLOSE) {
      return Promise.reject(new Error(`memory index proxy: "${method}" is not an RPC method`));
    }
    if (this._closed) return Promise.reject(new MemoryProxyClosedError(method));
    return new Promise((resolve, reject) => {
      const id = ++this._nextId;
      const ms = deadlineMs === undefined ? this._deadlines[kind] : deadlineMs;
      const entry = { method, resolve, reject, disarm: null };
      if (method === 'sync') this._syncsInFlight++;
      if (ms > 0) {
        entry.disarm = armLiveDeadline(ms, () => {
          this._log(`[memory-host] ${method} timed out after ${ms}ms awake (pid=${this._child?.pid}, pending=${this._pending.size})`);
          this._settle(id, new MemoryCallTimeoutError(method, ms));
        });
      }
      this._pending.set(id, entry);
      this._refChannel();
      this._ensureChild().then(
        (child) => {
          if (!this._pending.has(id)) return; // settled while the child was starting
          try {
            child.send({ id, method, args }, (err) => { if (err) this._settle(id, err); });
          } catch (err) {
            this._settle(id, err);
          }
        },
        (err) => this._settle(id, err),
      );
    });
  }

  /**
   * Fire-and-forget. Dropped when no child is running: a host that has not
   * started yet will read the file state itself on its first sync.
   */
  markDirty() {
    const child = this._child;
    if (!child || !child.connected) return;
    try { child.send({ method: 'markDirty', args: [] }); } catch { /* channel closing */ }
  }

  /**
   * Ask the host to finish or abort its work and exit; kill it after the grace
   * period. Idempotent. Pending calls that the host does not answer in time are
   * rejected by the exit.
   */
  close() {
    if (this._closePromise) return this._closePromise;
    this._closed = true;
    this._closePromise = this._shutdown();
    return this._closePromise;
  }

  async _shutdown() {
    const child = this._child;
    if (!child) {
      // Nothing running: calls waiting for a start will never get one.
      for (const id of [...this._pending.keys()]) this._settle(id, new MemoryProxyClosedError('pending'));
      return;
    }
    this._stopping = true;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try { child.send({ type: 'shutdown' }); } catch { /* already gone */ }
    const graceful = await Promise.race([exited.then(() => true), sleep(this._graceMs).then(() => false)]);
    if (!graceful) {
      this._log(`[memory-host] pid=${child.pid} did not exit within ${this._graceMs}ms of shutdown; killing`);
      child.kill();
      await exited;
    }
  }

  _backoffRemaining() {
    return Math.max(0, this._notBefore - Date.now());
  }

  _ensureChild() {
    if (this._child) return Promise.resolve(this._child);
    if (!this._starting) {
      this._starting = this._start().finally(() => { this._starting = null; });
    }
    return this._starting;
  }

  async _start() {
    const wait = this._backoffRemaining();
    if (wait > 0) {
      this._log(`[memory-host] restart delayed ${wait}ms (${this._failures} consecutive unhealthy exits)`);
      await sleep(wait);
    }
    if (this._closed) throw new MemoryProxyClosedError('start');
    const child = this._forkFn(this._hostPath, this._owner ? [this.memoryDir, `--owner=${this._owner}`] : [this.memoryDir], {
      // The host imports only .js, so it does not need the parent's tsx loader.
      execArgv: [],
      serialization: 'advanced',
      // Piped so a blocked console in the parent can never stall the host, and so
      // the host's logs can never land on an MCP stdout.
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this._child = child;
    this._startedAt = Date.now();
    this._starts++;
    this._log(`[memory-host] started pid=${child.pid} (start #${this._starts})`);

    child.on('message', (msg) => this._onMessage(msg));
    child.on('exit', (code, signal) => this._onExit(child, code, signal));
    child.on('error', (err) => {
      this._lastError = `memory host error: ${err.message}`;
      this._log(`[memory-host] ${this._lastError}`);
      // A spawn failure never emits 'exit'; a live child's send/kill errors do not end it.
      if (child.pid === undefined) this._onExit(child, null, null);
    });
    for (const { stream, label } of [{ stream: child.stdout, label: 'out' }, { stream: child.stderr, label: 'err' }]) {
      if (!stream) continue;
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        for (const line of chunk.split(/\r?\n/)) if (line) this._log(`[memory-host:${label}] ${line}`);
      });
      /** @type {any} */ (stream).unref();
    }
    child.unref();
    this._refChannel();
    return child;
  }

  _onMessage(msg) {
    if (msg && msg.state && typeof msg.state.filesIndexed === 'number') {
      this._filesIndexed = msg.state.filesIndexed;
      this._hostState = msg.state;
    }
    if (!msg || typeof msg.id !== 'number') return;
    if (msg.ok) {
      this._settle(msg.id, null, msg.value);
      return;
    }
    const src = msg.error || {};
    const err = new Error(src.message || 'memory host call failed');
    err.name = src.name || 'Error';
    Object.assign(err, { hostStack: src.stack });
    this._settle(msg.id, err);
  }

  _onExit(child, code, signal) {
    if (this._child !== child) return; // already handled
    this._child = null;
    this._hostState = null;
    const expected = this._stopping;
    this._log(`[memory-host] exited pid=${child.pid} code=${code} signal=${signal}${expected ? ' (requested)' : ''}`);
    if (!expected) {
      this._lastError = `memory host exited (code=${code}, signal=${signal})`;
      const healthy = Date.now() - this._startedAt >= this._backoff.healthyMs;
      this._failures = healthy ? 0 : this._failures + 1;
      const delay = this._failures === 0
        ? 0
        : Math.min(this._backoff.baseMs * 2 ** (this._failures - 1), this._backoff.maxMs);
      this._notBefore = Date.now() + delay;
    }
    for (const [id, entry] of [...this._pending]) {
      this._settle(id, new MemoryHostExitedError(entry.method, code, signal));
    }
  }

  /** The one place a pending call ends: timer, bookkeeping, then the promise. */
  _settle(id, err, value) {
    const entry = this._pending.get(id);
    if (!entry) return;
    this._pending.delete(id);
    entry.disarm?.();
    if (entry.method === 'sync') {
      this._syncsInFlight--;
      this._lastSyncCompletedAt = Date.now();
      if (err) this._lastError = `sync failed: ${err.message}`;
    }
    this._refChannel();
    if (err) entry.reject(err); else entry.resolve(value);
  }

  /** Keep the parent alive only while a call awaits an answer. */
  _refChannel() {
    const child = this._child;
    const channel = child && child.channel;
    if (!channel) return;
    if (this._pending.size > 0) channel.ref(); else channel.unref();
  }
}

// One thin method per RPC name, so callers see the same surface as MemoryIndex.
for (const [method, kind] of Object.entries(MEMORY_INDEX_METHODS)) {
  if (kind === NOTIFY || kind === CLOSE) continue;
  MemoryIndexProxy.prototype[method] = function (...args) {
    return this.call(method, args);
  };
}

/**
 * The proxy's generated RPC methods have exactly MemoryIndex's signatures. Declared
 * here because the loop above is invisible to the type checker, and callers are
 * type-checked against MemoryIndex today.
 * @typedef {'search'|'graphSearch'|'getEntity'|'findPath'|'getGraphStats'|'getFullGraph'|'analyzeGraph'|'getEntityImpact'|'getAllEntities'|'_supersededEntityIds'|'updateEntity'|'supersedeEntity'|'supersedeRelationship'|'deleteEntity'|'addRelationship'|'updateRelationship'|'deleteRelationship'|'enrichDocument'|'sync'|'compact'|'compactIfDue'|'enrichAll'} MemoryRpcMethod
 * @typedef {MemoryIndexProxy & Pick<import('./memory-index.js').MemoryIndex, MemoryRpcMethod>} MemoryIndexClient
 */

/**
 * Build a proxy typed with the MemoryIndex surface.
 * @param {string} memoryDir
 * @param {ConstructorParameters<typeof MemoryIndexProxy>[1]} [opts]
 * @returns {MemoryIndexClient}
 */
export function createMemoryIndexClient(memoryDir, opts) {
  return /** @type {MemoryIndexClient} */ (new MemoryIndexProxy(memoryDir, opts));
}
