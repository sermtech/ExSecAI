/**
 * DAILY BRIEF -- the owner's 07:00 morning briefing, as a graph.
 *
 * TEMPLATE. Copy it with
 * `node scripts/new-automation.js daily-brief <name>` and edit the literals.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/PROMPTS/prompt-daily-briefing.md`
 * ---------------------------------------------------------------------------
 *
 * That task is already a graph, written in English. Every structural sentence in
 * it becomes a piece of wiring here, and the point of the exercise is that the
 * wiring is kept by the machine rather than requested of a model:
 *
 *   "GATE before doing any other work ... if either trips, do NOT gather data
 *    and do NOT call notify"            ->  a `branch`, whose skip port BLOCKS
 *                                           every gather step downstream.
 *   "If the skill errors for an account, write 'Calendar unavailable' for that
 *    account and CONTINUE -- a single failing account must never abort the whole
 *    brief"                             ->  one `error` edge per account.
 *   "Call notify AT MOST ONCE per run"  ->  `notify(ctx.key('brief'), ...)`.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS DELIBERATELY CUT, AND WHY -- READ THIS BEFORE COMPARING OUTPUTS
 * ---------------------------------------------------------------------------
 *
 * This reproduces the briefing's GATHERING AND CONTROL FLOW. It does not
 * reproduce its writing, and it is smaller than the live task on purpose:
 *
 *   Step 4, COMMITMENTS, is dropped.       `commitment_list` and
 *                                          `MEMORY/commitments.jsonl` do not
 *                                          exist anywhere in `scripts/` -- that
 *                                          half of the 2026-07-10 design was
 *                                          never built, so the live task's step 4
 *                                          has no backing to reproduce.
 *   The `MEMORY/events.jsonl` fallback     the daily files exist on this root, and
 *   for step 5 is not reproduced.          a second parser for a large file nobody
 *                                          has needed yet is speculation.
 *
 * SWITCHING THE OWNER'S 07:00 BRIEFING OVER IS A SEPARATE, DELIBERATE ACT. Run
 * both for a few days and compare before retiring the prose one.
 *
 * ---------------------------------------------------------------------------
 * THE THREE PLACES THIS ASKS A MODEL, AND WHAT EACH COSTS EVERY MORNING
 * ---------------------------------------------------------------------------
 *
 * 1. WHY EACH EMAIL MATTERS -- ONE CALL FOR THE WHOLE INBOX, not one per email.
 *    The live task asks for "sender - subject - one-line why-it-matters" and this
 *    template emitted the first two of the three; that gap was not in the list
 *    above until 2026-09-11, which is the kind of omission this rail calls the
 *    real hazard. The choice of ONE call is about money: this runs at 07:00 every
 *    single day, so a per-email call multiplies the daily bill by the size of the
 *    inbox -- up to `EMAIL_MAX_ITEMS` times -- and by the same factor in latency,
 *    for lines that are all about one person's one morning. One call also sees the
 *    inbox as a set, so it can tell a third chase-up from the same sender apart
 *    from a first email.
 *    THE COST OF THAT CHOICE, STATED: the answer maps back to the emails BY
 *    POSITION, so one malformed answer costs every line rather than one. That is
 *    why the parse is strict -- a missing numbered line throws, the account's
 *    existing error edge reports "email unavailable", and the rest of the brief
 *    still goes out. A partially-judged list is refused because the reader could
 *    not tell "nothing to say" from "the model skipped it".
 *    THE PROMPT CARRIES SENDER AND SUBJECT ONLY. No snippet and no body leaves the
 *    box, which is a statable bound rather than a matter of degree.
 *
 * 2. THE LAST-24H DIGEST -- the task's "3-6 bullet digest", asked only when there
 *    are runs to summarise. The counted line ABOVE it stays: arithmetic over a
 *    table cannot be wrong the way a generated summary can, so the digest is added
 *    to the numbers and does not replace them.
 *
 * 3. THE FINAL TIGHTEN -- to the task's `max_words: 400`, and ONLY when the
 *    assembled brief is over it. A brief that is already short costs nothing, so
 *    on an ordinary quiet morning this third call never happens at all.
 *
 * TWO OF THE THREE FAIL LOUDLY AND THE THIRD DOES NOT, and the line between them
 * is whether a failure would cost CONTENT. Sites 1 and 2 produce content: a
 * missing why-line or a missing digest is a brief that looks complete and is not,
 * so both fail their step and take the error edge that already existed for their
 * Google and file reads -- the account's section reads "unavailable" and the rest
 * of the brief still goes out. Site 3 produces nothing; it only makes existing
 * content shorter. An untightened brief is complete, accurate and long, and
 * trading it for NO BRIEF AT ALL because a shortener was unreachable is strictly
 * worse on the job the owner depends on most. So the tighten call is caught --
 * that call alone, never `compose` as a whole -- the long brief is sent, and it
 * carries a `[NOT SHORTENED]` line naming the cause, because a degraded output
 * that does not announce itself is the silent fallback this repo forbids. The
 * notice goes on the SECOND line, not the first: this is delivered as a Telegram
 * message, so line one is the phone's notification preview, and spending it on a
 * formatting problem costs the owner the only thing that preview is for. See
 * `tighten()` in `build`.
 *
 * ---------------------------------------------------------------------------
 * THE CONFIG FILE IS GONE, AND THAT IS THE POINT
 * ---------------------------------------------------------------------------
 *
 * `CONFIG/briefing-config.json` existed because a prose prompt cannot hold its
 * own settings -- a model has to be told to read them. Once the automation is
 * code, `skip_days`, `quiet_hours` and the account list are literals right here:
 * one definition site instead of a file plus a prompt that reads it, and no way
 * for the two to disagree. `Automation Account:` is NOT used by this automation
 * for the same reason -- the account list is below.
 */

import {
  branch, ctxOf, insideWindow, merge, requireInput, rowsOf, step, textOf, trigger, whenOf, workflow,
} from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'daily-brief';

// --- the editable chips -----------------------------------------------------

/** Accounts to brief on. Each gets its own calendar and email step. */
const ACCOUNTS = ['owner@example.com'];

/** Short weekday names to stay silent on. `[]` means every day. */
const SKIP_DAYS: readonly string[] = [];

/** "HH:MM-HH:MM" local, may wrap past midnight. `''` means never suppressed. */
const QUIET_HOURS = '';

/** The raw Gmail query, exactly as the live task uses it. */
const EMAIL_QUERY = 'newer_than:1d is:unread OR is:important';

const EMAIL_MAX_ITEMS = 8;
const CALENDAR_MAX_ITEMS = 50;

/** Where the supervisor's pre-digested per-day task ledgers live. */
const DAILY_DIR = 'MEMORY/daily';
/** How many failed task runs to name individually before counting the rest. */
const FAILURES_SHOWN = 5;

/** The live task's `max_words`. Over it, the brief is tightened by a model. */
const MAX_WORDS = 400;
/** How many digest bullets to keep. The live task asks for "3-6". */
const DIGEST_BULLETS = 6;
/** How many run rows the digest call is shown. A day rarely has more. */
const DIGEST_ROWS = 40;

// --- helpers ----------------------------------------------------------------

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

interface Gate {
  readonly allowed: boolean;
  readonly reason: string;
  readonly day: string;
}

function gateNow(now: Date): Gate {
  const day = WEEKDAYS[now.getDay()] ?? 'Sun';
  if (SKIP_DAYS.includes(day)) {
    return { allowed: false, reason: `skip_days lists ${day}`, day };
  }
  if (QUIET_HOURS && insideWindow(now.getHours() * 60 + now.getMinutes(), QUIET_HOURS)) {
    return { allowed: false, reason: `inside quiet_hours ${QUIET_HOURS}`, day };
  }
  return { allowed: true, reason: 'no gate tripped', day };
}

/** Today, as the two ISO instants the calendar wants. */
function todayRange(now: Date): { min: string; max: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { min: start.toISOString(), max: new Date(start.getTime() + 86400000).toISOString() };
}

interface Section {
  readonly account: string;
  readonly kind: 'calendar' | 'email';
  readonly lines: readonly string[];
  readonly failed: boolean;
}

/** `YYYY-MM-DD` in LOCAL time, which is the name the daily ledgers carry. */
function dayName(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/**
 * One line of a `MEMORY/daily/<date>.md` ledger, as the supervisor writes it:
 *
 *     - **PROMPTS/prompt-prepare-me.md** | Completed | 441.1s | $0.4642 | 2026-09-09T04:07:23.340Z
 *
 * Parsed positionally on the pipes. A line that does not have the shape is
 * SKIPPED rather than guessed at -- these files also carry prose, and inventing a
 * task run out of a heading would put a number in the brief that means nothing.
 */
interface Run {
  readonly task: string;
  readonly status: string;
  readonly costUsd: number;
  readonly at: number;
}

function parseDaily(text: string): Run[] {
  const runs: Run[] = [];
  for (const line of text.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 5) continue;
    const task = /^-\s+\*\*(.+)\*\*$/.exec(cells[0] ?? '')?.[1];
    if (task === undefined) continue;
    const at = Date.parse(cells[4] ?? '');
    if (Number.isNaN(at)) continue;
    runs.push({
      task,
      status: cells[1] ?? '(no status)',
      costUsd: Number.parseFloat((cells[3] ?? '').replace('$', '')) || 0,
      at,
    });
  }
  return runs;
}

/**
 * The COUNTED half of the LAST 24H block, from runs the ledgers actually record.
 *
 * Arithmetic over a table, so it cannot be wrong the way a generated summary can.
 * The model's digest is appended BELOW this rather than instead of it -- see the
 * header. Failures are named individually because that is the part of the day a
 * person acts on.
 */
function activityLines(recent: readonly Run[]): string[] {
  if (recent.length === 0) return ['No task runs recorded in the last 24h.'];

  const spent = recent.reduce((sum, r) => sum + r.costUsd, 0);
  const failed = recent.filter((r) => r.status.toLowerCase() !== 'completed');
  const lines = [`${recent.length} task run(s), $${spent.toFixed(2)}, ${failed.length} not completed.`];
  for (const f of failed.slice(0, FAILURES_SHOWN)) lines.push(`${f.task} - ${f.status}`);
  if (failed.length > FAILURES_SHOWN) lines.push(`and ${failed.length - FAILURES_SHOWN} more not completed`);
  return lines;
}

/** One run, as the digest call is shown it. */
const digestRow = (r: Run) => `- ${r.task} | ${r.status} | $${r.costUsd.toFixed(4)}`;

/** The model's bullets, stripped of their markers and capped at the task's six. */
function digestLines(answer: string): string[] {
  return answer.split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter((l) => l.length > 0)
    .slice(0, DIGEST_BULLETS);
}

// --- the three prompts ------------------------------------------------------
//
// Each carries a SHOUTED MARKER on its own -- WHY IT MATTERS, LAST 24 HOURS,
// TIGHTEN -- because that is what lets a test say WHICH question was asked, and
// "the tighten call did not happen this morning" is a property worth asserting.

/** Site 1. Sender and subject only; see the header for why nothing else. */
function whyPrompt(envelopes: readonly string[]): string {
  return [
    'WHY IT MATTERS. Below are the emails waiting in one person\'s inbox this',
    'morning, each as its sender and its subject.',
    '',
    'For EACH one, write a single clause of at most twelve words saying why it',
    'matters to him today -- or why it does not. Do not repeat the sender or the',
    'subject. Do not invent a fact that is not in the line you were given. If an',
    'email plainly does not matter, say so plainly.',
    '',
    'Answer with one numbered line per email, in the SAME ORDER, and nothing else:',
    '  1. <clause>',
    '  2. <clause>',
    '',
    ...envelopes.map((e, i) => `${i + 1}. ${e}`),
  ].join('\n');
}

/**
 * Read one clause per email out of a numbered answer, or THROW.
 *
 * STRICT ON PURPOSE. A partial answer would print some lines with a judgement and
 * some without, and the reader could not tell "nothing to say" from "the model
 * skipped it". The account's error edge is what catches this, so the brief
 * survives the refusal.
 */
function parseWhyLines(answer: string, count: number): string[] {
  const out = new Array<string>(count).fill('');
  for (const raw of answer.split('\n')) {
    const found = /^\s*(\d+)\s*[.)]\s*(.+)$/.exec(raw);
    if (!found) continue;
    const at = Number.parseInt(found[1] ?? '', 10) - 1;
    if (at < 0 || at >= count) continue;
    if (out[at] === '') out[at] = (found[2] ?? '').trim();
  }
  const missing = out.findIndex((v) => v === '');
  if (missing !== -1) {
    throw new Error(
      `the model returned no why-line for email ${missing + 1} of ${count}. Refusing a ` +
      'half-judged list: a line with no clause reads the same as an email that did not matter.',
    );
  }
  return out;
}

/** Site 2. The rows themselves, so the digest is grounded in the ledger. */
function digestPrompt(rows: readonly string[]): string {
  return [
    'LAST 24 HOURS. Below is one line per automated task run on this person\'s',
    'machine in the last day: which task, how it ended, what it cost.',
    '',
    `Summarise the day in 3 to ${DIGEST_BULLETS} bullets, each starting with "- ".`,
    'Say what actually happened and what he should look at. Lead with anything that',
    'failed. Use only the rows below; do not invent a cause for a failure.',
    '',
    ...rows,
  ].join('\n');
}

/** Site 3. Asked only when the assembled brief is over the word cap. */
function tightenPrompt(brief: string, words: number): string {
  return [
    `TIGHTEN. This morning briefing is ${words} words and must be at most ${MAX_WORDS} words.`,
    '',
    'Rewrite it shorter. Keep every time, name, number and dollar amount exactly as',
    'written, and keep the section headings. Drop repetition and filler, not facts.',
    'Return only the rewritten briefing, with nothing before or after it.',
    '',
    brief,
  ].join('\n');
}

const wordCount = (text: string) => text.split(/\s+/).filter((w) => w.length > 0).length;

function degraded(ctx: Record<string, unknown>, from: string, account: string, kind: Section['kind']): Section {
  const cause = ctxOf(ctx).inputs[from];
  const message = cause instanceof Error ? cause.message : String(cause);
  return { account, kind, failed: true, lines: [`${kind} unavailable: ${message.slice(0, 120)}`] };
}

export default defineAutomation({
  id: ID,
  label: 'Daily brief',

  uses: ['google:calendar-list', 'google:gmail-search', 'file:read', 'notify', 'llm:pi'],

  build({ google, notify, sink, file, llm }) {
    if (ACCOUNTS.length === 0) {
      throw new Error(`${ID} has an empty ACCOUNTS list, so it would gather nothing and send an empty brief.`);
    }

    /**
     * Shorten an over-long brief, OR SEND IT LONG AND SAY WHY.
     *
     * The only call in this template whose job is purely cosmetic, and therefore
     * the only one allowed to fail softly. An untightened brief is not WRONG --
     * it is complete, accurate and long -- so trading it for no brief at all,
     * because a shortener was unreachable, is strictly the worse outcome on the
     * owner's most important daily job. Fail-fast is for output that would be
     * wrong, and the other two calls in this file keep it for exactly that reason:
     * a missing why-line and a missing digest are missing CONTENT.
     *
     * WHAT IS NOT ALLOWED is arriving long with no explanation. The owner must be
     * able to tell "long because the day is busy" from "long because the
     * shortener broke", so the degradation announces itself, names its cause, and
     * goes FIRST -- ahead of the wall of text it is the explanation for.
     *
     * THE CATCH IS AROUND THIS CALL ONLY, not around `compose`. A blanket guard
     * would also swallow a failure of the gather or the assembly, which are the
     * failures that must still be loud.
     */
    async function tighten(assembled: string, words: number): Promise<string> {
      try {
        return (await llm.ask(tightenPrompt(assembled, words))).trim();
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        const notice = [
          `[NOT SHORTENED] This brief is ${words} words, over the ${MAX_WORDS}-word limit,`,
          `because the shortener could not be reached: ${why.slice(0, 120)}`,
        ];
        /*
         * AFTER THE FIRST LINE, NOT BEFORE IT.
         *
         * This text is delivered as a Telegram message, so its FIRST LINE is the
         * notification preview on the owner's phone -- the whole of what he sees
         * before opening anything. Putting the notice there costs him the one
         * thing the preview is for (this is your 07:00 briefing) to tell him
         * about a formatting degradation he has not yet been inconvenienced by.
         * Second position is still above the fold and still precedes the wall of
         * text it explains.
         */
        const [greeting, ...rest] = assembled.split('\n');
        return [greeting, ...notice, ...rest].join('\n');
      }
    }

    // ONE PAIR OF NODES PER ACCOUNT, plus one error handler each. The fan-out is
    // built here, at build time, from a literal -- which is why the plan can list
    // every path before anything runs.
    const gathered: string[] = [];
    const accountNodes = ACCOUNTS.flatMap((account, index) => {
      const n = index + 1;
      const cal = `calendar-${n}`;
      const mail = `email-${n}`;
      gathered.push(cal, `${cal}-down`, mail, `${mail}-down`);

      return [
        step(cal, {
          after: [{ from: 'gate', port: 0 }],
          onError: `${cal}-down`,
        }, async (): Promise<Section> => {
          const { min, max } = todayRange(new Date());
          const out = await google('calendar-list', [
            '--account', account, '--time-min', min, '--time-max', max,
            '--max-results', String(CALENDAR_MAX_ITEMS),
          ]);
          const events = rowsOf(out, 'events');
          const lines = events.map((e) => {
            const when = whenOf(textOf(e, 'start') || textOf(e, 'start_time'));
            const where = textOf(e, 'location');
            return `${when} - ${textOf(e, 'summary') || '(untitled)'}${where ? ` - ${where}` : ''}`;
          });
          return {
            account, kind: 'calendar', failed: false,
            lines: lines.length > 0 ? lines : ['No events today.'],
          };
        }),

        // "A single failing account must never abort the whole brief" -- the
        // sentence, as an edge.
        step(`${cal}-down`, {}, async (ctx) => degraded(ctx, cal, account, 'calendar')),

        step(mail, {
          after: [{ from: 'gate', port: 0 }],
          onError: `${mail}-down`,
        }, async (): Promise<Section> => {
          const out = await google('gmail-search', [
            '--account', account, '--query', EMAIL_QUERY, '--max-results', String(EMAIL_MAX_ITEMS * 2),
          ]);
          const messages = rowsOf(out, 'messages').slice(0, EMAIL_MAX_ITEMS);
          const envelopes = messages.map(
            (m) => `${textOf(m, 'from') || '(unknown)'} - ${textOf(m, 'subject') || '(no subject)'}`,
          );
          if (envelopes.length === 0) {
            return { account, kind: 'email', failed: false, lines: ['Nothing flagged.'] };
          }
          // SITE 1. One call for the whole inbox; the header holds the argument.
          // Unguarded, so a refused or malformed answer takes this account's error
          // edge and the rest of the brief still goes out.
          const whys = parseWhyLines(await llm.ask(whyPrompt(envelopes)), envelopes.length);
          return {
            account, kind: 'email', failed: false,
            lines: envelopes.map((e, i) => `${e} - ${whys[i]}`),
          };
        }),

        step(`${mail}-down`, {}, async (ctx) => degraded(ctx, mail, account, 'email')),
      ];
    });

    return workflow(ID, 'Daily brief', [
      trigger('wake'),

      // 1. THE GATE, computed as a step so its REASON survives into the skip path.
      //    A branch forwards its own input, not its verdict, so a branch that
      //    decided alone could only tell the skip step that it had been skipped --
      //    never why.
      step('gate-check', { after: ['wake'] }, async () => gateNow(new Date())),

      // 2. GATE BEFORE ANY OTHER WORK. The skip port blocks every gather step, so
      //    an off-window catch-up fire reads nothing and sends nothing -- which is
      //    what the live task asks a model to remember to do.
      branch('gate', { after: ['gate-check'], outputs: ['brief', 'skip'] }, async (ctx) => {
        return (requireInput(ctx, 'gate-check') as Gate).allowed ? 0 : 1;
      }),

      step('skipped', { after: [{ from: 'gate', port: 1 }] }, async (ctx) => {
        const gate = requireInput(ctx, 'gate') as Gate;
        return `Briefing skipped (${gate.reason})`;
      }),

      ...accountNodes,

      // 3. LAST 24H, from the supervisor's own per-day ledgers. Gated with the
      //    rest -- "GATE before doing any other work" applies to reading files as
      //    much as to reaching Google -- and given its own error edge for the same
      //    reason each account has one: a missing ledger must not cost the brief.
      step('activity', { after: [{ from: 'gate', port: 0 }], onError: 'activity-down' }, async () => {
        const now = new Date();
        const yesterday = new Date(now.getTime() - 86400000);
        // BOTH DAYS, because "last 24h" crosses midnight and a 07:00 brief that
        // read only today's file would report on seven hours and call it a day.
        const present = await file.list(DAILY_DIR).catch(() => [] as string[]);
        const wanted = [dayName(yesterday), dayName(now)]
          .map((d) => `${d}.md`)
          .filter((n) => present.includes(n));
        const runs = (await Promise.all(wanted.map((n) => file.read(`${DAILY_DIR}/${n}`))))
          .flatMap(parseDaily);
        const since = now.getTime() - 86400000;
        const recent = runs.filter((r) => r.at >= since);
        const counted = activityLines(recent);
        // SITE 2. NO RUNS MEANS NO CALL: there is nothing to summarise, and a
        // morning with a quiet machine should not cost a model turn to say so.
        if (recent.length === 0) return counted;
        const digest = digestLines(await llm.ask(digestPrompt(recent.slice(0, DIGEST_ROWS).map(digestRow))));
        return [...counted, ...digest];
      }),
      step('activity-down', {}, async (ctx) => {
        const cause = ctxOf(ctx).inputs['activity'];
        const message = cause instanceof Error ? cause.message : String(cause);
        return [`Activity unavailable: ${message.slice(0, 120)}`];
      }),

      // 4. FAN-IN. `drain` schedules a node only when EVERY inbound edge is
      //    decided, so this waits for all accounts -- including the ones whose
      //    error edge fired.
      merge('compose', { after: [...gathered, 'activity', 'activity-down'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const sections = gathered
          .map((id) => c.inputs[id])
          .filter((v): v is Section => v !== undefined && (v as Section).kind !== undefined);

        const gate = gateNow(new Date());
        const lines = [`Good morning. Briefing for ${gate.day}, ${new Date().toISOString().slice(0, 10)}.`];

        for (const kind of ['calendar', 'email'] as const) {
          const of = sections.filter((s) => s.kind === kind);
          if (of.length === 0) continue;
          const total = of.reduce((sum, s) => sum + (s.failed ? 0 : s.lines.length), 0);
          lines.push('', `${kind.toUpperCase()} (${total})`);
          for (const s of of) {
            if (ACCOUNTS.length > 1) lines.push(`  ${s.account}`);
            for (const line of s.lines) lines.push(`- ${line}`);
          }
        }

        // LAST, as the live task's own message shape puts it: the day ahead first,
        // then what happened behind you.
        const activity = (c.inputs['activity'] ?? c.inputs['activity-down']) as string[] | undefined;
        if (activity !== undefined) {
          lines.push('', 'LAST 24H');
          for (const line of activity) lines.push(`- ${line}`);
        }

        // SITE 3. TIGHTEN ONLY WHAT IS TOO LONG. The live task sets `max_words`,
        // so a brief already under it is already compliant and a call would buy
        // nothing -- which on an ordinary quiet morning is every morning.
        const assembled = lines.join('\n');
        const words = wordCount(assembled);
        const brief = words <= MAX_WORDS ? assembled : await tighten(assembled, words);

        // The durable record, whether or not a channel exists to send it to, and
        // it is what was SENT rather than what was assembled -- a record of a
        // message nobody received is a record of the wrong thing. The live task
        // makes the first point in prose: "the brief is preserved even when no
        // channel is configured".
        await sink(c.key('brief'), brief);
        return brief;
      }),

      // 4. DELIVER ONCE. Keyed on the occurrence, so a re-fire of the same 07:00
      //    -- a crash and resume, a double schedule tick -- cannot send twice.
      //    THE SAME `Ctx.key` AS THE SINK ABOVE, deliberately: they are the same
      //    fact recorded twice, and the two at-most-once ledgers are separate
      //    directories precisely so one may spend a key without spending the other.
      step('deliver', { after: ['compose'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const brief = requireInput(ctx, 'compose') as string;
        const result = await notify(c.key('brief'), brief);
        return result.sent ? 'sent' : `not sent: ${result.reason}`;
      }),
    ]);
  },
});
