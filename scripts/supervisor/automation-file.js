/**
 * `file` -- read, write and list files under the DATA ROOT.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS UNBLOCKS
 * ---------------------------------------------------------------------------
 *
 * Five features across five shipped templates, all of them cut for the same one
 * missing capability and each saying so in its own header:
 *
 *   queue-worker      the queue was a literal in the module; the real one is
 *                     `MEMORY/pinterest/pin-queue.md`, and the ledger belongs in
 *                     the owner's own document, as checkboxes.
 *   ambient-watch     its `act` outcome -- DRAFT a task file for me to approve --
 *                     was dropped entirely, so a signal the watch may not speak
 *                     about was simply lost.
 *   failure-triage    could report an error but never investigate one.
 *   daily-brief       the LAST 24H section reads `MEMORY/daily/*.md`.
 *   roster-gap-check  the known spreadsheet id lives in `MEMORY/core.md`.
 *
 * ---------------------------------------------------------------------------
 * EVERY PATH IS RELATIVE TO THE DATA ROOT, AND THERE IS NO WAY OUT
 * ---------------------------------------------------------------------------
 *
 * `core/safe-path.js#resolveWithin` is the one containment rule -- the same
 * function the dashboard's workflow file routes use, so there is a single
 * definition of "inside the root" in the codebase rather than one per consumer.
 * An absolute path is refused outright; a `..` that escapes is refused; a
 * junction inside the root that points outside it is refused, which a string
 * comparison could never catch and which matters on a machine whose skill tree
 * is built out of junctions.
 *
 * THE BOUND IS THE DATA ROOT, NOT A CODE REPO. Reaching a real repository is what
 * an agent step's `cwd` is for, and that already works. An automation that could
 * write into CODE_ROOT could edit the engine that runs it.
 *
 * ---------------------------------------------------------------------------
 * READ AND WRITE ARE TWO PERMISSIONS
 * ---------------------------------------------------------------------------
 *
 * `uses: ['file:read', 'file:write']`, namespaced for the reason `define.ts`
 * gives: a capability whose actions differ in what they cost the world declares
 * them separately. Reading `MEMORY/core.md` and rewriting a task file are not the
 * same act, and an approver reading a plan must be able to tell which one an
 * automation may do. `list` declares as `file:read` -- it looks and does not
 * touch.
 *
 * FAIL FAST. A missing file THROWS rather than answering `''`, because an empty
 * string is what a queue with nothing left to do looks like, and a cursor file
 * that reads as absent is how a dedup ledger re-surfaces a month of email
 * (`automation-state.js` records that incident). An automation that wants "read
 * it if it is there" asks `list` first.
 */

import fs from 'fs';
import path from 'path';

import { atomicWrite } from '../core/file-ops.js';
import { resolveWithin } from '../core/safe-path.js';

/**
 * @param {object} args
 * @param {string} args.dataRoot - every path is resolved against this and bounded by it
 * @returns {{ read: (p: string) => Promise<string>,
 *             write: (p: string, content: string) => Promise<void>,
 *             list: (p: string) => Promise<string[]> }}
 */
export function createFileStore({ dataRoot }) {
  return {
    async read(relPath) {
      return fs.readFileSync(resolveWithin(dataRoot, relPath), 'utf8');
    },

    async write(relPath, content) {
      if (typeof content !== 'string') {
        throw new Error(
          `file.write("${relPath}", ...) needs a string; got ${content === null ? 'null' : typeof content}.`,
        );
      }
      const absolute = resolveWithin(dataRoot, relPath);
      // The parent is created, so an automation writing the first draft into a
      // folder that does not exist yet succeeds instead of failing on a directory
      // nobody would have thought to make.
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      // ATOMIC, the same primitive `state` uses: an automation writing a queue
      // file the owner may be reading, or that its own next run will parse, must
      // never leave half a document behind.
      atomicWrite(absolute, content);
    },

    async list(relDir) {
      // THE ROOT ITSELF IS LISTABLE, and it is the one path `resolveWithin`
      // refuses -- deliberately, because that is the boundary the two dashboard
      // call sites it replaces have always drawn, and a READ or a WRITE of a
      // directory is meaningless anyway. Listing one is not: "what is in my data
      // root" is a real question, and the root is trivially inside itself. The
      // special case lives here rather than in the shared guard so the guard stays
      // byte-identical to what it replaced.
      const dir = relDir === '' || relDir === '.' ? dataRoot : resolveWithin(dataRoot, relDir);
      // NAMES, not paths -- the caller already knows the directory it asked for,
      // and joining here would hand back strings that look absolute and are not
      // usable as an argument to `read`.
      return fs.readdirSync(dir);
    },
  };
}
