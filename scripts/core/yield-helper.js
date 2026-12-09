/**
 * Time-budget yield helper. Lets a long-running synchronous loop give
 * the Node event loop a chance to handle pending I/O, timers, and
 * AbortSignal events.
 *
 * Pattern (per the official Node "Don't Block the Event Loop" guide):
 * use a 10 ms time budget per slice, yield via `setImmediate`, repeat.
 * Per-iteration yields measurably hurt throughput (libuv 1.45+
 * regression noted in the Platformatic blog "The dangers of
 * setImmediate"); 10 ms gives ~100 Hz responsiveness with negligible
 * throughput cost.
 */

const DEFAULT_BUDGET_MS = 10;

/**
 * @returns {{ tick: () => Promise<void>, reset: () => void }}
 *
 * Usage:
 *   const yielder = createYielder();
 *   for (const item of items) {
 *     doWork(item);
 *     await yielder.tick();   // yields if budget elapsed, else fast-path
 *   }
 */
export function createYielder(budgetMs = DEFAULT_BUDGET_MS) {
  let last = Date.now();
  return {
    async tick() {
      const now = Date.now();
      if (now - last >= budgetMs) {
        await new Promise(r => setImmediate(r));
        last = Date.now();
      }
    },
    reset() {
      last = Date.now();
    },
  };
}

/**
 * Single-shot yield. Use sparingly between distinct phases of work
 * (e.g., after extraction, after merge, before embedding) where a
 * loop-internal yielder is overkill.
 */
export function yieldOnce() {
  return new Promise(r => setImmediate(r));
}

/**
 * Throw an AbortError if the signal is aborted. Cheap to call in tight
 * loops; intended to be checked between phases or at yield points.
 *
 * @param {AbortSignal | null | undefined} signal
 */
export function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
}
