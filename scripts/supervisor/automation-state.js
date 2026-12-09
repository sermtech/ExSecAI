/**
 * `state` -- an automation's own memory across runs.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS REPLACES
 * ---------------------------------------------------------------------------
 *
 * Four of the owner's tasks hand-roll the same thing in prose. `ambient-watch`
 * keeps seen email ids, notified calendar keys, a rolling hour of notification
 * timestamps and a decision ledger in `_output/STATE.md`. `commitment-scan` keeps
 * a last-scanned timestamp. `wl2-summarize-next` keeps a list of summarised video
 * ids in a Markdown file it asks a model to re-parse. `pinterest-pin-from-queue`
 * keeps its cursor as checkboxes in the queue file itself.
 *
 * Each of those asks a model to read a document, understand it, and rewrite it
 * accurately -- every run, forever. `task-state.js` records the measurement that
 * settles the argument: models write STATE.md but cannot be relied on to.
 *
 * JSON, NOT MARKDOWN, and that is the decision. A cursor a model has to re-parse
 * is a cursor that drifts.
 *
 * ---------------------------------------------------------------------------
 * WHERE IT LIVES, AND WHY FAIL-FAST
 * ---------------------------------------------------------------------------
 *
 * `<base>_output/automation-state.json` -- the task's STABLE flat output dir,
 * beside `automation-writes/`, for the same reason those live there: a dated run
 * directory would forget the cursor every midnight. The name does not match
 * `^\d{4}-\d{2}-\d{2}$`, so every dated-subdir reader ignores it (see
 * `scripts/supervisor/AGENTS.md` on `task-state.js`'s two-tier layout).
 *
 * An unreadable file THROWS. The tempting `readJsonFile(file, {})` is how a rate
 * limiter forgets it has already notified and a dedup ledger re-surfaces a month
 * of email -- a corrupt cursor reading as "first run" is the worst possible
 * default, because it is silent and it acts.
 */

import fs from 'fs';

import { atomicWrite } from '../core/file-ops.js';

/** File name under the task's STABLE output dir. */
export const STATE_FILE = 'automation-state.json';

/**
 * @param {object} args
 * @param {string} args.stateFile
 * @returns {{ read: () => Promise<object>, write: (value: object) => Promise<void> }}
 */
export function createState({ stateFile }) {
  return {
    async read() {
      if (!fs.existsSync(stateFile)) return {};
      const raw = fs.readFileSync(stateFile, 'utf8');
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(`${stateFile} is not readable JSON, so this automation has no cursor: ${err.message}`);
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${stateFile} must hold a JSON object; found ${Array.isArray(parsed) ? 'an array' : typeof parsed}`);
      }
      return parsed;
    },

    async write(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('state.write needs a plain object -- the cursor is a record of named fields');
      }
      // Atomic: a half-written cursor read by the next run is a cursor that
      // throws, and a run that cannot start is worse than one that acts twice.
      atomicWrite(stateFile, `${JSON.stringify(value, null, 2)}\n`);
    },
  };
}
