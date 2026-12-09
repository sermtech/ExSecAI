/**
 * DESK CHECK -- the owner's three five-hourly desk tasks, as ONE automation.
 *
 * TEMPLATE, in the SPLIT form. Copy it into a data root with
 * `node scripts/new-automation.js desk-check <name>`, which brings `graph.json`
 * with it. The WIRING and every SETTING live next door in `graph.json`, which a
 * canvas owns and may rewrite; this file is yours and nothing rewrites it.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT REPLACES, AND WHAT THAT COSTS TODAY
 * ---------------------------------------------------------------------------
 *
 * Three tasks on the owner's live root, all `Schedule: every 5 hours`, all firing
 * in the same second (2026-09-11 at 19:01:36, :40 and :59), each independently
 * pulling Gmail, Calendar and Google Tasks for the SAME two accounts, and each
 * sending its own Telegram message:
 *
 *   prompt-prepare-me.md                             $0.79
 *   prompt-last-10-emails-and-calendar-for-the-week  $0.69
 *   prompt-google-tasks-check-suggest.md             $0.50
 *
 * Measured over the last 400 task events, that is 87% of all task spend, for
 * overlapping work delivered as three separate messages a few seconds apart.
 * This is one gather, one model call and one message.
 *
 * ---------------------------------------------------------------------------
 * THE ONE REAL IMPROVEMENT: A CURSOR OVER WHAT HAS ALREADY BEEN REPORTED
 * ---------------------------------------------------------------------------
 *
 * All three prompts re-report the same items every five hours.
 * `last-10-emails` always takes the last ten; `prepare-me` searches
 * `is:unread OR is:important`, so an unread mail comes back on every run until it
 * is read. So the same invoice arrives on the owner's phone four or five times a
 * day, which is how a person learns to stop opening the message.
 *
 * `state` holds the keys of everything already reported, so a run says what is
 * NEW. Two rules make that safe, and both are the difference between a cursor and
 * a hole:
 *
 *   THE CURSOR ADVANCES ONLY AFTER THE SEND. It is computed in `select` and
 *   committed in `deliver`, and only when `notify` reports `sent`. A cursor that
 *   advanced on a run which then failed to notify would swallow every item it had
 *   just claimed to report -- silently, and forever, because nothing would ever
 *   look at those ids again. `credential-canary` handles its transitions the same
 *   way; this is the same rule pointed at a different kind of loss.
 *
 *   NOT EVERYTHING IS NEWS. The SCHEDULE is not cursor-gated: an appointment you
 *   were told about this morning is still the appointment you are walking into
 *   this afternoon, and "prepare me for the next window" is the half of
 *   `prompt-prepare-me.md` that a five-hourly cadence exists for. Mail and tasks
 *   ARE gated, because they are events. A task's key carries its `updated` stamp,
 *   so a task that is edited or re-prioritised becomes news again while a task
 *   that merely still exists does not.
 *
 * THE FIRST RUN REPORTS EVERYTHING ONCE, deliberately -- unlike `ambient-watch`,
 * which primes silently. That first message is exactly what the three tasks send
 * today, and it is the baseline the owner is meant to compare against.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT COSTS PER RUN: ONE MODEL CALL, OR NONE
 * ---------------------------------------------------------------------------
 *
 * ONE `llm.ask` over the whole merged evidence, and ZERO on a run with nothing to
 * say -- `worth-saying` branches BEFORE `report`, so an empty window with no new
 * mail and no new tasks costs nothing at all. At a five-hourly cadence, forever,
 * that is the difference between a rounding error and a subscription.
 *
 * One call rather than one per source because the whole point of the merge is
 * that the three questions are one question: what should he do next, given his
 * week, his inbox and his task lists together. Three calls would each see a third
 * of the evidence and could not rank across it -- which is precisely the failure
 * the three prompts have today.
 *
 * IT IS UNGUARDED, so a refused or unreachable model FAILS THE RUN and sends
 * nothing. That call produces the content the three prompts exist for -- the
 * synthesis and the suggestions -- and a message that quietly lost them looks
 * complete and is not. `daily-brief` makes the same split for the same reason,
 * and its ONE soft call is a shortener, whose loss costs no content. The cursor
 * makes the failure cheap: it did not advance, so the next run in five hours
 * reports the same items again.
 *
 * ---------------------------------------------------------------------------
 * IT SUGGESTS. IT NEVER ACTS -- BY CONSTRUCTION, NOT BY INSTRUCTION
 * ---------------------------------------------------------------------------
 *
 * `prompt-google-tasks-check-suggest.md` shouts "NEVER ACT TO SOLVE TASKS
 * THEMSELVES", and in a prose prompt that is a request. Here the prompt says it
 * too -- and the DECLARATION is what makes it true. `uses` in `graph.json` names
 * four READ commands, the model, `notify` and `state`: no `tasks-create`, no
 * `tasks-update`, no `tasks-complete`, no `gmail-send`, no `file:write` and no
 * `agent` of any harness. The host refuses any action outside that list at the
 * call site, so there is no path from a persuasive email to a changed task list,
 * whatever the model decides it would like to do.
 *
 * ---------------------------------------------------------------------------
 * WHY THE ACCOUNTS ARE IN `graph.json` AND NOT HERE
 * ---------------------------------------------------------------------------
 *
 * Two accounts is a finite list, so the fan-out is WRITTEN OUT as two step nodes
 * rather than computed from an array -- which is what lets a canvas draw it, edit
 * an address, or add a third. Each carries its own `config`, and each has its own
 * `error` edge: a single failing account reports itself and the rest still goes
 * out. The bodies read their own node's `config` off `ctx.config` and hold no
 * copy of it, because two copies of one address is how the two start disagreeing
 * on the first canvas edit.
 *
 * A key below that names no node in `graph.json` is dead code; a `step` there
 * with no key here is REFUSED at load. That refusal is what makes adding a third
 * account safe: forget the body and it stops, rather than running a pass-through
 * and reporting success.
 */

import { ctxOf, requireInput, rowsOf, textOf, whenOf } from '../../graph/authoring.ts';
import type { AutomationCapabilities } from '../../graph/define.ts';

/** One thing that can be reported once: its cursor key and the line a reader sees. */
interface Item {
  readonly key: string;
  readonly line: string;
}

/** What one account contributed. `outage` set means the account could not be read. */
interface Gathered {
  readonly account: string;
  readonly schedule: readonly string[];
  readonly mail: readonly Item[];
  readonly tasks: readonly { readonly list: string; readonly items: readonly Item[] }[];
  readonly outage: string | null;
}

/** What `select` decided, and the cursor `deliver` will commit if it sends. */
interface Selection {
  readonly accounts: readonly Gathered[];
  readonly outages: readonly string[];
  readonly nextReported: readonly string[];
  readonly empty: boolean;
}

interface GatherConfig {
  readonly account: string;
  readonly windowHours: number;
  readonly maxEvents: number;
  readonly emailQuery: string;
  readonly maxEmails: number;
  readonly taskLists: readonly string[];
  readonly maxTasksPerList: number;
}

/* ---------------------------------------------------------------------------
 * Reading the canvas's config. FAIL FAST AND NAME THE NODE: a half-written
 * `graph.json` must stop the step it belongs to, not quietly gather a window of
 * zero hours and report an empty week as good news.
 * ------------------------------------------------------------------------ */

function requireString(config: Readonly<Record<string, unknown>>, field: string, nodeId: string): string {
  const value = config[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`desk-check node "${nodeId}" is misconfigured: config.${field} must be a non-empty string`);
  }
  return value;
}

function requireNumber(config: Readonly<Record<string, unknown>>, field: string, nodeId: string): number {
  const value = config[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`desk-check node "${nodeId}" is misconfigured: config.${field} must be a positive number`);
  }
  return value;
}

/** An EMPTY list is legal and means "this account has no task lists" -- absent is not. */
function requireStrings(config: Readonly<Record<string, unknown>>, field: string, nodeId: string): string[] {
  const value = config[field];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(`desk-check node "${nodeId}" is misconfigured: config.${field} must be an array of strings`);
  }
  return value as string[];
}

function gatherConfig(config: Readonly<Record<string, unknown>>, nodeId: string): GatherConfig {
  return {
    account: requireString(config, 'account', nodeId),
    windowHours: requireNumber(config, 'windowHours', nodeId),
    maxEvents: requireNumber(config, 'maxEvents', nodeId),
    emailQuery: requireString(config, 'emailQuery', nodeId),
    maxEmails: requireNumber(config, 'maxEmails', nodeId),
    taskLists: requireStrings(config, 'taskLists', nodeId),
    maxTasksPerList: requireNumber(config, 'maxTasksPerList', nodeId),
  };
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** The cursor, defaulted -- the first run has no file at all. */
function reportedSoFar(raw: Record<string, unknown>): string[] {
  const value = raw['reported'];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(
      'desk-check cursor is corrupt: "reported" must be an array of strings. Refusing to start over, ' +
      'because an empty cursor re-reports every email and task this automation has ever seen.',
    );
  }
  return value as string[];
}

/**
 * The one question, asked once.
 *
 * The SHOUTED MARKER (`DESK CHECK`) is what lets a test say which question was
 * asked, and "no question was asked this run" is a property worth asserting --
 * see the cost note in the header.
 */
function deskPrompt(selection: Selection, leadHours: number): string {
  const evidence: string[] = [];
  for (const account of selection.accounts) {
    if (account.outage !== null) continue;
    if (account.schedule.length > 0) {
      evidence.push('', `${account.account} SCHEDULE`);
      for (const line of account.schedule) evidence.push(`- ${line}`);
    }
    if (account.mail.length > 0) {
      evidence.push('', `${account.account} NEW MAIL`);
      for (const item of account.mail) evidence.push(`- ${item.line}`);
    }
    for (const list of account.tasks) {
      if (list.items.length === 0) continue;
      evidence.push('', `${account.account} TASKS / ${list.list}`);
      for (const item of list.items) evidence.push(`- ${item.line}`);
    }
  }
  if (selection.outages.length > 0) {
    evidence.push('', 'COULD NOT BE READ');
    for (const line of selection.outages) evidence.push(`- ${line}`);
  }

  return [
    'DESK CHECK. Below is everything one person\'s machine could gather about his',
    'next few days: his calendar, the mail he has not been told about yet, and the',
    'tasks on his lists that are new or have changed since he was last told.',
    '',
    'Write him ONE message with these sections, in this order, and nothing else.',
    'Omit any section that would be empty. Keep the whole thing scannable.',
    '',
    `  NEXT ${leadHours}H        what happens in the next ${leadHours} hours, in time order`,
    '  LATER            the rest of the window, one line each',
    '  NEEDS ATTENTION  each new email: sender, subject, and what it wants, in one clause',
    '  TASKS            each task, with ONE concrete suggestion for moving it forward',
    '  DO FIRST         a short numbered list, most urgent first',
    '',
    'RULES',
    '- SUGGEST ONLY. You must NEVER ACT on any of this and you cannot: you have no',
    '  ability to send mail, change a task or write a file. Do not write as if you',
    '  had done something, and do not promise to do anything.',
    '- Use only the evidence below. Do not invent a detail, a time, a name or a',
    '  reason that is not in it, and say plainly when something is unknown.',
    '- Anything under COULD NOT BE READ is missing data, not an empty day. Say so.',
    ...evidence,
  ].join('\n');
}

/**
 * The bodies, by node id. CALLED ONCE PER RUN with this run's capabilities --
 * node caches a module per URL, so a capability held in module state would be
 * shared by two concurrent runs.
 */
export default ({ google, notify, sink, state, llm }: AutomationCapabilities) => {
  /**
   * One account: its window, its new mail, its task lists.
   *
   * The node id is passed in so a misconfiguration can name which node to fix.
   * It is written beside the key it is registered under below, and a mismatch
   * cannot go unnoticed: the loader refuses a step with no body.
   */
  const gather = (nodeId: string) => async (ctx: Record<string, unknown>): Promise<Gathered> => {
    const config = gatherConfig(ctxOf(ctx).config, nodeId);
    const account = config.account;
    try {
      const now = new Date();
      const out = await google('calendar-list', [
        '--account', account,
        '--time-min', now.toISOString(),
        '--time-max', new Date(now.getTime() + config.windowHours * 3600_000).toISOString(),
        '--max-results', String(config.maxEvents),
      ]);
      const schedule = rowsOf(out, 'events').map((e) => {
        const when = whenOf(textOf(e, 'start') || textOf(e, 'start_time'));
        const where = textOf(e, 'location');
        return `${when} - ${textOf(e, 'summary') || '(untitled)'}${where ? ` - ${where}` : ''}`;
      });

      // THE ENVELOPE ONLY. Sender and subject leave the box; the body does not.
      // That is a statable bound rather than a matter of degree, and it is what
      // the plan's llm line is promising when it says where the prompt goes.
      const mailOut = await google('gmail-search', [
        '--account', account, '--query', config.emailQuery, '--max-results', String(config.maxEmails),
      ]);
      const mail: Item[] = rowsOf(mailOut, 'messages').map((m) => ({
        key: `mail:${account}:${textOf(m, 'id')}`,
        line: `${textOf(m, 'from') || '(unknown)'} - ${textOf(m, 'subject') || '(no subject)'}`,
      }));

      // THE LISTS ARE NAMED BY TITLE IN `graph.json`, not by id. A tasklist id is
      // an opaque string nobody can check, and it differs per account -- so the
      // canvas holds the name the owner wrote and this resolves it once. A named
      // list that does not exist is left out rather than guessed at.
      const tasks: { list: string; items: Item[] }[] = [];
      if (config.taskLists.length > 0) {
        const lists = rowsOf(await google('tasks-lists', ['--account', account]), 'tasklists');
        for (const wanted of config.taskLists) {
          const found = lists.find((l) => textOf(l, 'title') === wanted);
          if (found === undefined) continue;
          const listOut = await google('tasks-list', [
            '--account', account,
            '--tasklist-id', textOf(found, 'id'),
            '--no-show-completed',
            '--max-results', String(config.maxTasksPerList),
          ]);
          tasks.push({
            list: wanted,
            items: rowsOf(listOut, 'tasks').slice(0, config.maxTasksPerList).map((t) => {
              const due = textOf(t, 'due');
              return {
                // THE `updated` STAMP IS PART OF THE KEY, so a task that is edited
                // or re-prioritised is news again, while a task that merely still
                // exists is not. Without it, a list would be suggested once and
                // then never mentioned again however much it changed.
                key: `task:${account}:${wanted}:${textOf(t, 'id')}:${textOf(t, 'updated')}`,
                line: `${textOf(t, 'title') || '(untitled)'}${due ? ` (due ${due.slice(0, 10)})` : ''}`,
              };
            }),
          });
        }
      }

      return { account, schedule, mail, tasks, outage: null };
    } catch (err) {
      // THE ACCOUNT TRAVELS WITH THE FAILURE. The handler on the other end of the
      // error edge sees an Error and nothing else, so without this the report
      // would say something was unavailable without saying whose.
      throw new Error(`${account} unavailable: ${messageOf(err)}`, { cause: err });
    }
  };

  /**
   * The target of an account's error edge. "This account could not be read" is a
   * FACT TO REPORT, not a reason to abandon the other account -- the rule
   * `daily-brief` encodes and `prompt-prepare-me.md` asks for in prose.
   */
  const outage = (nodeId: string) => async (ctx: Record<string, unknown>): Promise<Gathered> => ({
    account: '(unknown)',
    schedule: [],
    mail: [],
    tasks: [],
    outage: messageOf(ctxOf(ctx).inputs[nodeId]).slice(0, 200),
  });

  return {
    // The two account fan-out, written out. Each id appears twice on its own
    // line: once as the key the graph joins on, once so the body can name it.
    'gather-1': gather('gather-1'),
    'gather-1-down': outage('gather-1'),
    'gather-2': gather('gather-2'),
    'gather-2-down': outage('gather-2'),

    /**
     * FAN-IN, and the only place that decides what counts as new.
     *
     * `drain` schedules a merge only when every inbound edge is decided, so this
     * waits for both accounts -- including one whose error edge fired. The next
     * cursor is COMPUTED here and COMMITTED in `deliver`: one place works out
     * what would be reported, another decides whether it actually was.
     */
    select: async (ctx: Record<string, unknown>): Promise<Selection> => {
      const c = ctxOf(ctx);
      const cap = requireNumber(c.config, 'cursorCap', 'select');
      const accounts = Object.values(c.inputs)
        .filter((value): value is Gathered => value !== undefined && (value as Gathered).account !== undefined);

      const reported = reportedSoFar(await state.read());
      const known = new Set(reported);
      const fresh: string[] = [];
      const kept = accounts.map((account) => {
        const mail = account.mail.filter((m) => !known.has(m.key));
        const tasks = account.tasks.map((list) => ({
          list: list.list,
          items: list.items.filter((t) => !known.has(t.key)),
        }));
        for (const item of mail) fresh.push(item.key);
        for (const list of tasks) for (const item of list.items) fresh.push(item.key);
        return { ...account, mail, tasks };
      });

      const outages = kept.filter((a) => a.outage !== null).map((a) => a.outage as string);
      const schedule = kept.reduce((n, a) => n + a.schedule.length, 0);
      return {
        accounts: kept,
        outages,
        // A CURSOR, NOT AN ARCHIVE. Oldest keys fall off the end; a mail that
        // aged out of a 400-entry window has long since left the query too.
        nextReported: [...reported, ...fresh].slice(-cap),
        empty: outages.length === 0 && schedule === 0 && fresh.length === 0,
      };
    },

    /**
     * SPEAK OR STAY QUIET, structurally -- the untaken side is `blocked` by the
     * executor rather than by an `if` inside a body. It sits BEFORE `report`
     * because that is what makes a quiet run free: no evidence, no question, no
     * bill.
     */
    'worth-saying': async (ctx: Record<string, unknown>): Promise<number> =>
      (requireInput(ctx, 'select') as Selection).empty ? 1 : 0,

    /** THE ONE MODEL CALL. Unguarded on purpose -- see the header. */
    report: async (ctx: Record<string, unknown>) => {
      const c = ctxOf(ctx);
      // A branch forwards its own INPUT, not its verdict, so this is the
      // selection `select` produced.
      const selection = requireInput(ctx, 'worth-saying') as Selection;
      const text = (await llm.ask(deskPrompt(selection, requireNumber(c.config, 'leadHours', 'report')))).trim();
      if (text.length === 0) {
        throw new Error('the model returned an empty desk check. Refusing to send a blank message.');
      }
      return { text, nextReported: selection.nextReported };
    },

    /**
     * ONE MESSAGE PER OCCURRENCE, and THEN the cursor.
     *
     * Keyed on `Ctx.key`, which carries the trigger's identity, so a crash and
     * resume or a double schedule tick cannot send twice -- three Telegram
     * messages a few seconds apart is what this replaces, so sending two would
     * miss the point.
     *
     * THE ORDER IS THE WHOLE RULE. The cursor is written only after `notify`
     * reports `sent`. Writing it first would mean a run that could not deliver
     * had still marked everything as told, and those items would never be
     * mentioned again -- a silent loss, indistinguishable from a quiet week.
     */
    deliver: async (ctx: Record<string, unknown>) => {
      const c = ctxOf(ctx);
      const { text, nextReported } = requireInput(ctx, 'report') as {
        text: string; nextReported: readonly string[];
      };

      const result = await notify(c.key('desk-check'), text);
      if (result.sent) {
        await state.write({ reported: [...nextReported], lastSentAt: c.event.at });
      }

      // The durable record regardless, so the check survives a data root with no
      // channel configured -- and it records what was SENT, not what was drafted.
      await sink(c.key('desk-check'), text);
      return result.sent ? 'sent' : `not sent: ${result.reason}`;
    },

    /**
     * Nothing new, nothing scheduled, nothing broken. A record is still written:
     * a run that stayed silent must stay distinguishable from a run that never
     * happened.
     */
    quiet: async (ctx: Record<string, unknown>) => {
      const c = ctxOf(ctx);
      const line = 'Nothing new and nothing scheduled -- stayed quiet, and asked no model.';
      await sink(c.key('quiet'), line);
      return line;
    },
  };
};
