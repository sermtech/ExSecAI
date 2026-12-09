/**
 * PRIORITY INBOX -- mail from a watched sender arrived, so gather the context,
 * say what it wants, stage a reply in his voice, and propose any date it commits
 * him to.
 *
 * TEMPLATE, SPLIT FORM. Copy it with
 * `node --import tsx/esm scripts/new-automation.js priority-inbox <name>`.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/Personal/priority-inbox-probe.md` (and its Work twin)
 * ---------------------------------------------------------------------------
 *
 * Those two are PROSE tasks whose "never send, never touch the calendar" rule is
 * enforced by nothing at all: `AllowedActions` is parsed at
 * `scripts/core/parse-task.js:69` and read by no other code, `action_tiers` in
 * `CONFIG/advanced-settings.json` is honoured for one of its ten entries
 * (`system_notification`, at `lib/notification-service.js:97`), `MEMORY/SOUL.md`
 * cites a `CONFIG/guardrails.json` that does not exist, and `google-all`'s own
 * policy line lives in its `SKILL.md` where only a model can read it. A prose
 * agent also holds `createCodingTools`, so it has a shell.
 *
 * THIS FILE IS THE SAME FLOW WITH THE RULE MOVED INTO CODE. `gmail-send` is not
 * in `uses`, so the host refuses it at the call site, by name, before it runs --
 * which is the whole reason the graph form is worth the extra work.
 *
 * THE ARMING HALF STAYS IN THE TASK, exactly as `awaited-reply`'s does. One task
 * per inbox, because `Trigger Account:` is single-valued
 * (`parseTaskField` matches non-globally, so a second line is ignored):
 *
 *     Type: automation
 *     Automation: priority-inbox
 *     Automation Account: owner@example.com
 *     Trigger: email
 *     Trigger Account: owner@example.com
 *     Trigger Match: from:(a@x.com OR b@y.com) OR subject:(invoice OR contract)
 *     Trigger Poll: 5m
 *     On Error: SELF/failure-triage.md
 *
 * `Automation Account:` is the MAILBOX half and arrives as `caps.account`, so the
 * thread, the history, the voice samples and the DRAFT all land in the inbox the
 * mail arrived in. The CALENDAR half is different and deliberately does not
 * follow it: `make-event`'s `config.calendarAccount` is his personal calendar
 * whichever inbox fired, because that is where he keeps his life.
 *
 * ---------------------------------------------------------------------------
 * BEFORE THE FIRST RUN: `make-event.config.calendarId`
 * ---------------------------------------------------------------------------
 *
 * It ships as `CHANGE-ME-SEE-HEADER` and the node REFUSES that value by name.
 * Create a secondary calendar (the owner's is called "ExSecAI Proposed") in the
 * Google Calendar UI -- `google-all` has no create-calendar command -- then read
 * its id out of `gw calendar-calendars --account owner@example.com` and put it
 * here.
 *
 * WHY A SECOND CALENDAR RATHER THAN `primary`. His own `action_tiers` says
 * `calendar_create: approval_required`, and this app has no approval channel to
 * ask on: the Telegram adapter is outbound only (`isEnabled`,
 * `getDefaultChatId`, `sendMessage`, `sendDocument` -- there is no inbound path).
 * A separate calendar is the honest middle: the event is created automatically,
 * it is visible beside his real ones in a different colour, and accepting it is a
 * drag. Point `calendarId` at `primary` if he would rather it wrote straight in.
 *
 * ---------------------------------------------------------------------------
 * WHAT FAILS THE RUN, AND WHAT DOES NOT
 * ---------------------------------------------------------------------------
 *
 * `gather` is the ONLY node that may fail softly. Gmail being briefly unreachable
 * should cost the context, not the heads-up -- so it carries `canFail` and an
 * error edge, and `gather-down` reports the outage in the message rather than
 * hiding it. Everything downstream still runs on the envelope alone.
 *
 * EVERY MODEL CALL IS UNGUARDED, per this subtree's standing split: a call that
 * produces CONTENT is unguarded because its absence makes the output look
 * complete when it is not. A summary with no action items, or a heads-up with no
 * draft, reads exactly like a quiet day.
 *
 * THE VOICE FILE IS REQUIRED, not best-effort. If `MEMORY/voice/email-voice.md`
 * is missing, `gather` fails and says so. Drafting in a generic assistant voice
 * and calling it his is worse than not drafting: he would have to read every
 * draft suspiciously instead of trusting the ones that sound right.
 *
 * ---------------------------------------------------------------------------
 * COST: UP TO FIVE MODEL CALLS PER FIRED EVENT
 * ---------------------------------------------------------------------------
 *
 * One `summarise` for the whole batch (it becomes one Telegram message, so one
 * question), one `compose` PER MESSAGE (a draft is per-message and batching it
 * would need answers mapped back by position, which is a malformed-answer bug
 * waiting to happen), and one `find-event` for the batch. With `maxMessages: 3`
 * that is at most five. A fired event is rare by construction -- `Trigger Match`
 * names watched senders, not the inbox -- so the bill is set by who writes to
 * him, not by how much mail he gets.
 *
 * ---------------------------------------------------------------------------
 * THE CURSOR, AND WHY IT IS WRITTEN IN THREE PLACES
 * ---------------------------------------------------------------------------
 *
 * `desk-check` writes its cursor only after `notify` reports `sent`, because
 * there the cursor decides what gets REPORTED and a lost send must not mark
 * things told. Here the cursor decides what gets DRAFTED and CREATED, which must
 * not depend on Telegram at all: a run that staged a draft and then could not
 * reach the channel has still staged the draft, and re-drafting it tomorrow would
 * leave him two.
 *
 * So `draft` records its own ids as soon as they exist, `make-event` records
 * its own, and `deliver` records only `lastSentAt`. All three read-modify-write,
 * so they cannot clobber each other. The window that remains is a crash BETWEEN
 * creating a draft and recording it, which costs a duplicate draft -- chosen
 * deliberately over the opposite order, which would cost a silently missing one.
 */

import { ctxOf, dataOf, requireInput, rowsOf, textOf, truncate } from '../../graph/authoring.ts';
import type { AutomationCapabilities } from '../../graph/define.ts';
import { eventWindow, sentMailSamples } from '../../graph/library.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'priority-inbox';

/** One new message, as the trigger daemon handed it over. */
interface Message {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly subject: string;
  readonly date: string;
  readonly snippet: string;
}

/** Everything gathered about one message. */
interface Dossier {
  readonly message: Message;
  readonly sender: string;
  readonly thread: readonly string[];
  readonly history: readonly string[];
  readonly sentSamples: readonly string[];
}

/** What `gather` contributed, or why it could not. */
interface Context {
  readonly dossiers: readonly Dossier[];
  readonly voice: string;
  readonly outage: string | null;
}

interface Joined {
  readonly messages: readonly Message[];
  readonly context: Context;
}

interface Brief extends Joined {
  readonly brief: string;
}

interface Composed extends Brief {
  readonly replies: ReadonlyMap<string, string>;
}

interface Drafted extends Composed {
  readonly drafts: readonly string[];
}

interface Candidate {
  readonly start: string;
  readonly durationMinutes: number;
  readonly title: string;
}

interface Found extends Drafted {
  readonly candidates: readonly Candidate[];
}

interface Finished extends Found {
  readonly events: readonly string[];
}

interface GatherConfig {
  readonly historyDays: number;
  readonly maxHistory: number;
  readonly maxSentSamples: number;
  readonly maxThreadMessages: number;
  readonly bodyChars: number;
  readonly voiceFile: string;
}

interface EventConfig {
  readonly calendarAccount: string;
  readonly calendarId: string;
  readonly timezone: string;
  readonly cursorCap: number;
}

/* ---------------------------------------------------------------------------
 * Reading the canvas's config. FAIL FAST AND NAME THE NODE, the same rule
 * `desk-check` follows: a half-written `graph.json` must stop the step it
 * belongs to rather than quietly gather zero days of history and report a
 * stranger as someone he has never heard from.
 * ------------------------------------------------------------------------ */

function requireString(config: Readonly<Record<string, unknown>>, field: string, nodeId: string): string {
  const value = config[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${ID} node "${nodeId}" is misconfigured: config.${field} must be a non-empty string`);
  }
  return value;
}

function requireNumber(config: Readonly<Record<string, unknown>>, field: string, nodeId: string): number {
  const value = config[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${ID} node "${nodeId}" is misconfigured: config.${field} must be a positive number`);
  }
  return value;
}

function gatherConfig(config: Readonly<Record<string, unknown>>): GatherConfig {
  return {
    historyDays: requireNumber(config, 'historyDays', 'gather'),
    maxHistory: requireNumber(config, 'maxHistory', 'gather'),
    maxSentSamples: requireNumber(config, 'maxSentSamples', 'gather'),
    maxThreadMessages: requireNumber(config, 'maxThreadMessages', 'gather'),
    bodyChars: requireNumber(config, 'bodyChars', 'gather'),
    voiceFile: requireString(config, 'voiceFile', 'gather'),
  };
}

function eventConfig(config: Readonly<Record<string, unknown>>): EventConfig {
  const calendarId = requireString(config, 'calendarId', 'make-event');
  if (calendarId === 'CHANGE-ME-SEE-HEADER') {
    throw new Error(
      `${ID} node "make-event" still carries the placeholder calendar id. Create the proposed ` +
      'calendar in Google Calendar, read its id from `calendar-calendars`, and put it in ' +
      'graph.json. Refusing to guess, because the only other guess is his primary calendar.',
    );
  }
  return {
    calendarAccount: requireString(config, 'calendarAccount', 'make-event'),
    calendarId,
    timezone: requireString(config, 'timezone', 'make-event'),
    cursorCap: requireNumber(config, 'cursorCap', 'make-event'),
  };
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * The bare address out of a `From:` header.
 *
 * `"Linda Jones" <lj.jones7@example.net>` has to become
 * `lj.jones7@example.net` before it can go into a Gmail `from:` query, and a
 * header with no angle brackets is already bare.
 */
function addressOf(from: string): string {
  const angled = /<([^>]+)>/.exec(from);
  return (angled?.[1] ?? from).trim().toLowerCase();
}

/**
 * An address nobody should be drafting a reply to.
 *
 * The word separator is `[-._]?` EVERYWHERE, not a literal `-`: `do_not_reply@`
 * and `do.not.reply@` are as common in the wild as `do-not-reply@`, and an
 * earlier version matched only the hyphen -- so the underscore spelling read as
 * a human and got a draft addressed to a mailbox that discards it.
 */
function isAutomated(address: string): boolean {
  const sep = '[-._]?';
  const word = `(no${sep}reply|do${sep}not${sep}reply|notifications?|mailer${sep}daemon|postmaster|bounce)`;
  return new RegExp(`(^|[.\\-_])${word}([.\\-_]|@)`).test(address);
}

/** A cursor map, defaulted, and REFUSED rather than reset if it is corrupt. */
function cursorMap(raw: Record<string, unknown>, field: string): Record<string, string> {
  const value = raw[field];
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      `${ID} cursor is corrupt: "${field}" must be an object. Refusing to start over, because an ` +
      'empty cursor re-drafts every reply and re-creates every event this automation has made.',
    );
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== 'string') {
      throw new Error(`${ID} cursor is corrupt: "${field}.${key}" must be a string.`);
    }
    out[key] = entry;
  }
  return out;
}

/** Newest entries win when the map is trimmed; insertion order is arrival order. */
function capped(map: Record<string, string>, cap: number): Record<string, string> {
  const entries = Object.entries(map);
  return entries.length <= cap ? map : Object.fromEntries(entries.slice(-cap));
}

/* ---------------------------------------------------------------------------
 * The prompts. Each one says what it may use and what it must never invent,
 * because every fact in the output that is not in the evidence is a fact he
 * will act on and it will be wrong.
 * ------------------------------------------------------------------------ */

function dossierEvidence(d: Dossier): readonly string[] {
  return [
    `FROM: ${d.message.from}`,
    `SUBJECT: ${d.message.subject}`,
    `DATE: ${d.message.date}`,
    '',
    'THE THREAD SO FAR (oldest first, newest last):',
    ...(d.thread.length > 0 ? d.thread : ['(no earlier messages in this thread)']),
    '',
    'OTHER MAIL FROM THIS SENDER IN THE LAST 30 DAYS:',
    ...(d.history.length > 0 ? d.history.map((h) => `- ${h}`) : ['- (none)']),
  ];
}

/**
 * The whole batch as prompt evidence, under a heading the caller numbers.
 *
 * `summarise` and `find-event` show the model the SAME dossiers and differ only
 * in what they head each block with, so the blocks are built once here -- two
 * copies of "what does the model get to see" is two chances for one of them to
 * quietly stop carrying the thread.
 */
function evidenceBlocks(dossiers: readonly Dossier[], heading: (n: number) => string): string[] {
  return dossiers.flatMap((d, i) => ['', heading(i + 1), ...dossierEvidence(d)]);
}

function briefPrompt(dossiers: readonly Dossier[], outage: string | null): string {
  return [
    'Mail from someone this person watches for has just arrived. Below is each new',
    'message, the thread it belongs to, and what else that sender has written to him',
    'in the last thirty days.',
    '',
    'Write him ONE short message with a block per new message. Angle brackets mark',
    'what YOU write; everything else is literal. Emit exactly these labels:',
    '',
    '  <sender name> - <subject>',
    '  WHAT IT IS: <one sentence>',
    '  WHAT CHANGED: <what the thread or the last thirty days add that this message',
    '  alone does not say. Omit this whole line if they add nothing.>',
    '  ASKS:',
    '  - <what he is being asked to do, decide, send or answer. At most three',
    '  bullets, each starting with a verb.>',
    '  SUGGEST: <one sentence -- what you think he should actually do>',
    '',
    'Never write the words "one sentence", "at most three" or any other part of',
    'these instructions into the message itself.',
    '',
    'RULES',
    '- Use ONLY the evidence below. Never invent a date, an amount, a name or a',
    '  deadline that is not written there, and say plainly when something is unknown.',
    '- SUGGEST ONLY. You are not acting on any of this and must not write as though',
    '  you had. A reply is being STAGED as a draft for him to read; nothing is sent.',
    '- If a message asks him for nothing, write "ASKS - nothing asked".',
    ...(outage === null ? [] : [
      '',
      `NOTE: some context could not be read this run (${outage}). Say so in one line`,
      'at the end, and do not treat missing history as an absence of history.',
    ]),
    ...evidenceBlocks(dossiers, (n) => `=== MESSAGE ${n} OF ${dossiers.length} ===`),
  ].join('\n');
}

function replyPrompt(d: Dossier, voice: string): string {
  return [
    'Draft a reply this person would actually send. It will be STAGED AS A GMAIL',
    'DRAFT for him to read and send himself. It is never sent automatically.',
    '',
    'Return ONLY the body of the reply. No subject line, no preamble, no commentary,',
    'no "Here is a draft". The first character you write is the first character of',
    'the email.',
    '',
    'RULES',
    '- Match the length to the kind of message. A yes/no question gets two lines.',
    '- Use ONLY what is in the thread and the history below. If the reply needs a',
    '  fact he has not stated anywhere, write the placeholder [NEEDS: <what>] in',
    '  place of it rather than inventing it. A placeholder he fills in is useful;',
    '  a confident wrong date is not.',
    '- Do not commit him to anything the thread does not already show him agreeing',
    '  to. Proposing that he confirm something is fine; confirming it is not.',
    '- End with the signature the voice profile specifies for this account.',
    '',
    '=== HOW HE WRITES, IN GENERAL ===',
    voice,
    '',
    '=== HOW HE WRITES TO THIS PERSON SPECIFICALLY ===',
    'These are real messages he sent to this address. Where they disagree with the',
    'general profile, THESE WIN: they show the register he actually uses with them.',
    ...(d.sentSamples.length > 0
      ? d.sentSamples.map((s, i) => `\n--- sent sample ${i + 1} ---\n${s}`)
      : ['(he has not written to this address before -- follow the general profile', 'and lean slightly formal)']),
    '',
    '=== THE MESSAGE TO REPLY TO, AND ITS CONTEXT ===',
    ...dossierEvidence(d),
  ].join('\n');
}

/**
 * How long an event runs when the mail names a time and no length.
 *
 * ONE VALUE, TWO READERS, AND IT LIVES ON THE NODE THAT DECIDES IT. The prompt
 * tells the model to use it and the parser falls back to it when the model
 * answers with a length it cannot read; two literal 60s is how a prompt and a
 * parser start disagreeing about one rule.
 *
 * It sits on `find-event.config`, NOT on `make-event.config`, because duration is
 * settled the moment the model answers -- by the time `make-event` runs, every
 * candidate already carries one. It was on `make-event` until 2026-09-16, where
 * it was validated by `eventConfig` and read by nothing: a config field an
 * operator can set, that a canvas will show, and that changes no behaviour, is
 * this repo's "control that exists and is wrong" in miniature.
 */
function eventPrompt(dossiers: readonly Dossier[], defaultMinutes: number): string {
  return [
    'Below are emails this person has just received. Find every appointment,',
    'meeting, service, deadline or event that the SENDER is committing him to or',
    'inviting him to, and that has a specific date.',
    '',
    'Answer in ONE of exactly two forms and nothing else.',
    '',
    'If there are none, answer with the single word:',
    'NONE',
    '',
    'Otherwise answer with one line per event, in exactly this format, and nothing',
    'else at all -- no heading, no numbering, no explanation:',
    'YYYY-MM-DDTHH:MM|DURATION_IN_MINUTES|TITLE',
    '',
    'RULES',
    '- Only a date written in the evidence. Never infer one, never use today, never',
    '  guess a year. If the year is not stated anywhere, the event does not count.',
    `- If a time is not stated, use 09:00 and a duration of ${defaultMinutes}.`,
    '- TITLE is short and names the event and who it is with.',
    '- A deadline counts. A vague "sometime next month" does not.',
    ...evidenceBlocks(dossiers, (n) => `=== MESSAGE ${n} ===`),
  ].join('\n');
}

/**
 * Parse `find-event`'s answer, strictly.
 *
 * REFUSES a malformed line rather than skipping it. A line the model meant as an
 * event and this could not read is a meeting he will not be told about, and
 * silently dropping it is indistinguishable from there being no meeting -- which
 * is the exact failure this automation exists to prevent.
 */
function parseCandidates(answer: string, defaultMinutes: number): readonly Candidate[] {
  const text = answer.trim();
  if (text === 'NONE') return [];
  const candidates: Candidate[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const parts = line.split('|');
    if (parts.length !== 3) {
      throw new Error(
        `${ID} could not read the model's event line "${line}". Expected ` +
        '"YYYY-MM-DDTHH:MM|DURATION_IN_MINUTES|TITLE".',
      );
    }
    const start = (parts[0] ?? '').trim();
    const minutes = Number((parts[1] ?? '').trim());
    const title = (parts[2] ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start)) {
      throw new Error(`${ID} read an unusable event start "${start}" from the model.`);
    }
    if (title.length === 0) {
      throw new Error(`${ID} read an event with no title from the model: "${line}".`);
    }
    candidates.push({
      start,
      durationMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : defaultMinutes,
      title,
    });
  }
  return candidates;
}

/**
 * The bodies, by node id. CALLED ONCE PER RUN with this run's capabilities --
 * node caches a module per URL, so a capability held in module state would be
 * shared by two concurrent runs.
 */
export default ({ google, notify, sink, state, llm, file, account }: AutomationCapabilities) => {
  // REFUSED HERE, BEFORE ANY NODE RUNS. An automation that needs configuration
  // must fail from the factory: an unconfigured capability that throws inside a
  // step body gets routed down that step's error edge and reports a degraded but
  // SUCCESSFUL run, which is a wiring bug wearing an outage's clothes.
  if (!account) {
    throw new Error(
      `${ID} needs an "Automation Account:" in the task frontmatter -- it names the mailbox whose ` +
      'thread is read and whose draft is staged. One task per inbox; `Trigger Account:` is ' +
      'single-valued, so two inboxes are two tasks pointing at this same automation.',
    );
  }

  return {
    /**
     * READ THE EVENT, and REFUSE anything that is not one.
     *
     * A scheduled or manual fire has no `_input/event.json`, so `buildTriggerEvent`
     * hands over a `schedule:` identity and a null payload. Carrying on from there
     * would draft a reply to an email that does not exist.
     */
    read: async (ctx: Record<string, unknown>): Promise<readonly Message[]> => {
      const c = ctxOf(ctx);
      const payload = c.event.payload as { type?: string; messages?: unknown } | null;
      if (!payload || payload.type !== 'email') {
        throw new Error(
          `${ID} expects an email trigger event, but this run fired with ` +
          `${payload === null ? 'no payload at all (a schedule or a manual run)' : `type "${payload.type}"`}. ` +
          'Give the task a `Trigger: email` and a `Trigger Match:`.',
        );
      }
      const raw = Array.isArray(payload.messages) ? payload.messages as Record<string, unknown>[] : [];
      if (raw.length === 0) {
        throw new Error(`${ID} fired on an email event carrying no messages.`);
      }

      const cap = requireNumber(c.config, 'maxMessages', 'read');
      const messages: Message[] = raw.slice(0, cap).map((m) => ({
        id: textOf(m, 'id'),
        // THE DAEMON DOES PASS `threadId` THROUGH, whatever the comments in
        // `core/trigger-sources/email.js` say: `tools/gmail.py#search_messages`
        // puts it on every row and `buildEventPayload` copies the rows verbatim.
        // It is what lets the draft thread without a second Gmail call.
        threadId: textOf(m, 'threadId'),
        from: textOf(m, 'from'),
        subject: textOf(m, 'subject'),
        date: textOf(m, 'date'),
        snippet: textOf(m, 'snippet'),
      }));
      for (const m of messages) {
        if (m.id.length === 0 || m.threadId.length === 0) {
          throw new Error(
            `${ID} got a message with no id or no threadId from the trigger daemon, so it cannot ` +
            'thread a reply to it. Refusing rather than starting a new conversation with him ' +
            'as the sender.',
          );
        }
      }
      return messages;
    },

    /**
     * THE CONTEXT: the live thread, thirty days of this sender, and how he has
     * written to them before.
     *
     * The ONLY node allowed to fail softly. Gmail being briefly unreachable should
     * cost the dossier, not the heads-up.
     */
    gather: async (ctx: Record<string, unknown>): Promise<Context> => {
      const c = ctxOf(ctx);
      const config = gatherConfig(c.config);
      const messages = requireInput(ctx, 'read') as readonly Message[];

      // NOT IN THE TRY. A missing voice profile is a configuration fault, not an
      // outage, and drafting in a generic voice is worse than not drafting.
      const voice = await file.read(config.voiceFile);

      try {
        const dossiers: Dossier[] = [];
        for (const message of messages) {
          const sender = addressOf(message.from);

          const threadOut = await google('gmail-thread', [
            '--account', account, '--thread-id', message.threadId,
          ]);
          const thread = rowsOf(threadOut, 'messages')
            .slice(-config.maxThreadMessages)
            .map((m) => [
              `--- ${textOf(m, 'from')} on ${textOf(m, 'date')} ---`,
              truncate(textOf(m, 'body'), config.bodyChars),
            ].join('\n'));

          const historyOut = await google('gmail-search', [
            '--account', account,
            '--query', `from:${sender} newer_than:${config.historyDays}d`,
            '--max-results', String(config.maxHistory),
          ]);
          const history = rowsOf(historyOut, 'messages')
            .filter((m) => textOf(m, 'id') !== message.id)
            .map((m) => `${textOf(m, 'date')} - ${textOf(m, 'subject') || '(no subject)'} - ${textOf(m, 'snippet')}`);

          // HOW HE WRITES TO THIS PERSON. Snippets are too thin to carry a voice,
          // so these are read in full -- which is what `google:gmail-read` is
          // declared for, and the only reason it is.
          // The read itself is the shared library function (`graph/library.ts`); only
          // the decision to skip an automated sender stays here.
          const sentSamples = isAutomated(sender)
            ? []
            : await sentMailSamples(google, {
              account, to: sender, max: config.maxSentSamples, chars: config.bodyChars,
            });

          dossiers.push({ message, sender, thread, history, sentSamples });
        }
        return { dossiers, voice, outage: null };
      } catch (err) {
        // The voice travels with the failure: the handler on the other end of the
        // error edge sees an Error and nothing else, and a draft still has to be
        // composable from the envelope alone.
        throw Object.assign(new Error(messageOf(err)), { voice });
      }
    },

    /**
     * Gmail could not be read. Say so in the message rather than reporting a
     * watched sender as someone with no history.
     */
    'gather-down': async (ctx: Record<string, unknown>): Promise<Context> => {
      const cause = ctxOf(ctx).inputs['gather'];
      const voice = (cause as { voice?: unknown })?.voice;
      if (typeof voice !== 'string' || voice.length === 0) {
        // The voice read happens BEFORE the try, so a failure carrying no voice is
        // a failure of the voice read itself. There is nothing to draft with.
        throw new Error(
          `${ID} could not read the voice profile, so no reply can be drafted in his voice: ` +
          `${messageOf(cause)}`,
        );
      }
      return { dossiers: [], voice, outage: messageOf(cause).slice(0, 200) };
    },

    /** The messages and whatever context survived, in one value. */
    join: async (ctx: Record<string, unknown>): Promise<Joined> => {
      const c = ctxOf(ctx);
      const messages = requireInput(ctx, 'read') as readonly Message[];
      const context = (c.inputs['gather'] ?? c.inputs['gather-down']) as Context | undefined;
      if (context === undefined) {
        throw new Error(`${ID} reached "join" with neither "gather" nor "gather-down" having run.`);
      }
      return { messages, context };
    },

    /** ONE MODEL CALL for the whole batch. Unguarded on purpose -- see the header. */
    summarise: async (ctx: Record<string, unknown>): Promise<Brief> => {
      const joined = requireInput(ctx, 'join') as Joined;
      const { dossiers, outage } = joined.context;
      const evidence = dossiers.length > 0
        ? dossiers
        : joined.messages.map((message) => ({
            message, sender: addressOf(message.from),
            thread: [message.snippet], history: [], sentSamples: [],
          }));
      const brief = (await llm.ask(briefPrompt(evidence, outage))).trim();
      if (brief.length === 0) {
        throw new Error(`${ID} got an empty summary from the model. Refusing to send a blank message.`);
      }
      return { ...joined, brief };
    },

    /**
     * ONE MODEL CALL PER MESSAGE. Not batched: a draft is per-message, and asking
     * for three at once would need the answers mapped back by position, which
     * turns one malformed answer into three wrong drafts.
     *
     * Automated senders get no draft at all, and neither does a message whose
     * context could not be gathered -- a reply composed from a snippet is a guess
     * wearing his signature.
     */
    compose: async (ctx: Record<string, unknown>): Promise<Composed> => {
      const brief = requireInput(ctx, 'summarise') as Brief;
      const replies = new Map<string, string>();
      for (const d of brief.context.dossiers) {
        if (isAutomated(d.sender)) continue;
        const text = (await llm.ask(replyPrompt(d, brief.context.voice))).trim();
        if (text.length === 0) {
          throw new Error(`${ID} got an empty reply draft for "${d.message.subject}".`);
        }
        replies.set(d.message.id, text);
      }
      return { ...brief, replies };
    },

    /**
     * STAGE THE DRAFTS. `gmail-send` is NOT in `uses`, so a call to it is refused
     * by the host at the call site -- this node cannot send even if its prompt,
     * its model or its author wanted it to.
     *
     * The cursor is written HERE and not in `deliver`, because whether a draft
     * already exists must not depend on whether Telegram was reachable.
     */
    draft: async (ctx: Record<string, unknown>): Promise<Drafted> => {
      const c = ctxOf(ctx);
      const composed = requireInput(ctx, 'compose') as Composed;
      const cap = requireNumber(c.config, 'cursorCap', 'draft');

      const cursor = await state.read();
      const drafted = cursorMap(cursor, 'drafted');
      const lines: string[] = [];

      for (const d of composed.context.dossiers) {
        const body = composed.replies.get(d.message.id);
        if (body === undefined) {
          lines.push(`${d.message.subject}: no draft (automated sender)`);
          continue;
        }
        const already = drafted[d.message.id];
        if (already !== undefined) {
          lines.push(`${d.message.subject}: draft ${already} already staged`);
          continue;
        }
        const subject = d.message.subject.toLowerCase().startsWith('re:')
          ? d.message.subject
          : `Re: ${d.message.subject}`;
        const out = await google('gmail-draft', [
          '--account', account,
          '--thread-id', d.message.threadId,
          '--in-reply-to', d.message.id,
          '--to', d.sender,
          '--subject', subject,
          '--body', body,
        ]);
        const draftId = textOf(dataOf(out), 'draftId');
        drafted[d.message.id] = draftId;
        lines.push(`${d.message.subject}: draft ${draftId} staged`);
        await state.write({ ...cursor, drafted: capped(drafted, cap) });
      }

      return { ...composed, drafts: lines };
    },

    /** ONE MODEL CALL. Strictly parsed, and a malformed line fails the run. */
    'find-event': async (ctx: Record<string, unknown>): Promise<Found> => {
      const drafted = requireInput(ctx, 'draft') as Drafted;
      if (drafted.context.dossiers.length === 0) {
        return { ...drafted, candidates: [] };
      }
      const defaultMinutes = requireNumber(ctxOf(ctx).config, 'defaultDurationMinutes', 'find-event');
      const answer = await llm.ask(eventPrompt(drafted.context.dossiers, defaultMinutes));
      return { ...drafted, candidates: parseCandidates(answer, defaultMinutes) };
    },

    /** Deterministic on purpose: a bad parse must not be able to choose a branch. */
    'event-check': async (ctx: Record<string, unknown>): Promise<number> =>
      (requireInput(ctx, 'find-event') as Found).candidates.length > 0 ? 0 : 1,

    /**
     * PROPOSE, on a calendar that is not his primary one. See the header for why
     * that is the shape rather than a straight write or an approval round trip.
     */
    'make-event': async (ctx: Record<string, unknown>): Promise<Finished> => {
      const c = ctxOf(ctx);
      const config = eventConfig(c.config);
      // A branch forwards its own INPUT, not its verdict.
      const found = requireInput(ctx, 'event-check') as Found;

      const cursor = await state.read();
      const proposed = cursorMap(cursor, 'proposed');
      const events: string[] = [];

      for (const candidate of found.candidates) {
        const key = `${candidate.start}|${candidate.title}`;
        const already = proposed[key];
        if (already !== undefined) {
          events.push(`${candidate.title} at ${candidate.start}: already proposed (${already})`);
          continue;
        }
        // The window arithmetic is the shared library function (`graph/library.ts`).
        const window = eventWindow({
          start: candidate.start, minutes: candidate.durationMinutes, timezone: config.timezone,
        });
        const out = await google('calendar-create', [
          '--account', config.calendarAccount,
          '--calendar-id', config.calendarId,
          '--summary', candidate.title,
          '--start', window.start,
          '--end', window.end,
          '--timezone', window.timezone,
          '--description', `Proposed by ${ID} from mail in ${account}. Not confirmed by him.`,
        ]);
        const created = dataOf(out);
        const eventId = textOf(created, 'id') || textOf(created, 'eventId');
        proposed[key] = eventId;
        events.push(`${candidate.title} at ${candidate.start}: proposed (${eventId})`);
        await state.write({ ...cursor, proposed: capped(proposed, config.cursorCap) });
      }

      return { ...found, events };
    },

    /** Nothing committed him to a time. */
    'no-event': async (ctx: Record<string, unknown>): Promise<Finished> => ({
      ...(requireInput(ctx, 'event-check') as Found),
      events: [],
    }),

    /**
     * Exactly one of `make-event` and `no-event` ran; the other branch is dead.
     * Unwrapped here rather than in `deliver` so the merge is what a reader of the
     * canvas sees it to be.
     */
    out: async (ctx: Record<string, unknown>): Promise<Finished> => {
      const live = Object.values(ctxOf(ctx).inputs).filter((v) => v !== undefined);
      if (live.length !== 1) {
        throw new Error(`${ID} expected exactly one live branch into "out", got ${live.length}.`);
      }
      return live[0] as Finished;
    },

    /**
     * ONE MESSAGE PER EVENT, keyed on `Ctx.key`, which carries the mail's own
     * identity -- a re-poll handing back the same message ids finds the key spent.
     *
     * The cursor written here is ONLY `lastSentAt`. What was drafted and what was
     * proposed were recorded by the nodes that did them, so a channel outage never
     * costs the record of an action that actually happened.
     */
    deliver: async (ctx: Record<string, unknown>): Promise<string> => {
      const c = ctxOf(ctx);
      const finished = requireInput(ctx, 'out') as Finished;

      const text = [
        `[exsecai] priority inbox (${account}): ${finished.messages.length} new message(s).`,
        '',
        finished.brief,
        '',
        'DRAFTS STAGED (nothing sent)',
        ...(finished.drafts.length > 0 ? finished.drafts.map((l) => `- ${l}`) : ['- none']),
        ...(finished.events.length > 0
          ? ['', 'PROPOSED ON YOUR CALENDAR (not confirmed)', ...finished.events.map((l) => `- ${l}`)]
          : []),
        ...(finished.context.outage === null
          ? []
          : ['', `CONTEXT INCOMPLETE: ${finished.context.outage}`]),
      ].join('\n');

      const result = await notify(c.key('priority-inbox'), text);
      if (result.sent) {
        const cursor = await state.read();
        await state.write({ ...cursor, lastSentAt: c.event.at });
      }

      // The durable record regardless, so this survives a data root with no
      // channel configured.
      await sink(c.key('priority-inbox'), text);
      return result.sent ? 'sent' : `not sent: ${result.reason}`;
    },
  };
};
