/**
 * AMBIENT WATCH -- check a few signals every quarter hour and, almost always, say
 * nothing.
 *
 * TEMPLATE, DRAFT. Buildable today; not yet proved on a live run. Copy it with
 * `node scripts/new-automation.js ambient-watch <name>`.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/SELF/ambient-watch.md`
 * ---------------------------------------------------------------------------
 *
 * The task the owner paused, and the clearest case in his whole tree for moving
 * a rule out of prose. Its correctness is entirely about RESTRAINT, and every
 * restraint in it is an instruction a model may or may not follow:
 *
 *   "DEFAULT TO SILENCE. Doing nothing is the correct outcome most of the time."
 *   "you may push ME at most a tiny number of times per hour"
 *   "If STATE.md is absent, this is your FIRST run: PRIME only ... so you do not
 *    fire on the whole backlog"
 *   "collect ONLY what is NEW versus STATE (dedup here so you never re-surface an
 *    old thing)"
 *
 * Here the rate limit is arithmetic over a timestamp list, the dedup is a set
 * difference, and PRIME is a branch on an empty cursor. None of them can be
 * forgotten by a tired model at 3am.
 *
 * ---------------------------------------------------------------------------
 * WHAT CHANGED FROM THE TASK, ON PURPOSE
 * ---------------------------------------------------------------------------
 *
 * `CONFIG/ambient-watch.json` and its `enabled` master switch are GONE. The task
 * IS the switch: `Status: Paused` means the supervisor never runs it, which is
 * the same control with one fewer place to disagree with itself. The 2026-08-05
 * pause of the live task was done that way already.
 *
 * The `act` outcome -- "DRAFT a task file for me to approve" -- IS BACK. The task
 * says twice that drafting survives the gates that silence a notification: "you
 * may still DRAFT (a Draft is silent)" inside quiet hours, and "If the `notify`
 * tool is unavailable, do NOT fail: fall back to DRAFTING". So a fresh signal the
 * watch MAY NOT SPEAK ABOUT is written to `TASKS/SELF/` as a `Status: Draft` file
 * instead of being swallowed, which closes the hole where quiet hours and the
 * hourly cap quietly ate real signals.
 *
 * ---------------------------------------------------------------------------
 * THE PER-SIGNAL JUDGEMENT, AND WHY IT IS A `choose` AND NOT AN `ask`
 * ---------------------------------------------------------------------------
 *
 * The task's `act | notify | ignore` decision is made here, one call per FRESH
 * signal, through `llm.choose`. It is the call site `choose` was built for: the
 * answer picks a BRANCH PORT, so prose would need an enum parser in every copy of
 * this template and a parse miss would silently take the branch nobody chose.
 *
 * "WHEN UNSURE BETWEEN TWO LEVELS, PICK THE QUIETER ONE" is the task's rule, and
 * it is encoded as the ORDER of `SIGNAL_LEVELS` -- quietest first -- plus a
 * sentence in the prompt naming that order as the tie-break. NOT as an adjustment
 * applied to whatever came back: that would be a second copy of the rule, free to
 * disagree with the first, and this codebase's log is mostly stories about two
 * copies disagreeing.
 *
 * A `choose` THAT THROWS FAILS THE RUN. Nothing catches it. Defaulting to silence
 * would make a watch that has stopped judging look exactly like a watch with
 * nothing to say -- the one failure mode a watch cannot have, and precisely the
 * one `choose` refuses to have inside itself.
 *
 * WHAT THE MODEL IS AND IS NOT TOLD: one signal line, which is a sender and a
 * subject or an event title and a time. The task also says "using MY standing
 * preferences (read the top of `MEMORY/core.md`)"; this watch declares
 * `file:write` WITHOUT `file:read`, so it cannot open that file, and the
 * preferences stay cut rather than being smuggled in by widening the declaration.
 *
 * COST: one model turn per fresh signal, so a quarter-hourly watch pays only for
 * what is genuinely new -- the cursor, not the inbox, sets the bill. A priming run
 * and a run with nothing new ask NOTHING, which is what keeps the first run from
 * judging the whole backlog.
 */

import {
  branch, ctxOf, insideWindow, merge, requireInput, rowsOf, step, textOf, trigger, workflow,
} from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'ambient-watch';

// --- the editable chips -----------------------------------------------------

const EMAIL_QUERY = 'newer_than:1d is:important is:unread';
/** Hard cap on how often this may interrupt you. */
const MAX_NOTIFIES_PER_HOUR = 2;
/** "HH:MM-HH:MM" local. Inside it the watch still LOOKS, but never speaks. */
const QUIET_HOURS = '22:00-07:00';
/** A calendar event closer than this is worth a nudge. */
const IMMINENT_MINUTES = 30;
/** How many seen ids to carry forward. The list is a cursor, not an archive. */
const SEEN_CAP = 200;
/** Where a silent draft lands, RELATIVE TO YOUR DATA ROOT. */
const DRAFT_DIR = 'TASKS/SELF';
/** Which role a drafted task names. It is inert until you flip it to Pending. */
const DRAFT_AGENT = 'secretary';

interface Cursor {
  readonly seen: readonly string[];
  readonly notifiedAt: readonly string[];
  readonly primed: boolean;
}

function asCursor(raw: Record<string, unknown>): Cursor {
  const list = (key: string): readonly string[] => {
    const value = raw[key];
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  };
  return { seen: list('seen'), notifiedAt: list('notifiedAt'), primed: raw['primed'] === true };
}

interface Signal { readonly id: string; readonly text: string; }

/**
 * The task's three outcomes, QUIETEST FIRST. The order IS the tie-break rule --
 * see the header -- so reordering this array changes behaviour, and the prompt
 * below tells the model that the order means something.
 */
const SIGNAL_LEVELS = ['ignore', 'act', 'notify'] as const;
type Level = (typeof SIGNAL_LEVELS)[number];

/** One signal, one question. Bounded: it sees the signal line and nothing else. */
function judgePrompt(signal: Signal): string {
  return [
    'You are an ambient watch for one busy person. One new signal has arrived from',
    'his mail or his calendar. Decide how loudly it deserves to be surfaced.',
    '',
    `SIGNAL: ${signal.text}`,
    '',
    'The options are listed from QUIETEST to LOUDEST, and that order is a rule: if',
    'you are unsure between two of them, choose the one listed EARLIER. Silence is',
    'the correct answer most of the time.',
    '',
    '- ignore: routine. Newsletters, receipts, automated notices, anything he is no',
    '  worse off never seeing.',
    '- act: real, but it can wait. Worth writing down for him to read later. Nobody',
    '  is interrupted.',
    '- notify: interrupt him now. Only for something he would be measurably worse',
    '  off learning an hour from now -- a meeting about to start, a deadline today,',
    '  a person blocked on his answer.',
  ].join('\n');
}

/** `2026-09-10T14:03:11.000Z` -> `2026-09-10-1403`. A legal filename everywhere. */
function fileStamp(at: string): string {
  const t = new Date(at);
  const iso = Number.isNaN(t.getTime()) ? new Date().toISOString() : t.toISOString();
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

/**
 * A `Status: Draft` task file, in the shape every real task in `TASKS/` uses:
 * an `# Task:` title line, then flat `Key: Value` frontmatter.
 *
 * NO `Schedule:` FIELD, deliberately -- the live task says so, and a draft that
 * armed itself on a clock would be the opposite of something waiting for approval.
 * `Status: Draft` is what keeps the supervisor from picking it up; changing that
 * one word to `Pending` is the whole approval gesture.
 */
function draftTask(signals: readonly Signal[], why: string, at: string): string {
  return [
    `# Task: Ambient signals held back on ${at.slice(0, 10)}`,
    'Status: Draft',
    'Priority: Medium',
    `Agent: ${DRAFT_AGENT}`,
    'Folder: SELF',
    'Tags: ambient-draft',
    '',
    '## Description',
    '',
    `The ambient watch found ${signals.length} new signal(s) it was not allowed to speak`,
    `about (${why}), so it wrote them here instead of dropping them.`,
    '',
    'Review each one and either act on it or delete this file. Flip Status to',
    'Pending only if you want an agent to work on it.',
    '',
    ...signals.map((s) => `- ${s.text}`),
    '',
  ].join('\n');
}

export default defineAutomation({
  id: ID,
  label: 'Ambient watch',

  // `file:write` WITHOUT `file:read`, and that is worth noticing: this watch may
  // create a draft task and may not open any of the owner's files. Two permissions
  // rather than one is exactly what makes that statable on a plan.
  uses: ['google:gmail-search', 'google:calendar-list', 'notify', 'state', 'file:write', 'llm:pi'],

  build({ google, notify, sink, state, file, llm, account }) {
    if (!account) {
      throw new Error(
        `${ID} needs an account to watch: add an "Automation Account: <email>" field ` +
        'to the task that runs it.',
      );
    }

    return workflow(ID, 'Ambient watch', [
      trigger('tick'),

      // 1. THE CURSOR FIRST, so every gather step can be deduplicated against it
      //    rather than re-deciding what "new" means.
      step('cursor', { after: ['tick'] }, async () => asCursor(await state.read())),

      // 2. GATHER. Each source has its own error edge: one dead API must not cost
      //    the other's signals, which is the same rule the daily briefing states
      //    in prose per account.
      step('mail', { after: ['cursor'], onError: 'mail-down' }, async (): Promise<Signal[]> => {
        const out = await google('gmail-search', ['--account', account, '--query', EMAIL_QUERY, '--max-results', '15']);
        return rowsOf(out, 'messages')
          .filter((m) => textOf(m, 'id') !== '')
          .map((m) => ({
            id: `mail:${textOf(m, 'id')}`,
            text: `important mail: ${textOf(m, 'from') || '(unknown)'} - ${textOf(m, 'subject') || '(no subject)'}`,
          }));
      }),
      step('mail-down', {}, async () => [] as Signal[]),

      step('diary', { after: ['cursor'], onError: 'diary-down' }, async (): Promise<Signal[]> => {
        const now = new Date();
        const out = await google('calendar-list', [
          '--account', account,
          '--time-min', now.toISOString(),
          '--time-max', new Date(now.getTime() + IMMINENT_MINUTES * 60000).toISOString(),
          '--max-results', '20',
        ]);
        // KEYED ":imminent", exactly as the task says, so the same meeting can fire
        // once as new and once as imminent, and never twice as either.
        return rowsOf(out, 'events')
          .filter((e) => textOf(e, 'id') !== '')
          .map((e) => ({
            id: `event:${textOf(e, 'id')}:imminent`,
            text: `starting soon: ${textOf(e, 'summary') || '(untitled)'} at ${textOf(e, 'start') || '(no time)'}`,
          }));
      }),
      step('diary-down', {}, async () => [] as Signal[]),

      // 3. DECIDE. Everything restraining this automation happens here: the gates
      //    are arithmetic, and the one judgement is the model's.
      merge('decide', { after: ['cursor', 'mail', 'mail-down', 'diary', 'diary-down'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const cursor = requireInput(ctx, 'cursor') as Cursor;
        const found = [
          ...((c.inputs['mail'] ?? c.inputs['mail-down']) as Signal[]),
          ...((c.inputs['diary'] ?? c.inputs['diary-down']) as Signal[]),
        ];

        const known = new Set(cursor.seen);
        const fresh = found.filter((s) => !known.has(s.id));
        const nextSeen = [...cursor.seen, ...fresh.map((s) => s.id)].slice(-SEEN_CAP);

        const now = new Date(c.event.at);
        const anHourAgo = now.getTime() - 3600_000;
        const recent = cursor.notifiedAt.filter((at) => Date.parse(at) > anHourAgo);
        const inQuietHours = insideWindow(now.getHours() * 60 + now.getMinutes(), QUIET_HOURS);

        // JUDGE ONLY WHAT IS WORTH JUDGING. A priming run finds the whole backlog
        // fresh by definition, and a run with nothing new has nothing to ask
        // about, so both ask the model NOTHING -- which is also the difference
        // between a bill set by the cursor and one set by the inbox.
        //
        // NOT WRAPPED IN A CATCH, deliberately: a `choose` that cannot reach a
        // level throws, and that throw fails this step and the run. See the header.
        const judged = cursor.primed && fresh.length > 0
          ? await Promise.all(fresh.map(async (signal) => {
            const { choice } = await llm.choose(judgePrompt(signal), SIGNAL_LEVELS);
            return { signal, level: choice as Level };
          }))
          : [];
        // `ignore` is dropped here and nowhere else: it still reaches `nextSeen`
        // above, so a signal judged routine is judged ONCE and never again.
        const report = judged.filter((j) => j.level !== 'ignore').map((j) => j.signal);
        const mustSpeak = judged.some((j) => j.level === 'notify');

        // EVERY REASON TO STAY QUIET, in order -- the first that applies is the one
        // reported, and an empty string is the only way through to speaking.
        //
        // THE FIRST RUN PRIMES AND SAYS NOTHING. Without this the watch fires on
        // the entire backlog the moment it is armed, which is how a useful signal
        // trains its reader to mute it.
        let reason = '';
        if (!cursor.primed) reason = 'first run -- primed, said nothing';
        else if (fresh.length === 0) reason = 'nothing new';
        else if (report.length === 0) reason = `all ${fresh.length} new signal(s) judged routine`;
        else if (!mustSpeak) reason = 'worth writing down, not worth interrupting';
        else if (inQuietHours) reason = `inside quiet_hours ${QUIET_HOURS}`;
        else if (recent.length >= MAX_NOTIFIES_PER_HOUR) reason = `already spoke ${recent.length} time(s) this hour`;

        // THREE OUTCOMES. Two of the reasons above are the model's (`routine`,
        // `not worth interrupting`) and the rest are the task's own gates, and the
        // split between DRAFTING and STAYING QUIET treats them identically on
        // purpose: a gate that forbids SPEAKING does not forbid DRAFTING ("you may
        // still DRAFT -- a Draft is silent"), and neither does a judgement of
        // `act`. What is never drafted is what nothing thought worth surfacing --
        // a watch that files paperwork about routine mail is a watch you mute.
        //
        // A PRIMING RUN NEVER DRAFTS, and `report` is empty on one by construction
        // because nothing was judged.
        const outcome = reason === '' ? 'speak' : (report.length > 0 ? 'draft' : 'stay-quiet');

        return { report, nextSeen, recent, outcome, reason, at: c.event.at };
      }),

      branch('worth-saying', {
        after: ['decide'],
        outputs: ['speak', 'draft', 'stay-quiet'],
      }, async (ctx) => {
        const decided = (requireInput(ctx, 'decide') as { outcome: string }).outcome;
        return decided === 'speak' ? 0 : decided === 'draft' ? 1 : 2;
      }),

      // 4. SPEAK. One message may carry several items and counts as ONE against
      //    the per-hour cap -- the task's own rule.
      step('speak', { after: [{ from: 'worth-saying', port: 0 }] }, async (ctx) => {
        const c = ctxOf(ctx);
        const decision = requireInput(ctx, 'worth-saying') as
          { report: Signal[]; nextSeen: string[]; recent: string[]; at: string };
        const text = ['[ambient]', ...decision.report.map((s) => `- ${s.text}`)].join('\n');
        const result = await notify(c.key('ambient'), text);

        // "If the `notify` tool is unavailable, do NOT fail: fall back to
        // DRAFTING." The task's own fallback, and NOT a rare path: a data root
        // with no channel configured takes it on every run. Without it the signal
        // this watch judged worth interrupting for would vanish silently, which is
        // the one failure mode a watch cannot have.
        let drafted = '';
        if (!result.sent && result.reason !== 'already-notified') {
          drafted = `${DRAFT_DIR}/draft-ambient-${fileStamp(decision.at)}.md`;
          await file.write(drafted, draftTask(decision.report, `notify unavailable: ${result.reason}`, decision.at));
        }

        // THE TIMESTAMP IS RECORDED ONLY WHEN SOMETHING WAS ACTUALLY SENT, for the
        // same reason notify only spends its key on a send: a rate limiter that
        // counts messages nobody received throttles the ones they would have.
        await state.write({
          seen: decision.nextSeen,
          notifiedAt: result.sent ? [...decision.recent, decision.at] : decision.recent,
          primed: true,
        });
        if (result.sent) return `spoke about ${decision.report.length} signal(s)`;
        return `not sent (${result.reason})${drafted ? `, drafted ${drafted}` : ''}`;
      }),

      // 5. DRAFT -- the task's `act` outcome. It fires either because the model
      //    judged a signal worth writing down and not worth interrupting for, or
      //    because a gate forbade speaking about one it did think worth saying: a
      //    draft is silent, so neither reason has cause to forbid it, and the owner
      //    finds it in the morning instead of never hearing about it.
      step('draft', { after: [{ from: 'worth-saying', port: 1 }] }, async (ctx) => {
        const decision = requireInput(ctx, 'worth-saying') as
          { report: Signal[]; nextSeen: string[]; recent: string[]; reason: string; at: string };
        const at = `${DRAFT_DIR}/draft-ambient-${fileStamp(decision.at)}.md`;
        await file.write(at, draftTask(decision.report, decision.reason, decision.at));
        // The cursor advances exactly as it does on the quiet path: a signal that
        // has been written down must not resurface as new an hour later.
        await state.write({ seen: decision.nextSeen, notifiedAt: decision.recent, primed: true });
        return `drafted ${decision.report.length} signal(s) to ${at} (${decision.reason})`;
      }),

      // 6. STAY QUIET -- the common case, and a real outcome rather than a
      //    fall-through. The cursor still advances: a signal seen on this run must
      //    not resurface as new tomorrow morning.
      step('stay-quiet', { after: [{ from: 'worth-saying', port: 2 }] }, async (ctx) => {
        const decision = requireInput(ctx, 'worth-saying') as
          { nextSeen: string[]; recent: string[]; reason: string };
        await state.write({ seen: decision.nextSeen, notifiedAt: decision.recent, primed: true });
        return `ambient: nothing to surface (${decision.reason})`;
      }),

      merge('record', { after: ['speak', 'draft', 'stay-quiet'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const line = (c.inputs['speak'] ?? c.inputs['draft'] ?? c.inputs['stay-quiet']) as string;
        await sink(c.key('tick'), line);
        return line;
      }),
    ]);
  },
});
