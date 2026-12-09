/**
 * PLAYLIST CURSOR -- walk a long YouTube playlist in order, one video per run,
 * and never lose your place.
 *
 * TEMPLATE, DRAFT. Copy it with
 * `node scripts/new-automation.js playlist-cursor <name>`.
 *
 * ---------------------------------------------------------------------------
 * WAITING ON: A TRANSCRIPT CAPABILITY
 * ---------------------------------------------------------------------------
 *
 * The task this came from SUMMARISES each video: fetch the transcript with the
 * `yt-intelligence` skill, then have a model write it up. `caps` has no way to
 * run an arbitrary skill and no llm, so what survives is the half that was
 * actually fragile -- finding the lowest unprocessed position and advancing the
 * cursor exactly once. The announce step becomes the seam: when a transcript
 * capability exists, it replaces the body of `announce` and nothing else changes.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/PROMPTS/prompt-wl2-summarize-next.md`
 * ---------------------------------------------------------------------------
 *
 * That task keeps its cursor as PROSE -- a Markdown file of links it asks the
 * model to re-parse every run:
 *
 *   "Read MEMORY/knowledge/wl2/progress.md and extract the list of already-
 *    summarized video IDs. Extract video IDs from the `ID: {video_id}` field in
 *    each progress entry line (or from the YouTube URL query parameter v=)."
 *
 * A cursor a model has to re-parse is a cursor that drifts, and there are 744
 * videos in that playlist for it to drift across. Here it is a JSON array of ids
 * and the "lowest position not in it" is arithmetic.
 *
 *   "Always pick the LOWEST position number not yet summarized (go in playlist
 *    order)"                        ->  a sort, not an instruction.
 *   "If all videos have been summarized, report that ... and stop"
 *                                   ->  a branch port.
 *   "Do not re-summarize a video that already has an entry in progress.md"
 *                                   ->  the done-set, plus a notify key on the
 *                                       VIDEO id rather than the run.
 */

import { branch, ctxOf, merge, requireInput, rowsOf, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'playlist-cursor';

// --- the editable chips -----------------------------------------------------

/** The playlist to walk. */
const PLAYLIST_ID = 'PLq7B4mXGdNcRw1xYp3hVzJa8eT5uSk2LF';

/** A short label for the messages, so several of these can run side by side. */
const LABEL = 'WL2';

interface Video {
  readonly id: string;
  readonly position: number;
  readonly title: string;
}

interface Cursor { readonly done: readonly string[]; }

function asCursor(raw: Record<string, unknown>): Cursor {
  const done = raw['done'];
  return { done: Array.isArray(done) ? done.filter((v): v is string => typeof v === 'string') : [] };
}

function videosOf(out: unknown): Video[] {
  return rowsOf(out, 'items')
    .filter((raw) => typeof raw['video_id'] === 'string')
    .map((raw) => ({
      id: raw['video_id'] as string,
      position: typeof raw['position'] === 'number' ? raw['position'] : Number.MAX_SAFE_INTEGER,
      title: typeof raw['title'] === 'string' ? raw['title'] : '(untitled)',
    }));
}

export default defineAutomation({
  id: ID,
  label: 'Playlist cursor',

  uses: ['google:youtube-playlist-items', 'notify', 'state'],

  build({ google, notify, sink, state, account }) {
    if (!account) {
      throw new Error(
        `${ID} needs an account: add an "Automation Account: <email>" field to the task that runs it.`,
      );
    }

    return workflow(ID, 'Playlist cursor', [
      trigger('wake'),

      // 1. THE WHOLE PLAYLIST, every run. It is one read, and the alternative --
      //    caching the list in state -- means a video added mid-playlist is never
      //    seen again.
      step('fetch', { after: ['wake'] }, async () => {
        const out = await google('youtube-playlist-items', [
          '--account', account, '--playlist-id', PLAYLIST_ID,
        ]);
        const videos = videosOf(out);
        if (videos.length === 0) {
          // Fail fast. An empty playlist and a failed parse look identical
          // downstream, and the second one would silently report "all done".
          throw new Error(`${ID}: youtube-playlist-items returned no usable items for ${PLAYLIST_ID}`);
        }
        return videos;
      }),

      // 2. LOWEST POSITION NOT DONE.
      step('pick', { after: ['fetch'] }, async (ctx) => {
        const videos = requireInput(ctx, 'fetch') as Video[];
        const cursor = asCursor(await state.read());
        const done = new Set(cursor.done);
        const remaining = videos.filter((v) => !done.has(v.id)).sort((a, b) => a.position - b.position);
        return { cursor, next: remaining[0] ?? null, remaining: remaining.length, total: videos.length };
      }),

      branch('has-next', { after: ['pick'], outputs: ['next', 'finished'] }, async (ctx) => {
        return (requireInput(ctx, 'pick') as { next: unknown }).next ? 0 : 1;
      }),

      step('finished', { after: [{ from: 'has-next', port: 1 }] }, async (ctx) => {
        const { total } = requireInput(ctx, 'has-next') as { total: number };
        return `${LABEL}: all ${total} video(s) done`;
      }),

      // 3. ANNOUNCE. THE SEAM. A transcript capability replaces this body; the
      //    cursor arithmetic around it does not change.
      step('announce', { after: [{ from: 'has-next', port: 0 }] }, async (ctx) => {
        const c = ctxOf(ctx);
        const picked = requireInput(ctx, 'has-next') as
          { cursor: Cursor; next: Video; remaining: number; total: number };
        const at = picked.total - picked.remaining + 1;
        const text = [
          `${LABEL} #${at} of ${picked.total}`,
          '',
          picked.next.title,
          `https://www.youtube.com/watch?v=${picked.next.id}`,
        ].join('\n');
        // KEYED ON THE VIDEO, not the run. The done-set below is the fast path;
        // this is the one that still holds if the cursor write is lost.
        const result = await notify(c.key(`video:${picked.next.id}`), text);
        return { picked, ok: result.sent, why: result.reason ?? '', text };
      }),

      // 4. ADVANCE ONLY ON SUCCESS, so a video nobody was told about comes round
      //    again rather than being marked done in silence.
      step('advance', { after: ['announce'] }, async (ctx) => {
        const outcome = requireInput(ctx, 'announce') as
          { picked: { cursor: Cursor; next: Video; remaining: number }; ok: boolean; why: string };
        if (!outcome.ok) {
          return `${LABEL}: held "${outcome.picked.next.title}" (${outcome.why})`;
        }
        await state.write({ done: [...outcome.picked.cursor.done, outcome.picked.next.id] });
        return `${LABEL}: "${outcome.picked.next.title}", ${outcome.picked.remaining - 1} left`;
      }),

      merge('record', { after: ['advance', 'finished'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const line = (c.inputs['advance'] ?? c.inputs['finished']) as string;
        await sink(c.key('run'), line);
        return line;
      }),
    ]);
  },
});
