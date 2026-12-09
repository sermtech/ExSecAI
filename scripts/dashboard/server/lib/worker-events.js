/**
 * worker-events.js -- a tiny in-process hub: a WORKER (thread, ralph loop, council,
 * subagent) has reached an end or a point that needs a person. The services that own
 * those workers emit here; lib/fleet-updates.js listens and tells the General Manager.
 * One module-level hub, because RalphLoopService is built per router AND per capability
 * call, so a per-instance callback would hear only some of the loops.
 *
 * An item is `{kind, name, handle, status, detail}`: `name` is what a human recognises
 * (thread title, loop name, council question), `handle` is `<kind>/...` as the fleet
 * overview prints handles, `status` is the worker's own status word.
 * A malformed item THROWS at the emitter; a listener that throws is logged and does not
 * stop the others or the worker's own state change.
 */

export const WORKER_KINDS = Object.freeze(['thread', 'ralph', 'council', 'subagent']);

const listeners = new Set();

const needText = (item, key) => {
  if (typeof item[key] !== 'string' || !item[key].trim()) {
    throw new Error(`worker event needs a non-empty string "${key}", got ${JSON.stringify(item[key])}`);
  }
};

/**
 * @param {{kind: string, name: string, handle: string, status: string, detail?: string}} item
 */
export function emitWorkerFinished(item) {
  if (!item || typeof item !== 'object') throw new Error('worker event must be an object');
  if (!WORKER_KINDS.includes(item.kind)) {
    throw new Error(`worker event kind must be one of ${WORKER_KINDS.join('|')}, got ${JSON.stringify(item.kind)}`);
  }
  for (const key of ['name', 'handle', 'status']) needText(item, key);
  if (!item.handle.startsWith(`${item.kind}/`)) {
    throw new Error(`worker event handle must start with "${item.kind}/", got ${JSON.stringify(item.handle)}`);
  }
  if (item.detail !== undefined && typeof item.detail !== 'string') throw new Error('worker event detail must be a string');
  const event = { kind: item.kind, name: item.name, handle: item.handle, status: item.status, detail: item.detail ?? '' };
  for (const fn of [...listeners]) {
    try { fn(event); } catch (err) { console.error(`[WorkerEvents] a listener failed on ${event.handle}:`, err.message); }
  }
}

/** @param {(item: object) => void} fn @returns {() => void} unsubscribe */
export function onWorkerFinished(fn) {
  if (typeof fn !== 'function') throw new Error('onWorkerFinished needs a function');
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
