/**
 * QUEUE WORKER -- take exactly ONE item off a Markdown checklist per run, and
 * never redo one.
 *
 * TEMPLATE. Copy it with
 * `node scripts/new-automation.js queue-worker <name>` and edit `QUEUE_FILE`.
 *
 * ---------------------------------------------------------------------------
 * THE QUEUE IS THE OWNER'S OWN DOCUMENT
 * ---------------------------------------------------------------------------
 *
 * It was a literal array in this file until the `file` capability existed, with
 * the done-set hidden in `state`, which meant the owner could not see what was
 * left without running it. Now it reads `QUEUE_FILE`, picks the first `- [ ]`,
 * and flips exactly that box to `- [x]` -- so THE FILE IS THE LEDGER, exactly as
 * the live task intends. Nothing is remembered anywhere else, which is why adding
 * a line to the file is all it takes to queue work, and unticking a box is all it
 * takes to re-queue it.
 *
 * The item's WORK is still cut: making a Pinterest pin needs an image capability
 * and a browser. What this template is for is the control flow, which is the part
 * that was hard to get right in prose.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/Work/pinterest-pin-from-queue.md`
 * ---------------------------------------------------------------------------
 *
 *   "Exactly ONE pin per run. Never recreate an item already marked [x]."
 *                                    ->  the first UNCHECKED line, and the file
 *                                        is re-read every run, so the checkbox is
 *                                        the whole memory.
 *   "If there are none (all [x]) ... STOP. Do not invent new pins."
 *                                    ->  a branch port, not a hope.
 *   "If pin creation fails, leave the checkbox UNCHECKED ... so the next run
 *    retries it"                     ->  the box is flipped ONLY on success.
 *                                        This is the rule most easily lost in a
 *                                        rewrite, and the one that decides whether
 *                                        a queue drains or silently eats items.
 *   "Never delete or reorder existing queue lines; only flip the one checkbox and
 *    append to the Log."             ->  the file is rewritten from its own lines
 *                                        with ONE character changed and one line
 *                                        inserted. There is no re-rendering step
 *                                        that could lose a comment or a blank line.
 */

import { branch, ctxOf, merge, requireInput, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'queue-worker';

// --- the editable chips -----------------------------------------------------

/** The checklist, RELATIVE TO YOUR DATA ROOT. Both read and rewritten. */
const QUEUE_FILE = 'MEMORY/pinterest/pin-queue.md';

/** New Log entries are inserted directly under this heading. */
const LOG_HEADING = '## Log';

/** Written when `QUEUE_FILE` does not exist yet, so a first run leaves something usable. */
const TEMPLATE = [
  '# Queue',
  '',
  'One item per line, as a checkbox. The automation takes the FIRST unchecked one',
  'per run and flips it to [x]. Add new items here anytime.',
  '',
  '## Queue',
  '- [ ] first item',
  '',
  LOG_HEADING,
  '',
].join('\n');

// --- parsing ----------------------------------------------------------------

/**
 * An unchecked item line. Deliberately anchored at the START of a line and
 * tolerant of indentation, and deliberately NOT tolerant of anything else: a
 * loose pattern that matched `- [X]` or `-[ ]` would flip a box the owner does
 * not think of as a queue item.
 */
const UNCHECKED = /^(\s*)- \[ \] (.*)$/;

interface Pick {
  /** Index into `lines`. The identity of an item IS its place in the file. */
  readonly at: number;
  readonly text: string;
  readonly remaining: number;
}

function findFirstUnchecked(lines: readonly string[]): Pick | null {
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (UNCHECKED.test(lines[i] ?? '')) hits.push(i);
  }
  const first = hits[0];
  if (first === undefined) return null;
  return {
    at: first,
    text: (UNCHECKED.exec(lines[first] ?? '')?.[2] ?? '').trim(),
    remaining: hits.length,
  };
}

/**
 * Insert a Log line directly UNDER the heading rather than at the end of the
 * file, because the end of a real queue file is usually prose explaining how the
 * queue works, and burying entries beneath it makes the newest one the hardest to
 * find. A file with no `## Log` heading gets one appended.
 */
function withLogLine(lines: readonly string[], entry: string): string[] {
  const out = [...lines];
  const at = out.findIndex((l) => l.trim() === LOG_HEADING);
  if (at < 0) {
    out.push('', LOG_HEADING, '', entry);
    return out;
  }
  out.splice(at + 1, 0, '', entry);
  return out;
}

/** Flip ONE box. Everything else in the file is carried through untouched. */
function tick(lines: readonly string[], at: number): string[] {
  const out = [...lines];
  const line = out[at] ?? '';
  const match = UNCHECKED.exec(line);
  if (!match) {
    // Cannot happen from `findFirstUnchecked`, and refused rather than ignored:
    // silently writing the file back unflipped would make the queue re-run the
    // same item forever, which looks exactly like a slow queue.
    throw new Error(`${ID}: line ${at + 1} is no longer an unchecked item, refusing to rewrite the queue.`);
  }
  out[at] = `${match[1]}- [x] ${match[2]}`;
  return out;
}

const stamp = () => new Date().toISOString();

export default defineAutomation({
  id: ID,
  label: 'Queue worker',

  uses: ['file:read', 'file:write', 'notify'],

  build({ file, notify, sink }) {
    // `'.'` for a queue at the top of the data root: `file.list` accepts it and
    // names the root, which is the one path a read or a write may not.
    const dir = QUEUE_FILE.includes('/') ? QUEUE_FILE.slice(0, QUEUE_FILE.lastIndexOf('/')) : '.';
    const name = QUEUE_FILE.slice(QUEUE_FILE.lastIndexOf('/') + 1);

    return workflow(ID, 'Queue worker', [
      trigger('wake'),

      // 1. READ THE QUEUE. `list` FIRST, because `file.read` throws on a missing
      //    file by design -- and "the queue does not exist yet" is a first run,
      //    not a failure. The live task says the same: create it from the template
      //    and stop.
      step('read-queue', { after: ['wake'] }, async () => {
        // A missing DIRECTORY is a first run too, not an error -- `file.write`
        // creates the parents, so seeding the template makes both cases one.
        const present = await file.list(dir).catch(() => [] as string[]);
        if (!present.includes(name)) {
          await file.write(QUEUE_FILE, TEMPLATE);
          return { lines: null, seeded: true };
        }
        return { lines: (await file.read(QUEUE_FILE)).split('\n'), seeded: false };
      }),

      // 2. PICK EXACTLY ONE -- the first unchecked line in the file.
      step('pick', { after: ['read-queue'] }, async (ctx) => {
        const { lines, seeded } = requireInput(ctx, 'read-queue') as
          { lines: string[] | null; seeded: boolean };
        if (seeded || lines === null) return { lines: [], next: null, seeded: true };
        return { lines, next: findFirstUnchecked(lines), seeded: false };
      }),

      branch('has-work', { after: ['pick'], outputs: ['work', 'drained'] }, async (ctx) => {
        return (requireInput(ctx, 'pick') as { next: unknown }).next ? 0 : 1;
      }),

      // 3. THE DRAINED PORT. "Do not invent new items" needs no willpower when
      //    there is no edge from here to the work. A Log line is still written, so
      //    the file records that the automation looked.
      step('drained', { after: [{ from: 'has-work', port: 1 }] }, async (ctx) => {
        const { lines, seeded } = requireInput(ctx, 'has-work') as
          { lines: string[]; seeded: boolean };
        if (seeded) return `created ${QUEUE_FILE} from the template -- add items to it`;
        const line = `${stamp()} - queue complete, nothing to do`;
        await file.write(QUEUE_FILE, withLogLine(lines, line).join('\n'));
        return `queue complete -- nothing left to do`;
      }),

      // 4. THE WORK. Whatever it is, it reports whether it SUCCEEDED, because step
      //    5 depends on that answer and on nothing else.
      step('work', { after: [{ from: 'has-work', port: 0 }] }, async (ctx) => {
        const c = ctxOf(ctx);
        // A branch forwards its own INPUT, so this is `pick`'s result -- reached by
        // the edge that exists rather than by naming a node two hops upstream.
        const { lines, next } = requireInput(ctx, 'has-work') as { lines: string[]; next: Pick };
        // Keyed on the ITEM'S TEXT, not the occurrence: this queue drains one item
        // per run over many runs, so the identity that must not repeat is the
        // item's. Its text is stable for exactly as long as its box is unticked.
        const result = await notify(
          c.key(`item:${next.text}`),
          `[queue] ${next.text} (${next.remaining - 1} left after this)`,
        );
        return { lines, next, ok: result.sent, why: result.reason ?? '' };
      }),

      // 5. THE BOX IS FLIPPED ONLY ON SUCCESS. An item whose work failed stays
      //    unchecked and the NEXT run picks it up again -- the live task's rule,
      //    now kept by the file rather than by a model remembering to.
      step('advance', { after: ['work'] }, async (ctx) => {
        const outcome = requireInput(ctx, 'work') as
          { lines: string[]; next: Pick; ok: boolean; why: string };

        if (!outcome.ok) {
          const line = `${stamp()} - FAILED "${outcome.next.text}": ${outcome.why || 'no reason given'}`;
          await file.write(QUEUE_FILE, withLogLine(outcome.lines, line).join('\n'));
          return `held "${outcome.next.text}" for the next run (${outcome.why})`;
        }

        const line = `${stamp()} - DID "${outcome.next.text}"`;
        await file.write(QUEUE_FILE, withLogLine(tick(outcome.lines, outcome.next.at), line).join('\n'));
        return `did "${outcome.next.text}", ${outcome.next.remaining - 1} left`;
      }),

      merge('record', { after: ['advance', 'drained'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const line = (c.inputs['advance'] ?? c.inputs['drained']) as string;
        await sink(c.key('run'), line);
        return line;
      }),
    ]);
  },
});
