/**
 * AWAITED REPLY -- somebody you were waiting on has written back.
 *
 * TEMPLATE. Copy it with
 * `node scripts/new-automation.js awaited-reply <name>`.
 *
 * ---------------------------------------------------------------------------
 * DECOMPOSED FROM `TASKS/Work/watch-awaited-reply.md`
 * ---------------------------------------------------------------------------
 *
 * The only task in the owner's data root that carries a real `Trigger:`, and the
 * one place the whole trigger vocabulary is exercised at once: `Trigger: email` +
 * `Trigger Match` + `Trigger Poll` + `Trigger Timeout` + `On Timeout` +
 * `On Error`. NONE of that moves into this file, and that is the design: the TASK
 * arms the automation. This module is what happens once an event has arrived.
 *
 * The arming half stays exactly as it is today, in the task frontmatter:
 *
 *     Type: automation
 *     Automation: awaited-reply
 *     Trigger: email
 *     Trigger Account: you@example.com
 *     Trigger Match: from:(SENDER@EXAMPLE.COM) is:unread
 *     Trigger Poll: 5m
 *     Trigger Timeout: 2d
 *     On Timeout: Work/chase-up-awaited-reply.md
 *     On Error: SELF/failure-triage.md
 *
 * ---------------------------------------------------------------------------
 * WHAT IT TEACHES: A REAL EVENT IDENTITY
 * ---------------------------------------------------------------------------
 *
 * The other two built examples run on a clock, so their `Ctx.key` carries a
 * scheduled occurrence. This one runs on an EMAIL, so its key carries the message
 * ids -- `automation-event.js#eventId` hashes them, sorted, because the same set
 * of messages is the same event whatever order a poll returned them in.
 *
 * That is what makes "tell me once about this reply" structural. The live task
 * relies on the trigger daemon's `seenIds` never losing its place; this holds
 * even if it does, because the key is derived from the mail itself.
 *
 * NO GOOGLE CALL AT ALL, and that is not an oversight. The daemon has already
 * fetched the matching messages and written them to `_input/event.json`; asking
 * Gmail again would be a second read of something already in hand, and a second
 * chance to fail. It declares only `notify`.
 *
 * IT DOES NOT REPLY. The live task says so in its Notes, and the plan proves it:
 * `gmail-send` is not declared, so the host refuses it at the call site. It now
 * declares `llm:pi`, which is a model turn and not a mailbox -- the two are
 * separate entries on the plan precisely so an approver can grant one and not the
 * other.
 *
 * ---------------------------------------------------------------------------
 * THE ACTION ITEMS COME FROM A MODEL
 * ---------------------------------------------------------------------------
 *
 * The live task asks for "the key asks or action items in the body", which this
 * template reported as its own gap until 2026-09-11. `llm.ask` answers it, ONCE
 * per run for the whole message set rather than once per message -- a reply thread
 * is one conversation and asking about each message separately would both cost
 * more and give the model less to work with.
 *
 * WHAT REACHES THE MODEL: sender, subject and the SNIPPET the trigger daemon
 * already captured, which is the only body this automation has -- it makes no
 * Google call, so there is no full body to send even if it wanted to. Capped at
 * `SNIPPET_CHARS` per message and `NAMED_MESSAGES` messages, so a fifty-message
 * poll cannot turn into a fifty-message prompt.
 *
 * A FAILED CALL FAILS THE RUN. There is no error edge and no fallback to the
 * envelope-only summary: the asks are the half the owner reads this for, and a
 * heads-up that silently lost them tells him nothing is missing.
 */

import { ctxOf, requireInput, step, trigger, workflow } from '../graph/authoring.ts';
import { defineAutomation } from '../graph/define.ts';

/** Rewritten by `scripts/new-automation.js` when you copy this under a new name. */
const ID = 'awaited-reply';

/** How many messages to name individually before summarising the rest. */
const NAMED_MESSAGES = 5;

/** How much of one snippet the model is shown. A snippet is already short. */
const SNIPPET_CHARS = 400;

interface Message {
  readonly id?: string;
  readonly from?: string;
  readonly subject?: string;
  readonly date?: string;
  readonly snippet?: string;
}

const line = (m: Message) =>
  `${m.from ?? '(unknown sender)'} - ${m.subject ?? '(no subject)'}${m.date ? ` (${m.date})` : ''}`;

/** One question about the whole set. See the header for what it is allowed to see. */
function asksPrompt(messages: readonly Message[]): string {
  const shown = messages.slice(0, NAMED_MESSAGES).map((m, i) => [
    `MESSAGE ${i + 1}`,
    `From: ${m.from ?? '(unknown sender)'}`,
    `Subject: ${m.subject ?? '(no subject)'}`,
    `Excerpt: ${(m.snippet ?? '(no excerpt)').slice(0, SNIPPET_CHARS)}`,
  ].join('\n'));
  return [
    'Someone this person was waiting on has written back. Below are the new',
    'messages, each shown as its sender, its subject and the excerpt the mail',
    'server returned.',
    '',
    'List the KEY ASKS OR ACTION ITEMS these messages put on him: what he is being',
    'asked to do, decide, send or answer. One short bullet each, at most five',
    'bullets, each starting with "- " and with a verb.',
    '',
    'Use only what is written below. Do not invent a deadline, a number or a name',
    'that is not there. If the messages ask him for nothing, say exactly:',
    '- No action asked for',
    '',
    ...shown,
  ].join('\n');
}

export default defineAutomation({
  id: ID,
  label: 'Awaited reply',

  uses: ['notify', 'llm:pi'],

  build({ notify, sink, llm }) {
    return workflow(ID, 'Awaited reply', [
      trigger('mail-arrived'),

      // 1. READ THE EVENT, and REFUSE anything that is not one.
      //
      //    A scheduled fire of this task has no `_input/event.json`, so
      //    `buildTriggerEvent` hands it a `schedule:` identity and a null payload.
      //    Carrying on from there would send the owner a heads-up about an email
      //    that does not exist -- so it stops, by name, at the first node.
      step('read', { after: ['mail-arrived'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const payload = c.event.payload as { type?: string; messages?: Message[] } | null;
        if (!payload || payload.type !== 'email') {
          throw new Error(
            `${ID} expects an email trigger event, but this run fired with ` +
            `${payload === null ? 'no payload at all (a schedule or a manual run)' : `type "${payload.type}"`}. ` +
            'Give the task a `Trigger: email` and a `Trigger Match:`.',
          );
        }
        const messages = Array.isArray(payload.messages) ? payload.messages : [];
        if (messages.length === 0) {
          throw new Error(`${ID} fired on an email event carrying no messages.`);
        }
        return messages;
      }),

      // 2. SUMMARISE. The ENVELOPE is deterministic -- who wrote, about what, when
      //    -- and it is assembled from the event, so it cannot be wrong. The ACTION
      //    ITEMS are the model's reading of the excerpts, and they are printed
      //    under their own heading so the two are never confused for each other.
      step('summarise', { after: ['read'] }, async (ctx) => {
        const messages = requireInput(ctx, 'read') as Message[];
        const named = messages.slice(0, NAMED_MESSAGES).map(line);
        const rest = messages.length - named.length;
        // NOT CAUGHT. See the header: a heads-up missing the asks looks complete.
        const asks = await llm.ask(asksPrompt(messages));
        const body = [
          `[exsecai] awaited reply: ${messages.length} new message(s).`,
          ...named.map((l) => `- ${l}`),
          ...(rest > 0 ? [`- and ${rest} more`] : []),
          ...(messages[0]?.snippet ? ['', messages[0].snippet.slice(0, 300)] : []),
          '',
          'ACTION ITEMS',
          asks.trim(),
        ];
        return body.join('\n');
      }),

      // 3. THE DURABLE RECORD, which is what the live task's step 2 writes to
      //    `_output/reply-summary.md`. It lands even when no channel is configured
      //    -- the live task says so too, and here it is a different ledger from
      //    the notify one, so a failed send never costs the record.
      step('record', { after: ['summarise'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const summary = requireInput(ctx, 'summarise') as string;
        await sink(c.key('summary'), summary);
        return summary;
      }),

      // 4. ONE HEADS-UP PER MESSAGE SET. The key is the mail's own identity, so a
      //    re-poll that hands back the same message ids finds it already spent.
      step('tell-me', { after: ['record'] }, async (ctx) => {
        const c = ctxOf(ctx);
        const summary = requireInput(ctx, 'record') as string;
        const result = await notify(c.key('heads-up'), summary);
        return result.sent ? 'sent' : `not sent: ${result.reason}`;
      }),
    ]);
  },
});
