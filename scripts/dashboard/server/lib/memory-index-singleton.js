/**
 * Lazy wrapper around the memory index for the dashboard server.
 * Includes a chokidar file watcher for near-real-time incremental re-indexing.
 *
 * ROLE (C2, single writer). Exactly one process mutates a data root's index: the
 * dashboard, which declares `configureMemoryIndexRole('writer-host')` at its one boot
 * site. There the MemoryIndex lives in a CHILD PROCESS (core/memory-index-host.js,
 * which holds the writer lease); callers get a `MemoryIndexProxy` with the same async
 * method surface, so a full graph rebuild can never block this process's event loop.
 * The watcher stays here and triggers `sync` over the proxy.
 * EVERY OTHER process that imports this module is a `reader` (the default): an
 * in-process reader index (core/memory-index-access.js) with no host child, no
 * watcher and no sync; its tools' mutations go to the writer.
 *
 * Avoids startup cost -- the child starts on the first call, and LanceDB and the
 * embedding model load on first .sync() or .search() inside it.
 */
import { createMemoryIndexClient } from '../../../core/memory-index-proxy.js';
import { makeWatcherIgnore, makeAgentsWatcherIgnore } from '../../../core/memory-file-scanner.js';
import { AGENT_SOURCE_DIR } from '../../../core/memory-scope.js';
import { createRoutedReader } from '../../../core/memory-index-access.js';
import { readIndexWriterLease } from '../../../core/locks.js';
import { terminateMemoryIndexWorker } from '../../../core/embed-worker-client.js';
import path from 'path';
import { readAdvancedSettings } from '../../../core/file-ops.js';
import { attachWatcherDiagnostic } from './watcher-diagnostic.js';

let memoryIndexRole = 'reader';

/**
 * Declare this process's role. Call ONCE, at the process's boot site, before the
 * first `getSharedMemoryIndex`. 'writer-host' = the dashboard (memory host child,
 * lease, watcher, sync); 'reader' = everything else, and the default.
 * @param {'writer-host'|'reader'} role
 */
export function configureMemoryIndexRole(role) {
  if (role !== 'writer-host' && role !== 'reader') {
    throw new Error(`memory index role must be 'writer-host' or 'reader', got ${JSON.stringify(role)}`);
  }
  if (role !== memoryIndexRole && defaultManager.isInitialized) {
    throw new Error(`memory index role cannot change to '${role}': the shared index was already created as '${memoryIndexRole}'`);
  }
  memoryIndexRole = role;
}

export function getMemoryIndexRole() {
  return memoryIndexRole;
}

/**
 * MemoryIndexManager: owns the MemoryIndex instance, root path, and file watcher lifecycle.
 * Instantiable for multi-workspace isolation.
 */
export class MemoryIndexManager {
  constructor(projectRoot) {
    this.projectRoot = projectRoot;
    this._instance = null;
    this._instanceRoot = null;
    this._watcher = null;
    this._debounceTimer = null;
    this._lastSyncCompletedAt = 0;
    this._memDir = null;
  }

  get isInitialized() {
    return this._instance !== null;
  }

  /** True when the chokidar watcher is currently active. */
  get watcherEnabled() {
    return this._watcher !== null;
  }

  /**
   * Get or create the MemoryIndex for this workspace.
   * First call triggers a background sync and starts the file watcher
   * (unless `memory_index.auto_sync` is 'off' in advanced-settings.json).
   * @returns {import('../../../core/memory-index-proxy.js').MemoryIndexClient}
   */
  getOrCreate() {
    if (!this._instance) {
      this._instanceRoot = path.resolve(this.projectRoot);
      this._memDir = path.join(this.projectRoot, 'MEMORY');
      if (memoryIndexRole === 'reader') {
        // No host child, no initial sync, no watcher: the writer keeps the index current.
        this._instance = createRoutedReader(this._memDir);
        return this._instance;
      }
      this._instance = createMemoryIndexClient(this._memDir, { owner: `dashboard pid ${process.pid}` });
      // Trigger initial sync in background (non-blocking).
      // The completion stamp is recorded HERE as well as in the watcher.
      // Previously only the watcher set it, so a healthy server that indexed
      // everything at boot and then saw no file edits reported
      // `lastSyncCompletedAt: 0` forever -- which reads as "never indexed" and
      // is what sent a diagnosis of this very subsystem down the wrong path.
      const inst = this._instance;
      inst.sync()
        // A sync cut short by our own shutdown is not a failure worth a warning.
        .catch(err => { if (!inst.closed) console.warn('[MemoryIndex] Initial sync failed:', err.message); })
        .finally(() => { this._lastSyncCompletedAt = Date.now(); });
      // Start file watcher unless the user has disabled auto-sync.
      // Reading the setting per-call lets a server-side toggle take effect
      // for the next getOrCreate without restart -- though in practice
      // only the first call hits this branch (the instance is cached).
      if (this._isAutoSyncEnabled()) {
        this._startWatcher(this._memDir);
      } else {
        console.log('[MemoryIndex] Auto-sync disabled (memory_index.auto_sync=off). Watcher NOT started.');
      }
    }
    return this._instance;
  }

  /**
   * Read CONFIG/advanced-settings.json and return true unless the
   * memory_index.auto_sync setting explicitly says 'off'. Default ON
   * preserves existing behavior for installs that never touched the
   * setting.
   */
  _isAutoSyncEnabled() {
    try {
      const settings = readAdvancedSettings(this.projectRoot);
      const mi = settings && settings.memory_index;
      return !mi || mi.auto_sync !== 'off';
    } catch {
      return true;
    }
  }

  /**
   * Start watching MEMORY/ for file changes with debounced incremental sync.
   * Idempotent: re-entry while a watcher is active is a no-op.
   */
  async _startWatcher(memDir) {
    if (this._watcher) return;
    let chokidar;
    try {
      chokidar = await import('chokidar');
    } catch (e) {
      console.warn('[MemoryIndex] chokidar not available, file watcher disabled:', e.message);
      return;
    }

    // Debounce raised 2000 -> 60000 (idle-CPU investigation 2026-05-01).
    // A single MEMORY/*.md edit was triggering a 4-minute, ~1500 CPU-sec full
    // resync after only 2 seconds of stability. 60s lets typical editing
    // sessions coalesce into one sync; trade-off is up to 60s lag before
    // edits appear in graph search. MIN_INTERVAL prevents a sync that just
    // finished from immediately re-firing (covers any remaining write-back
    // amplification not caught by the ignore rule).
    const DEBOUNCE_MS = 60_000;
    const MIN_INTERVAL_MS = 60_000;

    const scheduleSync = () => {
      if (this._debounceTimer) clearTimeout(this._debounceTimer);
      // Wait at least DEBOUNCE_MS, and at least MIN_INTERVAL_MS since the
      // last completed sync. When sinceLast >= MIN_INTERVAL_MS the second
      // term is non-positive, so wait collapses to DEBOUNCE_MS.
      const sinceLast = Date.now() - this._lastSyncCompletedAt;
      const wait = Math.max(DEBOUNCE_MS, MIN_INTERVAL_MS - sinceLast);
      this._debounceTimer = setTimeout(async () => {
        this._debounceTimer = null;
        if (!this._instance || this._instance.closed) return;
        try {
          await this._instance.sync();
        } catch (e) {
          console.warn('[MemoryIndex] Watcher-triggered sync failed:', e.message);
        } finally {
          this._lastSyncCompletedAt = Date.now();
        }
      }, wait);
    };

    // pollInterval raised from chokidar default 100ms -> 250ms (idle CPU
    // investigation 2026-05-01); it applies per file awaiting write-finish.
    // The ignore rule is core's (memory-file-scanner.js#makeWatcherIgnore), and
    // it is a FUNCTION: chokidar 4 dropped glob-string support, so the array of
    // `**/`-globs this used to pass matched nothing at all. Measured on the live
    // root 2026-09-17, that left 109,376 of MEMORY's entries watched at one OS
    // handle each, in EVERY process that touches the index -- and one such
    // process is spawned per Claude-backend lane. With the function it is 1,425.
    const awf = { stabilityThreshold: 500, pollInterval: 250 };
    // Second root: AGENTS/ beside MEMORY/ (agent memory + each agent.md's `private` flag), with its
    // own ignore rule. Each matcher returns false for paths outside its own root.
    const agentsDir = path.join(path.dirname(path.resolve(memDir)), AGENT_SOURCE_DIR);
    const ignoreMemory = makeWatcherIgnore(memDir);
    const ignoreAgents = makeAgentsWatcherIgnore(agentsDir);
    this._watcher = chokidar.watch([memDir, agentsDir], {
      ignored: (candidate) => ignoreMemory(candidate) || ignoreAgents(candidate),
      ignoreInitial: true,
      persistent: true,
      awaitWriteFinish: awf,
    });

    this._watcher
      .on('add', scheduleSync)
      .on('change', scheduleSync)
      .on('unlink', scheduleSync)
      .on('error', (err) => {
        console.error('[MemoryIndex] File watcher error:', /** @type {Error} */ (err).message);
      });

    attachWatcherDiagnostic('MEMORY', this._watcher, awf);
    console.log('[MemoryIndex] File watcher started on MEMORY/ and AGENTS/');
  }

  /**
   * Enable the watcher (e.g. after the user flipped the setting back to 'on').
   * Lazy-creates the MemoryIndex if it has not been initialized yet so the
   * caller can flip the toggle without hitting search first.
   */
  async enableWatcher() {
    if (!this._instance) {
      this.getOrCreate();
      return; // getOrCreate already starts the watcher when setting is 'on'
    }
    if (memoryIndexRole === 'reader') return; // a reader never watches
    if (!this._watcher && this._memDir) {
      await this._startWatcher(this._memDir);
    }
  }

  /**
   * Stop the watcher. Pending debounced syncs are cancelled. The
   * MemoryIndex itself stays alive -- search-on-demand still works,
   * the embedder worker stays warm. Idempotent.
   */
  disableWatcher() {
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    if (this._watcher) {
      try { this._watcher.close(); } catch { /* already closed */ }
      this._watcher = null;
      console.log('[MemoryIndex] File watcher stopped.');
    }
  }

  /**
   * Snapshot of the current sync state for the /api/memory/sync/status endpoint.
   */
  getStatus() {
    const inst = this._instance;
    const host = inst ? inst.status() : null;
    return {
      initialized: !!inst,
      syncing: !!(host && host.syncing),
      lastSyncCompletedAt: this._lastSyncCompletedAt,
      filesIndexed: host ? host.filesIndexed : 0,
      autoSyncEnabled: this._isAutoSyncEnabled(),
      watcherActive: this.watcherEnabled,
      // WHICH directory this index is actually reading. Absent, a wrong binding
      // is indistinguishable from an unbuilt index: the endpoint said
      // `filesIndexed: 0` while a fully populated store sat on disk elsewhere,
      // and it took a filesystem hunt to tell those two apart.
      indexRoot: this._memDir || (this.projectRoot ? path.join(this.projectRoot, 'MEMORY') : null),
      boundRoot: this.projectRoot || null,
      // Single-writer: this process's role, and who holds MEMORY/.index-writer.lock
      // right now (null = nobody; alive=false = a stale corpse).
      role: memoryIndexRole,
      lease: this._memDir ? readIndexWriterLease(this._memDir) : null,
      // The memory host child process: alive, pid, pending calls, last error,
      // restart count. Null until the first getOrCreate().
      host,
    };
  }

  /**
   * Shut down the memory host and file watcher. Resolves once the child has
   * exited (gracefully, or killed after its grace period).
   * @returns {Promise<void>}
   */
  async shutdown() {
    const inst = this._instance;
    this._instance = null;
    this.disableWatcher();
    if (inst) await inst.close();
  }
}

// Default instance -- backwards compatible with existing imports
const defaultManager = new MemoryIndexManager('');

/**
 * Which root the shared index is bound to, given what is already bound and
 * what a caller is asking for. THE FIRST EXPLICIT BINDING WINS.
 *
 * Personal memory is DATA_ROOT-scoped, so whoever happens to call first must
 * not get to decide otherwise -- and one caller does ask with something else:
 * `bootstrapAgentSession` passes the WORKSPACE directory, so opening a
 * workspace in the dashboard used to rebind the user's whole memory to that
 * folder and quietly serve an empty index to chat, tasks, live-assist and
 * every subagent.
 *
 * @param {string|null} boundRoot - the root already bound, if any
 * @param {string} [requestedRoot]
 * @returns {{root: string, mismatch: boolean}}
 */
export function resolveMemoryRoot(boundRoot, requestedRoot) {
  if (!boundRoot) return { root: requestedRoot, mismatch: false };
  if (!requestedRoot) return { root: boundRoot, mismatch: false };
  // Compared RESOLVED: separators and trailing slashes differ per caller, and a
  // false mismatch is noise that teaches people to ignore the real one.
  const mismatch = path.resolve(requestedRoot) !== path.resolve(boundRoot);
  return { root: boundRoot, mismatch };
}

/**
 * Get or create the shared MemoryIndex singleton.
 * First call triggers a background sync (non-blocking) and starts the file watcher.
 * A caller asking for a DIFFERENT root is refused the rebind and told so.
 *
 * @param {string} projectRoot
 * @returns {import('../../../core/memory-index-proxy.js').MemoryIndexClient}
 */
export function getSharedMemoryIndex(projectRoot) {
  // Keyed on the BOUND ROOT, not on whether an instance exists yet. Keying on
  // `isInitialized` meant an early caller could still rebind the root before
  // anything had been constructed, which is exactly how a workspace took it.
  const { root, mismatch } = resolveMemoryRoot(defaultManager.projectRoot, projectRoot);
  if (mismatch) {
    console.warn(`[MemoryIndex] bound to ${path.resolve(defaultManager.projectRoot)}; refusing to rebind to ${path.resolve(projectRoot)}`);
  }
  defaultManager.projectRoot = root;
  return defaultManager.getOrCreate();
}

/**
 * Get the shared MemoryIndexManager (for routes that need to call
 * enableWatcher / disableWatcher / getStatus). Initializes the manager
 * with the given projectRoot if not yet bound.
 *
 * @param {string} projectRoot
 * @returns {MemoryIndexManager}
 */
export function getSharedMemoryIndexManager(projectRoot) {
  // Through resolveMemoryRoot, not a second hand-rolled copy of the same rule --
  // two copies of "the first binding wins" are two things that can disagree.
  // No mismatch warning here: every caller passes the server's PROJECT_ROOT,
  // and getSharedMemoryIndex is the door a workspace actually came in through.
  defaultManager.projectRoot = resolveMemoryRoot(defaultManager.projectRoot, projectRoot).root;
  return defaultManager;
}

/**
 * Shut down the shared memory index singleton (stops the memory host child
 * process + watcher) and terminate the embedding worker thread so it does not keep the
 * Node process alive after the dashboard exits. Async so callers can await a clean exit.
 * No-op if the singleton was never initialized.
 */
export async function shutdownSharedMemoryIndex() {
  if (defaultManager.isInitialized) {
    await defaultManager.shutdown();
  }
  // Terminate the worker even if the manager was never initialized -- it may
  // have been started by a non-singleton MemoryIndex instance in this process.
  try { await terminateMemoryIndexWorker(); } catch { /* already gone */ }
}
