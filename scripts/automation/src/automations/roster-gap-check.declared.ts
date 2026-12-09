/**
 * ROSTER GAP CHECK -- who is preaching this week, and which cells are still blank.
 *
 * TEMPLATE, DRAFT. Every action it performs is a READ, so it is buildable today
 * with no new capability -- it has simply not been proved on a live run yet.
 * Copy it with `node scripts/new-automation.js roster-gap-check <name>` and edit
 * the spreadsheet literals.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/PROMPTS/prompt-lakeside-find-preacher-spreadsheet.md`
 * (and its `-copy` twin, which differs only in wording)
 * ---------------------------------------------------------------------------
 *
 * That task is a FALLBACK CHAIN written as a paragraph:
 *
 *   "Search my Google Drive with drive-search ... If the first search misses it,
 *    try 1-2 alternative keyword combos before giving up. If a spreadsheet can't
 *    be found by search but I've referenced it before, check my memory files for
 *    a known ID"                          ->  a `branch` with a known-id fallback
 *                                             on the port search could not fill.
 *   "Pick the correct tab: most of my schedules have one tab per quarter named
 *    like 3Q'26 ... recompute the current quarter each time you run this"
 *                                         ->  arithmetic, not a reminder.
 *   "If a field I asked about is blank, say so explicitly -- don't guess or
 *    invent"                              ->  BLANK IS A REPORTED VALUE here. A
 *                                             model asked not to guess may still
 *                                             guess; a string that is empty is
 *                                             empty.
 *
 * THE MEMORY-FILE HALF OF THE FALLBACK IS BACK. It was dropped for want of a file
 * capability and the id sat as a literal in this module -- a second copy of a fact
 * the owner already maintains in `MEMORY/core.md`, and the two would have drifted
 * the first time he moved the sheet. Now the id is READ from that file, by the
 * label he wrote it under, and the literal is only a last resort.
 *
 * THREE TIERS, TRIED IN ORDER, and each one reports how it got there so the
 * summary can say which: Drive search, then the memory file, then the literal.
 * "I could not find the sheet" and "the sheet is blank" stay different answers at
 * every tier.
 */

import { branch, ctxOf, merge, requireInput, rowsOf, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'roster-gap-check';

// --- the editable chips -----------------------------------------------------

/** What to look for in Drive first. */
const SEARCH_QUERY = 'lakeside preaching schedule';

/**
 * The memory file the owner keeps his key resources in, and the LABEL the
 * spreadsheet is listed under there. He writes lines like
 * `- Preaching Schedule: https://docs.google.com/spreadsheets/d/<id>/edit`.
 */
const MEMORY_FILE = 'MEMORY/core.md';
const MEMORY_LABEL = 'Preaching Schedule';

/**
 * The last resort, used only when search misses AND the memory file has no such
 * line. `''` disables it, which makes the automation refuse rather than guess.
 */
const KNOWN_SPREADSHEET_ID = '1ExampleSheetIdReplaceMe00000000000000000000';

/**
 * Pull a spreadsheet id out of a labelled line in a Markdown notes file.
 *
 * Matched on the LABEL first and the URL shape second, so an unrelated
 * spreadsheet link elsewhere in the file can never be picked up -- that would be
 * a confident answer about the wrong document, which is worse than no answer.
 */
function idFromMemory(text: string, label: string): string | null {
  for (const line of text.split('\n')) {
    if (!line.includes(label)) continue;
    const hit = /docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(line);
    if (hit?.[1]) return hit[1];
  }
  return null;
}

/** Columns to read. The tab name is computed from today's quarter. */
const COLUMNS = 'A1:J40';

/** Which columns must be filled in for a row to count as complete. */
const REQUIRED_HEADERS = ['Preacher', 'Lecture Title'];

interface Located {
  readonly id: string | null;
  readonly how: string;
}

/** `3Q'26` -- the tab naming the owner's schedules use. */
function quarterTab(now: Date): string {
  return `${Math.floor(now.getMonth() / 3) + 1}Q'${String(now.getFullYear()).slice(2)}`;
}

function rows(out: unknown): readonly (readonly string[])[] {
  return rowsOf<unknown>(out, 'values')
    .map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []));
}

export default defineAutomation({
  id: ID,
  label: 'Roster gap check',

  uses: ['google:drive-search', 'google:sheets-read', 'file:read', 'notify'],

  build({ google, notify, sink, file, account }) {
    if (!account) {
      throw new Error(
        `${ID} needs an account: add an "Automation Account: <email>" field to the task that runs it.`,
      );
    }

    return workflow(ID, 'Roster gap check', [
      trigger('wake'),

      // 1. SEARCH. A miss is a RESULT (`id: null`), not a failure -- the fallback
      //    exists for exactly that case.
      step('search', { after: ['wake'], onError: 'search-failed' }, async (): Promise<Located> => {
        const out = await google('drive-search', ['--account', account, '--query', SEARCH_QUERY]);
        const first = rowsOf<{ id?: string }>(out, 'files')[0];
        return first?.id
          ? { id: first.id, how: `drive-search "${SEARCH_QUERY}"` }
          : { id: null, how: `drive-search "${SEARCH_QUERY}" found nothing` };
      }),

      // 2. AN OUTAGE TAKES THE SAME PATH AS A MISS. Drive being down and the file
      //    not existing are different causes with the same next move.
      step('search-failed', {}, async (ctx): Promise<Located> => {
        const cause = ctxOf(ctx).inputs['search'];
        const message = cause instanceof Error ? cause.message : String(cause);
        return { id: null, how: `drive-search failed: ${message.slice(0, 120)}` };
      }),

      branch('located', {
        after: ['search', 'search-failed'],
        outputs: ['found', 'fall-back'],
      }, async (ctx) => {
        const c = ctxOf(ctx);
        const found = (c.inputs['search'] ?? c.inputs['search-failed']) as Located;
        return found.id ? 0 : 1;
      }),

      step('use-found', { after: [{ from: 'located', port: 0 }] }, async (ctx) => {
        return requireInput(ctx, 'located') as Located;
      }),

      // 3. THE FALLBACK, in the order the prompt describes it: the owner's own
      //    memory file first, the literal only if that has nothing to say. It
      //    REFUSES rather than reporting an empty roster when neither yields an id
      //    -- "I could not find the sheet" and "the sheet is blank" are different
      //    answers and must not collapse.
      step('use-known', { after: [{ from: 'located', port: 1 }] }, async (ctx) => {
        const miss = requireInput(ctx, 'located') as Located;

        // A MISSING MEMORY FILE IS NOT A FAILURE HERE, and this is the one place
        // in these templates where a caught read is right: the fallback's whole
        // job is to survive the thing above it not working, and a fresh data root
        // genuinely has no core.md. What is NOT swallowed is a file that exists
        // and does not name the sheet -- that reports as "no such line" below.
        const notes = await file.read(MEMORY_FILE).catch(() => null);
        const remembered = notes === null ? null : idFromMemory(notes, MEMORY_LABEL);
        if (remembered) {
          return { id: remembered, how: `${miss.how}; found in ${MEMORY_FILE} under "${MEMORY_LABEL}"` };
        }

        const whyNot = notes === null
          ? `${MEMORY_FILE} is not there`
          : `${MEMORY_FILE} has no "${MEMORY_LABEL}" line`;
        if (!KNOWN_SPREADSHEET_ID) {
          throw new Error(
            `${ID}: ${miss.how}, ${whyNot}, and KNOWN_SPREADSHEET_ID is empty -- nothing to read.`,
          );
        }
        return { id: KNOWN_SPREADSHEET_ID, how: `${miss.how}; ${whyNot}; used the literal id` } satisfies Located;
      }),

      merge('read-quarter', { after: ['use-found', 'use-known'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const located = (c.inputs['use-found'] ?? c.inputs['use-known']) as Located;
        const tab = quarterTab(new Date());
        const out = await google('sheets-read', [
          '--account', account,
          '--spreadsheet-id', located.id as string,
          '--range', `${tab}!${COLUMNS}`,
        ]);
        return { located, tab, values: rows(out) };
      }),

      // 4. REPORT. BLANK IS A VALUE. The prompt asks a model not to guess; here
      //    an empty cell produces the literal word "(blank)" and there is no path
      //    by which a plausible name can appear in its place.
      step('report', { after: ['read-quarter'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const { located, tab, values } = requireInput(ctx, 'read-quarter') as
          { located: Located; tab: string; values: readonly (readonly string[])[] };

        const header = values[0] ?? [];
        const wanted = REQUIRED_HEADERS
          .map((name) => ({ name, at: header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase()) }))
          .filter((h) => h.at >= 0);

        const gaps: string[] = [];
        for (const row of values.slice(1)) {
          const date = (row[0] ?? '').trim();
          if (!date) continue;
          const missing = wanted.filter((h) => (row[h.at] ?? '').trim() === '').map((h) => h.name);
          if (missing.length > 0) gaps.push(`${date}: ${missing.join(', ')} (blank)`);
        }

        const unknownHeaders = REQUIRED_HEADERS.filter((n) => !wanted.some((h) => h.name === n));
        const summary = [
          `[roster] ${tab}: ${values.length > 0 ? values.length - 1 : 0} row(s), ${gaps.length} with gaps.`,
          ...gaps.slice(0, 10).map((g) => `- ${g}`),
          ...(gaps.length > 10 ? [`- and ${gaps.length - 10} more`] : []),
          // Said out loud rather than silently skipped: a column this automation
          // could not find is a column it did not check, and reporting "no gaps"
          // for it would be the guess the prompt forbids.
          ...(unknownHeaders.length > 0 ? [`- NOT CHECKED (no such column): ${unknownHeaders.join(', ')}`] : []),
          `via ${located.how}`,
        ].join('\n');

        await sink(c.key('roster'), summary);
        const result = await notify(c.key('roster'), summary);
        return result.sent ? summary : `${summary}\n(not sent: ${result.reason})`;
      }),
    ]);
  },
});
