/**
 * run-outbox.js -- the ONE path a finished-run report takes to the owner's chat (2026-11-18).
 *
 * The supervisor writes every report as a file, `TASKS/.run-outbox/<id>.json`
 * (supervisor/report-run.js), and then only rings the dashboard's bell (POST
 * /api/fleet/task-finished, no body). The dashboard delivers FROM THE FOLDER: when the bell
 * rings and once at boot (routes/workspace/fleet.js). A dashboard that is down, restarting or
 * slow therefore loses nothing -- an agent's `ASK:` and the Chief note wait on disk -- and
 * there is no second path whose answer could be lost or time out.
 *
 * ONCE, OR STUCK AND NAMED -- NEVER RETRIED:
 *   1. the supervisor writes `<id>.json` once (temp name, then rename);
 *   2. the dashboard CLAIMS it before anything else: rename to `<id>.claimed`;
 *   3. it delivers the record (`deliver`), then deletes the file. When `deliver` hands back
 *      `{ settled }` (the Chief note sits in a batch for a minute), the file is deleted only
 *      when that settles.
 * A file is delivered only from `.json`, and it stops being `.json` before delivery starts.
 * So whatever goes wrong after step 2 -- the dashboard dies, `deliver` throws halfway, the
 * record is not valid -- leaves a `.claimed` file that no code delivers again: nobody can know
 * how much of it reached the chat. It is named in the log when it fails and by every later
 * drain (`stranded`). To send one again by hand: rename it back to `.json`.
 *
 * LIMITS (known, accepted):
 *   - a stranded `.claimed` file is kept until someone deletes or renames it;
 *   - the folder must be on one volume (rename is the claim) and have ONE draining dashboard;
 *   - a `*.tmp.<pid>` file is a report a supervisor died while writing: it is named in the
 *     log once it is a minute old and never delivered (the run's result.json still exists);
 *   - reports are delivered one after another, so a delivery that waits (an ASK behind a
 *     running agent turn) holds the ones behind it.
 *
 * Async fs only: the dashboard drains on a request path (test/no-new-sync-io.test.js).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteAsync } from './file-ops.js';

const WAITING = '.json';
const CLAIMED = '.claimed';
const HALF_WRITTEN = /\.tmp\.\d+$/;
const HALF_WRITTEN_AFTER_MS = 60 * 1000;

/**
 * The outbox folder. A dot folder of TASKS: the task scanner skips dot folders and the
 * task watcher only acts on `.md` files.
 * @param {string} tasksDir
 */
export const runOutboxDir = (tasksDir) => path.join(tasksDir, '.run-outbox');

/**
 * Write one report (the supervisor). Temp name, then rename, so a drain never reads half a file.
 * @param {string} dir the outbox folder (`runOutboxDir`)
 * @param {{ id: string }} record `id` must be a plain file name (report-run.js#runRecord)
 * @returns {Promise<string>} the file
 */
export async function saveRunReport(dir, record) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${record.id}${WAITING}`);
  await atomicWriteAsync(file, JSON.stringify(record));
  return file;
}

/**
 * The dashboard's side.
 * @param {object} deps
 * @param {string} deps.dir the outbox folder (`runOutboxDir`)
 * @param {(record: object) => Promise<void | { settled: Promise<unknown> }>} deps.deliver check
 *   the record and hand it on. A throw leaves the file `.claimed`. `settled`, when given, is
 *   what must still happen before the file may go (a rejection leaves it `.claimed` too).
 * @param {(line: string) => void} [deps.log]
 */
export function createRunInbox({ dir, deliver, log = console.error } = {}) {
  if (typeof dir !== 'string' || !dir) throw new Error('createRunInbox requires { dir } (core/run-outbox.js#runOutboxDir)');
  if (typeof deliver !== 'function') throw new Error('createRunInbox requires { deliver } (a finished-run record handler)');

  /** `.claimed` files this process is still working on -> the promise that ends that work. */
  const held = new Map();
  let running = null;
  let again = false;

  /** Deliver one claimed file; delete it when everything it started has settled. */
  async function handle(claimed) {
    const result = await deliver(JSON.parse(await fs.readFile(claimed, 'utf8')));
    const finish = Promise.resolve(result?.settled)
      .then(() => fs.unlink(claimed))
      .catch((e) => log(`[RunOutbox] ${claimed} was delivered but what it started did not finish, so it is kept and NOT retried: ${/** @type {Error} */ (e).message}`))
      .finally(() => held.delete(claimed));
    held.set(claimed, finish);
    if (!result?.settled) await finish;
  }

  async function drainOnce() {
    let names;
    try {
      names = (await fs.readdir(dir)).sort();
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return { delivered: 0, stranded: [] };
      throw e;
    }
    const stranded = names.filter((n) => n.endsWith(CLAIMED)).map((n) => path.join(dir, n)).filter((f) => !held.has(f));
    if (stranded.length) {
      log(`[RunOutbox] ${stranded.length} run report(s) were claimed by a delivery that did not finish; they may already be in the chat, so they are NOT retried (rename one to ${WAITING} to send it again): ${stranded.join(', ')}`);
    }
    const halfWritten = [];
    for (const name of names.filter((n) => HALF_WRITTEN.test(n))) {
      const file = path.join(dir, name);
      const stat = await fs.stat(file).catch(() => null); // gone already: the supervisor finished it
      if (stat && Date.now() - stat.mtimeMs > HALF_WRITTEN_AFTER_MS) halfWritten.push(file);
    }
    if (halfWritten.length) log(`[RunOutbox] ${halfWritten.length} half-written report file(s) left by a supervisor that stopped mid-write; not delivered: ${halfWritten.join(', ')}`);

    let delivered = 0;
    for (const name of names.filter((n) => n.endsWith(WAITING))) {
      const claimed = path.join(dir, `${name.slice(0, -WAITING.length)}${CLAIMED}`);
      await fs.rename(path.join(dir, name), claimed);
      try {
        await handle(claimed);
        delivered++;
      } catch (e) {
        log(`[RunOutbox] ${claimed} was NOT delivered (or only in part); it is kept and NOT retried: ${/** @type {Error} */ (e).message}`);
      }
    }
    return { delivered, stranded };
  }

  async function drainUntilQuiet() {
    const total = { delivered: 0, stranded: [] };
    try {
      do {
        again = false;
        const once = await drainOnce();
        total.delivered += once.delivered;
        total.stranded = once.stranded;
      } while (again);
      return total;
    } finally {
      running = null; // in the same step as the last look, so no call can join a drain that is over
    }
  }

  /**
   * Deliver every waiting report. A call made while a drain runs joins it, and that drain
   * looks once more before it ends (the caller's file may have arrived after it listed).
   * @returns {Promise<{ delivered: number, stranded: string[] }>} `stranded`: `.claimed`
   *   files nobody is working on
   */
  function drain() {
    if (running) { again = true; return running; }
    running = drainUntilQuiet();
    return running;
  }

  /** Resolves when no claimed file is still waiting on its `settled` (tests). */
  const idle = () => Promise.all([...held.values()]);

  return { drain, idle };
}
