/**
 * capture-lock.js -- one pass of a kind per capture, across ALL callers.
 *
 * Used twice, for the same reason both times. ORGANIZING: two concurrent passes
 * each read the same `organizedThroughMs`, ask the agent for the same span and
 * append the same block twice. TRANSCRIBING: two passes plan from the same
 * watermark, decode the same windows and append both sets of rows, doubling the
 * transcript at the overlap -- which is the one outcome the whole time-based
 * dedup exists to prevent.
 *
 * Each kind gets its OWN instance: transcribing and organizing one capture at
 * the same time is fine (the organizer stops at the transcription watermark by
 * design), and sharing one lock would serialise them for nothing.
 *
 * It is a module rather than a `Set` inside a router because that is exactly the
 * bug it closes: the route had its own set and the scheduler its own boolean, so
 * each was correct about itself and neither knew about the other.
 *
 * In-process only, deliberately. There is one server; a file lock would add a
 * failure mode (a stale lock after a kill) to prevent something that cannot
 * happen.
 */

/**
 * @returns {{run: <T>(id: string, work: () => Promise<T>) => Promise<T|null>,
 *            isBusy: (id: string) => boolean}}
 */
export function createCaptureLock() {
  const busy = new Set();

  return {
    /**
     * Run `work` for this capture, or answer null if a pass is already running.
     *
     * null rather than a throw or a queue: the caller decides what "already
     * running" means to it -- a route answers 409, the scheduler moves on to
     * the next capture -- and neither wants a second pass to happen later.
     */
    async run(id, work) {
      if (busy.has(id)) return null;
      busy.add(id);
      try {
        return await work();
      } finally {
        busy.delete(id);
      }
    },

    isBusy: (id) => busy.has(id),
  };
}
