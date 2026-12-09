/**
 * Memory index HOST: the child-process entry that owns ONE MemoryIndex.
 *
 * Started by `memory-index-proxy.js` with `child_process.fork(<this file>, [memoryDir])`
 * and its IPC channel; it answers `{id, method, args}` with `{id, ok, value | error,
 * state}` and never touches the parent's event loop. It imports only .js modules,
 * so it needs no tsx loader.
 *
 * - The message listener is attached before anything heavy loads, so a shutdown
 *   sent while the index is still importing is honoured.
 * - `{type: 'shutdown'}`: stop accepting work, close the index (aborts a graph
 *   rebuild), give in-flight calls a bounded time to settle, exit. The proxy kills
 *   this process if it does not exit within its own (longer) grace period.
 * - The IPC channel closing means the parent is gone: exit at once, so no host
 *   outlives the process that started it.
 *
 * SINGLE WRITER (C2). At start the host takes the machine-wide writer lease
 * (`core/locks.js#acquireIndexWriterLease`, `MEMORY/.index-writer.lock`) and
 * opens a WRITER index. A live lease held by someone else means it opens a READER
 * and retries on an interval -- it never fights. `onLost` (a heartbeat found
 * another token, e.g. after a >30 s event-loop stall) swaps in a reader at once
 * and stops the old writer at its next safe point, so a mutation arriving after
 * it is refused by the reader; the retry loop reacquires when the lease frees up
 * and then runs a catch-up sync. The lease is released on shutdown. Role and lease
 * state ride on every reply and on an unsolicited `{type: 'state'}` message.
 * Argv: `[memoryDir, --owner=<label>]`. Env (tests): MEMORY_HOST_LEASE_HEARTBEAT_MS,
 * MEMORY_HOST_LEASE_RETRY_MS.
 */
import { MEMORY_INDEX_METHODS, LONG, NOTIFY, READ, WRITE } from './memory-index-proxy.js';
import { acquireIndexWriterLease, readIndexWriterLease } from './locks.js';

const DRAIN_MS = 8_000;

const memoryDir = process.argv[2];
if (!memoryDir || typeof process.send !== 'function') {
  console.error('[memory-host] usage: fork(memory-index-host.js, [memoryDir]) with an IPC channel');
  process.exit(2);
}

const ownerArg = process.argv.slice(3).find((a) => a.startsWith('--owner='));
const OWNER = `${ownerArg ? ownerArg.slice('--owner='.length) : 'memory host'} (memory host pid ${process.pid})`;
const HEARTBEAT_MS = Number(process.env.MEMORY_HOST_LEASE_HEARTBEAT_MS) || undefined;
const RETRY_MS = Number(process.env.MEMORY_HOST_LEASE_RETRY_MS) || 15_000;

let index = null;
let indexPromise = null;
let MemoryIndexClass = null;
let stopping = false;
const inflight = new Set();

let lease = null;
let retryTimer = null;
const writer = { role: 'reader', held: false, lost: false, lostAt: null, reacquiredAt: null, holder: null };

function snapshot() {
  return {
    filesIndexed: index?.hashCache?.size ?? 0,
    writer: { ...writer },
    index: index ? index.getStatus() : null,
  };
}

function publishState() {
  try { process.send({ type: 'state', state: snapshot() }); } catch { /* channel closing */ }
}

/** Try to take the lease. True on success; false (holder recorded) when someone else holds it. */
function tryAcquire() {
  try {
    lease = acquireIndexWriterLease(memoryDir, OWNER, { heartbeatMs: HEARTBEAT_MS, onLost });
  } catch (err) {
    if (err.code !== 'INDEX_WRITER_HELD') throw err;
    writer.holder = err.holder ? { owner: err.holder.owner, pid: err.holder.pid } : null;
    return false;
  }
  writer.role = 'writer';
  writer.held = true;
  writer.holder = null;
  return true;
}

function scheduleRetry() {
  if (retryTimer || stopping) return;
  retryTimer = setInterval(() => {
    if (stopping || lease) return;
    let got;
    try { got = tryAcquire(); } catch (err) { console.error('[memory-host] lease retry failed:', err.message); return; }
    if (!got) { publishState(); return; }
    clearInterval(retryTimer);
    retryTimer = null;
    becomeWriter();
  }, RETRY_MS);
  retryTimer.unref();
}

function becomeWriter() {
  const old = index;
  index = new MemoryIndexClass(memoryDir, { mode: 'writer' });
  indexPromise = Promise.resolve(index);
  writer.reacquiredAt = Date.now();
  writer.lost = false;
  console.error(`[memory-host] writer lease acquired (${OWNER}); running a catch-up sync`);
  try { old?.close(); } catch { /* reader: nothing to release */ }
  publishState();
  // Whatever the previous holder wrote (or missed) while we were a reader.
  index.sync().catch((err) => console.error('[memory-host] catch-up sync failed:', err.message));
}

/** The heartbeat found another token: stop writing NOW, keep serving reads, keep trying. */
function onLost() {
  const now = readIndexWriterLease(memoryDir);
  console.error(`[memory-host] WRITER LEASE LOST to ${now?.owner || 'another process'} (pid ${now?.pid}); `
    + 'mutations are refused until it is reacquired');
  lease = null;
  writer.role = 'reader';
  writer.held = false;
  writer.lost = true;
  writer.lostAt = Date.now();
  writer.holder = now ? { owner: now.owner, pid: now.pid } : null;
  const old = index;
  // Swap BEFORE stopping the old writer: a call that arrives from here on gets the reader.
  index = new MemoryIndexClass(memoryDir, { mode: 'reader' });
  indexPromise = Promise.resolve(index);
  if (old) old.stop({ timeoutMs: DRAIN_MS }).catch(() => {});
  scheduleRetry();
  publishState();
}

function loadIndex() {
  indexPromise ??= import('./memory-index.js').then(({ MemoryIndex }) => {
    MemoryIndexClass = MemoryIndex;
    const isWriter = tryAcquire();
    if (!isWriter) {
      console.error(`[memory-host] writer lease is held by ${writer.holder?.owner || 'another process'}; running as a reader and retrying`);
      scheduleRetry();
    }
    index = new MemoryIndex(memoryDir, { mode: isWriter ? 'writer' : 'reader' });
    publishState();
    return index;
  });
  return indexPromise;
}

/** Sets are the one non-JSON value a caller uses; structured clone carries them. */
const CLONE_NATIVE = new Set(['_supersededEntityIds']);

/**
 * What crosses IPC is exactly what the callers already put through `res.json` or a
 * tool result: JSON, minus the embedding vectors, which stay in the child. (A row
 * read from LanceDB carries its `vector`; without this it would ride along as a
 * 384-float array on every entity, or as an Arrow object that does not clone.)
 */
function toTransferable(method, value) {
  if (value === undefined || CLONE_NATIVE.has(method)) return value;
  return JSON.parse(JSON.stringify(value, (key, val) => (key === 'vector' ? undefined : val)));
}

function send(payload) {
  try {
    process.send({ ...payload, state: snapshot() });
  } catch (err) {
    console.error('[memory-host] reply failed:', err.message);
  }
}

function serializeError(err) {
  return { name: err?.name || 'Error', message: err?.message || String(err), stack: err?.stack };
}

async function handleCall({ id, method, args }) {
  const kind = MEMORY_INDEX_METHODS[method];
  if (![READ, WRITE, LONG].includes(kind)) {
    send({ id, ok: false, error: { name: 'Error', message: `memory host: "${method}" is not an RPC method` } });
    return;
  }
  if (stopping) {
    send({ id, ok: false, error: { name: 'Error', message: 'memory host is shutting down' } });
    return;
  }
  const work = (async () => {
    const idx = await loadIndex();
    return toTransferable(method, await idx[method](...args));
  })();
  inflight.add(work);
  try {
    send({ id, ok: true, value: await work });
  } catch (err) {
    send({ id, ok: false, error: serializeError(err) });
  } finally {
    inflight.delete(work);
  }
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
  try {
    if (index) index.close();
    const drained = Promise.allSettled([...inflight]);
    await Promise.race([drained, new Promise((resolve) => setTimeout(resolve, DRAIN_MS))]);
  } finally {
    try { lease?.release(); } catch { /* best effort: it goes stale in 30 s anyway */ }
    process.exit(0);
  }
}

process.on('message', (/** @type {any} */ msg) => {
  if (!msg) return;
  if (msg.type === 'shutdown') { void shutdown(); return; }
  if (MEMORY_INDEX_METHODS[msg.method] === NOTIFY) {
    // A reader host has no dirty flag to set; the writer's watcher sees the file itself.
    if (msg.method === 'markDirty' && writer.role !== 'writer') return;
    loadIndex().then((idx) => idx[msg.method](...(msg.args || [])))
      .catch((err) => console.error(`[memory-host] ${msg.method} failed:`, err.message));
    return;
  }
  void handleCall(msg);
});

process.on('disconnect', () => {
  try { lease?.release(); } catch { /* goes stale */ }
  process.exit(0);
});

// Take the lease at start, not on the first call: the writer is elected the moment
// the host exists.
loadIndex().catch((err) => console.error('[memory-host] start failed:', err.message));
