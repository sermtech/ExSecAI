// The per-step form of the stall-aware hang deadline (core/live-deadline.js), shared
// by every speech engine. Layer L2: imports core only.
import { armLiveDeadline } from '../../../../../core/live-deadline.js';

export { armLiveDeadline };

/**
 * Apply the same stall-aware deadline to EACH step of an async iterable: if the
 * next item does not arrive within `budgetMs`, `onExpire()` runs (stop the
 * engine) and the iteration throws `makeError()`. Ending the iteration early
 * closes the source.
 * @template T
 * @param {AsyncIterable<T>} source
 * @param {number} budgetMs
 * @param {() => void} onExpire
 * @param {() => Error} makeError
 * @returns {AsyncGenerator<T>}
 */
export async function* deadlineEach(source, budgetMs, onExpire, makeError) {
  const it = source[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      /** @type {() => void} */
      let disarm = () => {};
      const expired = new Promise((_, reject) => {
        disarm = armLiveDeadline(budgetMs, () => {
          onExpire();
          reject(makeError());
        });
      });
      let step;
      // If the deadline wins, this next() settles later (rejected by onExpire's
      // abort) with nobody awaiting it; mark it handled.
      const next = it.next();
      next.catch(() => {});
      try {
        step = await Promise.race([next, expired]);
      } finally {
        disarm();
      }
      if (step.done) { finished = true; return; }
      yield step.value;
    }
  } finally {
    if (!finished) await it.return?.().catch(() => {});
  }
}
