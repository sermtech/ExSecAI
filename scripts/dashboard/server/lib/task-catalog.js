/**
 * The dashboard's shared, cached task list (docs/plans/2026-10-07-read-model.md,
 * phase 3).
 *
 * `/api/status` and `/api/projects` poll every 5 s per client and
 * `/api/schedule` every minute, and each ran a full synchronous `scanTasks` --
 * 239 files read, parsed and stat'd on the event loop, named by the stall
 * watchdog again and again under disk contention (2026-10-07). They now share
 * ONE `scanTasksAsync` result, dropped when:
 *   - `invalidate()` is called -- by the ONE TASKS/ watcher in index.js on any
 *     `.md` event, and by in-process writers that know they changed something;
 *   - the projects config's (mtimeMs, size) changes, checked with one async stat
 *     per read, because `projectEnabled` comes from it and its writer is not
 *     the watcher's business.
 *
 * `events` emits `change` from `invalidate()` AFTER the version has moved, so a
 * listener that recomputes on the event (the `tasks` and `schedule` hub topics)
 * always gets a fresh scan, never the list the change made stale. That is why
 * those topics subscribe here instead of running chokidar watchers of their own:
 * two watchers with different settle times would let a topic recompute from a
 * cache the other had not invalidated yet.
 *
 * Staleness bound: a change made by ANOTHER process is seen once the watcher
 * reports it (`awaitWriteFinish`, ~0.5-0.75 s).
 */
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { scanTasksAsync, projectsConfigPath } from '../../../core/task-scanner.js';

/**
 * @param {{ tasksDir: string, configDir: string, scan?: (tasksDir: string, configDir: string) => Promise<any[]> }} opts
 *   `scan` defaults to `scanTasksAsync`; a test injects one to make a scan fail.
 */
export function createTaskCatalog({ tasksDir, configDir, scan = scanTasksAsync }) {
  if (!tasksDir || !configDir) throw new Error('createTaskCatalog requires { tasksDir, configDir }');
  const events = new EventEmitter();
  let version = 0;
  /** @type {{ version: number, stamp: string, answer: Promise<any[]> } | null} */
  let cached = null;

  async function configStamp() {
    try {
      const st = await fs.promises.stat(projectsConfigPath(configDir));
      return `${st.mtimeMs}:${st.size}`;
    } catch (err) {
      if (/** @type {any} */ (err).code === 'ENOENT') return 'none';
      throw err;
    }
  }

  return {
    events,
    /** Drop the cached list, then tell listeners. */
    invalidate() {
      version += 1;
      events.emit('change');
    },
    /** @returns {Promise<any[]>} the tasks, exactly as `scanTasks` would list them */
    async list() {
      // The version AS OF THE CALL, read before any await: an answer must
      // reflect every change reported before it was asked for.
      const asOf = version;
      const stamp = await configStamp();
      if (cached && cached.version === asOf && cached.stamp === stamp) return cached.answer;
      const entry = { version: asOf, stamp, answer: scan(tasksDir, configDir) };
      cached = entry;
      // A failed scan is reported to its callers and never served again.
      entry.answer.catch(() => { if (cached === entry) cached = null; });
      return entry.answer;
    },
  };
}
