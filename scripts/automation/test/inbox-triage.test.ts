/**
 * `inbox-triage` (typed nodes only, no bodies.ts) against `priority-inbox` (the
 * working code-built twin): the same fake Gmail, Calendar and model, the same
 * events, and equivalent OUTWARD behaviour asserted.
 *
 * This is the Phase 1 acceptance of `docs/plans/2026-09-28-visual-automation-builder.md`.
 * Neither side calls a real model or the real google CLI.
 *
 * ASSEMBLY. This subtree may not import the host loader, so the typed side is
 * assembled the way the loader does it minus the refusals it owns: parse
 * `graph.json`, `graphProblems`, `buildTypedBody` per typed node with a
 * `NodeEnv`, `execute`, then run the collected `onRunSuccess` callbacks (the
 * live task does that only after `execute` returned). `test/automation-inbox-triage.test.js`
 * drives the same template through the REAL loader, the copier and the plan.
 *
 * WHERE THE TWO STILL LEGITIMATELY DIFFER (each asserted as a shape):
 *   - the prompts, the number of model calls and the digest text.
 *   - an unimportant mail is judged by the model here; priority-inbox skips only automated senders.
 *   - every proposed event is one hour long here (a filter argument is a literal, so the
 *     duration cannot come from the model or from a setting); priority-inbox takes the model's
 *     minutes and defaults to the same 60.
 *   - sent-mail samples are read for EVERY sender here; priority-inbox skips an automated sender
 *     (no-reply and the like) before searching. The samples themselves come from the same
 *     library function, so the search, the read and the trimming are identical.
 *   - the thread is the last 8 messages as JSON cut at 16000 characters; priority-inbox cuts
 *     each body at 2000.
 *   - the placeholder calendar is refused at the START of the run (a guard node); priority-inbox
 *     refuses it only when it reaches the event.
 *
 * CLOSED SINCE THE FIRST VERSION OF THIS FILE: sent-mail voice samples (the shared library function
 * `sent-mail-samples`, reached through a `code` node, is the same code priority-inbox calls);
 `to` and the history query use the bare address
 * (`email` filter); the event end is computed (`addMinutes`), not written by the model; an event
 * may be null; the mailbox is named from `account`; the voice is his real profile under the data
 * root, and a missing one fails the run by name.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities, NotifyResult, TriggerEvent } from '../src/graph/define.ts';
import type { Workflow } from '../src/graph/authoring.ts';
import type { Graph } from '../src/graph/schema.ts';
import { parseGraphFile } from '../src/graph/graph-file.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, derivedActions, graphProblems, type NodeEnv } from '../src/nodes/registry.ts';
import makePriorityBodies from '../src/automations/priority-inbox/bodies.ts';

const AUTOMATIONS = path.join(import.meta.dirname, '..', 'src', 'automations');
const readGraph = (name: string) => {
  const file = path.join(AUTOMATIONS, name, 'graph.json');
  return parseGraphFile(JSON.parse(fs.readFileSync(file, 'utf8')), file);
};
const PRIORITY = readGraph('priority-inbox');
const TRIAGE = readGraph('inbox-triage');

const MAILBOX = 'owner@example.com';
const PROPOSED_CAL = 'proposed-cal-id@group.calendar.google.com';
const VOICE = 'He signs off "Owner Example" and never writes "circling back".';
const REPLY = 'Yes and yes. Thank you!';

interface Incoming {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly subject: string;
}

const LINDA: Incoming = { id: 'm1', threadId: 't1', from: 'Linda Jones <lj.jones7@example.net>', subject: 'Need Confirmation of Tomorrow\'s Speaker' };
const PAUL: Incoming = { id: 'm2', threadId: 't2', from: 'Paul Reyes <paul@example.org>', subject: 'Budget numbers' };
const BOT: Incoming = { id: 'm3', threadId: 't3', from: 'Store <no-reply@shop.example.com>', subject: 'Your receipt' };

const bareAddress = (from: string): string => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();

const mailEvent = (messages: readonly Incoming[], id = 'evt-1'): TriggerEvent => ({
  id,
  at: '2026-09-16T12:00:00.000Z',
  payload: {
    type: 'email',
    firedAt: '2026-09-16T12:00:00.000Z',
    count: messages.length,
    messages: messages.map((m) => ({ date: 'Fri, 11 Sep 2026 16:48:57 -0400', snippet: 'snippet', ...m })),
  },
});

const flagValue = (args: readonly string[], flag: string): string => args[args.indexOf(flag) + 1] ?? '';

const envelope = (data: unknown) => ({ status: 'success', data });
const threadEnvelope = (threadId: string, count = 1, bodyChars = 20) => envelope({
  threadId,
  subject: 'Thread subject',
  messageCount: count,
  messages: Array.from({ length: count }, (_, i) => ({
    id: `${threadId}-${i}`,
    from: 'Someone <someone@example.org>',
    date: 'Fri, 11 Sep 2026 16:48:57 -0400',
    subject: 'Thread subject',
    body: `${i === 0 ? 'first' : 'later'} message ${i} `.padEnd(bodyChars, 'x'),
  })),
});
const searchEnvelope = (rows: readonly Record<string, string>[]) => envelope({ messages: rows, nextPageToken: null });
const draftEnvelope = (threadId: string) => envelope({ draftId: `d-${threadId}`, messageId: 'msg-1' });
const eventEnvelope = () => envelope({ id: 'ev-1', summary: 'x', htmlLink: 'https://calendar.example/ev-1', start: '2026-09-18T14:00:00-04:00', end: '2026-09-18T15:00:00-04:00' });

interface Scenario {
  /** An event both models will report, or none. */
  readonly event?: { readonly title: string; readonly start: string; readonly end: string; readonly minutes: number };
  /** Subjects the typed model judges "skip". */
  readonly skip?: readonly string[];
  /** How many messages the fake thread holds, and how long each body is. */
  readonly thread?: { readonly messages: number; readonly bodyChars: number };
  /** Make reading the voice profile fail, as a missing file does. */
  readonly noVoice?: boolean;
  /** Bodies of sent mail to the sender, which the fake Gmail returns for the sent-mail search. */
  readonly sent?: readonly string[];
  /** Text the typed model puts in the event's start, instead of the scenario's. */
  readonly startText?: string;
}

const EVENT = { title: 'Speaker call with Linda', start: '2026-09-18T14:00:00', end: '2026-09-18T15:00:00', minutes: 60 };

/** One fake world: Gmail, Calendar, model, channel, cursor. Records every outward call. */
function harness(scenario: Scenario = {}) {
  const calls: { cmd: string; args: readonly string[] }[] = [];
  const notified: { key: string; text: string }[] = [];
  const asked: string[] = [];
  const reads: string[] = [];
  const spent = new Set<string>();
  let cursor: Record<string, unknown> = {};

  const caps: AutomationCapabilities = {
    account: MAILBOX,
    google: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'gmail-thread') {
        const id = flagValue(args, '--thread-id');
        return scenario.thread === undefined ? threadEnvelope(id) : threadEnvelope(id, scenario.thread.messages, scenario.thread.bodyChars);
      }
      if (cmd === 'gmail-search') {
        return flagValue(args, '--query').startsWith('from:me')
          ? searchEnvelope((scenario.sent ?? []).map((_, i) => ({ id: `s${i}` })))
          : searchEnvelope([{ id: 'h1', threadId: 'th1', subject: 'Earlier', from: 'Linda Jones <lj.jones7@example.net>', date: 'Thu, 10 Sep 2026 09:00:00 -0400', snippet: 'hello' }]);
      }
      if (cmd === 'gmail-read') {
        const id = flagValue(args, '--message-id');
        return envelope({ id, body: (scenario.sent ?? [])[Number(id.slice(1))] ?? '' });
      }
      if (cmd === 'gmail-draft') return draftEnvelope(flagValue(args, '--thread-id'));
      if (cmd === 'calendar-create') return eventEnvelope();
      throw new Error(`unexpected google command "${cmd}"`);
    },
    sink: async () => undefined,
    notify: async (key, text): Promise<NotifyResult> => {
      if (spent.has(key)) return { sent: false, reason: 'already-notified' };
      spent.add(key);
      notified.push({ key, text });
      return { sent: true };
    },
    state: {
      read: async () => structuredClone(cursor),
      write: async (value) => { cursor = structuredClone(value) as Record<string, unknown>; },
    },
    file: {
      read: async (p) => {
        reads.push(p);
        if (scenario.noVoice && p.includes('voice')) throw new Error(`ENOENT: no such file or directory, open '${p}'`);
        return p.includes('voice') ? VOICE : 'RULES TEXT';
      },
      write: async () => { throw new Error('no file writes'); },
      list: async () => { throw new Error('no file listing'); },
    },
    agent: async () => { throw new Error('no agent'); },
    table: {
      read: async () => { throw new Error('table not expected'); },
      lookup: async () => { throw new Error('table not expected'); },
      append: async () => { throw new Error('table not expected'); },
      upsert: async () => { throw new Error('table not expected'); },
    },
    publish: async () => { throw new Error('publish not expected'); },
    http: { request: async () => { throw new Error('http not expected'); } },
    ask: async () => { throw new Error('ask not expected'); },
    llm: {
      ask: async (prompt) => {
        asked.push(prompt);
        if (prompt.startsWith('Below are emails')) {
          return scenario.event === undefined ? 'NONE' : `${scenario.event.start.slice(0, 16)}|${scenario.event.minutes}|${scenario.event.title}`;
        }
        if (prompt.startsWith('Draft a reply')) return REPLY;
        if (prompt.startsWith('Write the triage')) {
          const out: Record<string, unknown> = { summary: 'They ask you to confirm.', reply: REPLY };
          out['event'] = scenario.event === undefined ? null : { title: scenario.event.title, start: scenario.startText ?? scenario.event.start };
          return JSON.stringify(out);
        }
        return 'Linda Jones - Speaker\nASKS\n- Confirm';
      },
      choose: async (prompt, choices) => {
        asked.push(prompt);
        const skip = (scenario.skip ?? []).some((s) => prompt.includes(`SUBJECT: ${s}`));
        return { choice: (skip ? 'skip' : 'important') as (typeof choices)[number], why: skip ? 'automated notice' : 'asks a direct question' };
      },
    },
  };

  const drafts = () => calls.filter((c) => c.cmd === 'gmail-draft').map((c) => ({
    account: flagValue(c.args, '--account'),
    thread: flagValue(c.args, '--thread-id'),
    inReplyTo: flagValue(c.args, '--in-reply-to'),
    to: flagValue(c.args, '--to'),
    subject: flagValue(c.args, '--subject'),
    body: flagValue(c.args, '--body'),
  }));
  const events = () => calls.filter((c) => c.cmd === 'calendar-create').map((c) => ({
    account: flagValue(c.args, '--account'),
    calendar: flagValue(c.args, '--calendar-id'),
    summary: flagValue(c.args, '--summary'),
    start: flagValue(c.args, '--start'),
    end: flagValue(c.args, '--end'),
    timezone: flagValue(c.args, '--timezone'),
    description: flagValue(c.args, '--description'),
  }));
  const historyQueries = () => calls
    .filter((c) => c.cmd === 'gmail-search' && !flagValue(c.args, '--query').startsWith('from:me'))
    .map((c) => ({ query: flagValue(c.args, '--query'), max: flagValue(c.args, '--max-results') }));
  return { caps, calls, notified, asked, reads, drafts, events, historyQueries, cursor: () => cursor };
}

type Harness = ReturnType<typeof harness>;

const asWorkflow = (file: { id: string; label: string; graph: Graph }): Workflow => ({ id: file.id, label: file.label, decls: [], graph: file.graph });

/** priority-inbox, with its placeholder calendar replaced (it refuses the placeholder by name). */
async function runPriority(h: Harness, event: TriggerEvent, runId = 'r1') {
  const nodes = PRIORITY.graph.nodes.map((n) => (n.id === 'make-event' ? { ...n, config: { ...(n.config ?? {}), calendarId: PROPOSED_CAL } } : n));
  return execute(asWorkflow({ ...PRIORITY, graph: { ...PRIORITY.graph, nodes } }), makePriorityBodies(h.caps) as unknown as Bodies, event, runId);
}

interface TypedOptions {
  readonly graph?: Graph;
  /** Run the collected onRunSuccess callbacks (the live task does; a preview does not). */
  readonly commit?: boolean;
}

/** inbox-triage assembled like the loader assembles typed nodes. */
async function runTriage(h: Harness, event: TriggerEvent, runId = 'r1', opts: TypedOptions = {}) {
  const base = opts.graph ?? {
    ...TRIAGE.graph,
    nodes: TRIAGE.graph.nodes.map((n) => (n.id === 'settings'
      ? { ...n, config: { fields: { ...(n.config as { fields: Record<string, unknown> }).fields, calendarId: PROPOSED_CAL } } }
      : n)),
  };
  assert.deepEqual(graphProblems(base.id, base, 'pi'), [], 'the graph must load clean');

  const callbacks: (() => Promise<void>)[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const env: NodeEnv = {
    caps: h.caps,
    automationDir: 'AUTOMATIONS/inbox-triage',
    runDir: `runs/${runId}`,
    timeZone: 'America/New_York',
    now: () => new Date('2026-09-16T16:00:00Z'),
    llmBackend: 'pi',
    onRunSuccess: (fn) => { callbacks.push(fn); },
    updateState: (mutator) => {
      const job = tail.then(async () => {
        const current = await h.caps.state.read();
        const next = await mutator(current as Record<string, unknown>);
        if (next === undefined) return current as Record<string, unknown>;
        await h.caps.state.write(next);
        return next;
      });
      tail = job.catch(() => undefined);
      return job;
    },
    resolveDataPath: (rel) => `/data/${rel}`,
  };
  const bodies: Bodies = {};
  for (const node of base.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, base, env) as Body;
  const result = await execute({ id: base.id, label: base.label, decls: [], graph: base }, bodies, event, runId);
  if (opts.commit !== false) for (const fn of callbacks) await fn();
  return result;
}

/** What the outside world saw, in a shape both templates can be compared on. */
const outward = (h: Harness) => ({
  draftThreads: h.drafts().map((d) => d.thread),
  draftReplyIds: h.drafts().map((d) => d.inReplyTo),
  draftSubjects: h.drafts().map((d) => d.subject),
  draftAccounts: h.drafts().map((d) => d.account),
  draftBodies: h.drafts().map((d) => d.body),
  events: h.events().map(({ description: _description, ...rest }) => rest),
  historyQueries: h.historyQueries(),
  draftTo: h.drafts().map((d) => d.to),
  sent: h.calls.filter((c) => c.cmd === 'gmail-send').length,
  notifies: h.notified.length,
});

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

test('inbox-triage has no code file and is made only of typed nodes plus the trigger', () => {
  assert.equal(fs.existsSync(path.join(AUTOMATIONS, 'inbox-triage', 'bodies.ts')), false);
  const untyped = TRIAGE.graph.nodes.filter((n) => n.type === undefined && n.kind !== 'trigger').map((n) => n.id);
  assert.deepEqual(untyped, []);
});

test('derived uses include draft, calendar-create, llm, notify and state, and never gmail-send', () => {
  const uses = new Set([...TRIAGE.uses, ...derivedActions(TRIAGE.graph, 'pi')]);
  for (const need of ['google:gmail-draft', 'google:calendar-create', 'google:gmail-thread', 'google:gmail-search', 'llm:pi', 'notify', 'state', 'file:read']) {
    assert.ok(uses.has(need), `derived uses must include ${need}; got ${[...uses].join(', ')}`);
  }
  for (const never of ['google:gmail-send', 'google:calendar-delete', 'google:calendar-update', 'google:gmail-delete', 'file:write']) {
    assert.equal(uses.has(never), false, `must not derive ${never}`);
  }
});

test('the shipped graph passes the load-time checks and the shipped placeholder calendar is visibly a placeholder', () => {
  assert.deepEqual(graphProblems(TRIAGE.id, TRIAGE.graph, 'pi'), []);
  const settings = TRIAGE.graph.nodes.find((n) => n.id === 'settings');
  const fields = (settings?.config as { fields: Record<string, unknown> }).fields;
  assert.match(String(fields['calendarId']), /^CHANGE-ME/);
  assert.notEqual(fields['calendarId'], 'primary', 'never defaults to the primary calendar');
});

// ---------------------------------------------------------------------------
// Equivalence against priority-inbox, over varied fixtures
// ---------------------------------------------------------------------------

test('one mail: same draft (thread, in-reply-to, subject, account, body), no event, never send, one notify', async () => {
  const p = harness();
  const t = harness();
  await runPriority(p, mailEvent([LINDA]));
  await runTriage(t, mailEvent([LINDA]));
  const [op, ot] = [outward(p), outward(t)];
  assert.deepEqual(ot, op);
  assert.equal(ot.draftThreads.length, 1);
  assert.deepEqual(ot.draftSubjects, ['Re: Need Confirmation of Tomorrow\'s Speaker']);
  assert.deepEqual(ot.draftAccounts, [MAILBOX]);
  assert.equal(ot.notifies, 1);
  assert.deepEqual(ot.draftTo, [bareAddress(LINDA.from)]);
  assert.deepEqual(ot.historyQueries, [{ query: 'from:lj.jones7@example.net newer_than:30d', max: '15' }]);
});

test('three mails, one an automated notice: two drafts on the right threads, the notice gets none', async () => {
  const p = harness();
  const t = harness({ skip: [BOT.subject] });
  const ev = mailEvent([LINDA, PAUL, BOT]);
  await runPriority(p, ev);
  await runTriage(t, ev);
  const [op, ot] = [outward(p), outward(t)];
  assert.deepEqual([...ot.draftThreads].sort(), ['t1', 't2']);
  assert.deepEqual([...ot.draftThreads].sort(), [...op.draftThreads].sort());
  assert.deepEqual([...ot.draftReplyIds].sort(), [...op.draftReplyIds].sort());
  assert.equal(ot.sent, 0);
  assert.equal(ot.notifies, 1);
  assert.equal(op.notifies, 1);
  const digest = t.notified[0]!.text;
  assert.match(digest, /3 new message\(s\)/);
  assert.match(digest, /Your receipt: skipped \(automated notice\)/);
  assert.match(digest, /Budget numbers: draft d-t2 staged/);
});

test('a mail with a date: same calendar-create (account, calendar, summary, start, end, timezone)', async () => {
  const p = harness({ event: EVENT });
  const t = harness({ event: EVENT });
  await runPriority(p, mailEvent([LINDA]));
  await runTriage(t, mailEvent([LINDA]));
  assert.equal(t.events().length, 1);
  assert.deepEqual(outward(t).events, outward(p).events);
  assert.deepEqual(outward(t).events[0], {
    account: MAILBOX,
    calendar: PROPOSED_CAL,
    summary: EVENT.title,
    start: '2026-09-18T14:00:00',
    end: '2026-09-18T15:00:00',
    timezone: 'America/New_York',
  });
  assert.match(t.events()[0]!.description, /^Proposed by inbox-triage from mail in owner@example\.com: /);
  assert.deepEqual(outward(t).draftThreads, ['t1']);
  assert.match(t.notified[0]!.text, /proposed Speaker call with Linda at 2026-09-18T14:00:00 \(ev-1\)/);
});

test('an event on a mail that is skipped is never proposed (the model that judged it unimportant wrote no event)', async () => {
  const t = harness({ skip: [BOT.subject], event: EVENT });
  await runTriage(t, mailEvent([BOT]));
  assert.deepEqual(t.events(), []);
  assert.deepEqual(t.drafts(), []);
});

test('a second run on the same event: no second draft, no second event, no second message', async () => {
  const p = harness({ event: EVENT });
  const t = harness({ event: EVENT });
  await runPriority(p, mailEvent([LINDA]), 'r1');
  await runPriority(p, mailEvent([LINDA]), 'r2');
  await runTriage(t, mailEvent([LINDA]), 'r1');
  await runTriage(t, mailEvent([LINDA]), 'r2');
  assert.equal(p.drafts().length, 1);
  assert.equal(t.drafts().length, 1);
  assert.equal(t.events().length, 1);
  assert.equal(t.notified.length, 1);
  assert.equal(p.notified.length, 1);
  // The typed one stops at the seen set, so the second run asks the model nothing.
  const askedAfterFirst = t.asked.length;
  await runTriage(t, mailEvent([LINDA]), 'r3');
  assert.equal(t.asked.length, askedAfterFirst);
});

test('a second run when the seen set was NOT recorded (preview, failed run) still cannot draft, propose or message twice', async () => {
  const t = harness({ event: EVENT });
  const ev = mailEvent([LINDA]);
  await runTriage(t, ev, 'r1', { commit: false });
  assert.equal(t.cursor()['newOnly'], undefined, 'nothing was consumed');
  await runTriage(t, ev, 'r2', { commit: false });
  assert.equal(t.drafts().length, 1, 'the once-ledger holds the draft');
  assert.equal(t.events().length, 1, 'and the event');
  assert.equal(t.notified.length, 1, 'and the message key');
});

test('a new mail on an event that also carries an old one handles only the new one', async () => {
  const t = harness();
  await runTriage(t, mailEvent([LINDA], 'evt-1'), 'r1');
  await runTriage(t, mailEvent([LINDA, PAUL], 'evt-2'), 'r2');
  assert.deepEqual(outward(t).draftThreads, ['t1', 't2']);
});

test('an event that carries no mail the automation has not seen does nothing at all, sends nothing, drafts nothing', async () => {
  const t = harness();
  await runTriage(t, mailEvent([LINDA]), 'r1');
  const before = t.calls.length;
  const notifiedBefore = t.notified.length;
  const r = await runTriage(t, mailEvent([LINDA], 'evt-2'), 'r2');
  assert.equal(t.calls.length, before);
  assert.equal(t.notified.length, notifiedBefore);
  assert.equal(r.outcomes['each'], 'blocked');
});

// ---------------------------------------------------------------------------
// The properties the typed graph must hold for itself
// ---------------------------------------------------------------------------

test('the history the model sees excludes the message being triaged', async () => {
  const t = harness();
  const ev = mailEvent([{ ...LINDA, id: 'h1' }]);
  await runTriage(t, ev);
  const verdictPrompt = t.asked.find((a) => a.startsWith('Decide whether'))!;
  assert.match(verdictPrompt, /OTHER MAIL FROM THIS SENDER \(json\):\n\[\]/);
});

test('the decision prompt carries the rules file text and the mail; the writing prompt carries the voice file', async () => {
  const t = harness();
  await runTriage(t, mailEvent([LINDA]));
  const decide = t.asked.find((a) => a.startsWith('Decide whether'))!;
  const write = t.asked.find((a) => a.startsWith('Write the triage'))!;
  assert.match(decide, /RULES TEXT/);
  assert.match(decide, /SUBJECT: Need Confirmation/);
  assert.match(write, /never writes "circling back"/);
  assert.match(write, /Why it was judged important: asks a direct question/);
});

test('the writing prompt carries his real sent mail to the sender, read through the shared library function', async () => {
  const t = harness({ event: EVENT, sent: ['Hi Linda, happy to help. Owner', 'Second note to Linda'] });
  await runTriage(t, mailEvent([LINDA]));
  const write = t.asked.find((a) => a.startsWith('Write the triage'))!;
  assert.match(write, /REAL MESSAGES HE SENT TO THIS ADDRESS/);
  assert.ok(write.includes('Hi Linda, happy to help. Owner'), 'the sent sample did not reach the prompt');
  const search = t.calls.find((c) => c.cmd === 'gmail-search' && flagValue(c.args, '--query').startsWith('from:me'))!;
  assert.equal(flagValue(search.args, '--query'), 'from:me to:lj.jones7@example.net', 'the bare address');
  assert.equal(flagValue(search.args, '--account'), MAILBOX);
  assert.equal(t.calls.filter((c) => c.cmd === 'gmail-read').length, 2);
});

test('with no sent mail to the sender the writing prompt shows an empty list and the run goes on', async () => {
  const t = harness({ event: EVENT });
  await runTriage(t, mailEvent([LINDA]));
  const write = t.asked.find((a) => a.startsWith('Write the triage'))!;
  assert.ok(write.includes('trust them):\n[]\n'), 'the sent list renders as an empty JSON list');
  assert.equal(t.drafts().length, 1);
});

test('the shipped placeholder calendar id stops the run at the guard, before anything is read, drafted or sent', async () => {
  const t = harness({ event: EVENT });
  await assert.rejects(
    runTriage(t, mailEvent([LINDA]), 'r1', { graph: TRIAGE.graph }),
    /guard "calendar-ok" stopped the run: the calendar id in the settings node is still a placeholder \(CHANGE-ME-CALENDAR-ID\)/,
  );
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.notified, []);
  assert.equal(t.asked.length, 0);
});

test('the guard also refuses an empty calendar id, and lets any real id through', async () => {
  const withId = (id: string): Graph => ({
    ...TRIAGE.graph,
    nodes: TRIAGE.graph.nodes.map((n) => (n.id === 'settings'
      ? { ...n, config: { fields: { ...(n.config as { fields: Record<string, unknown> }).fields, calendarId: id } } }
      : n)),
  });
  await assert.rejects(runTriage(harness(), mailEvent([LINDA]), 'r1', { graph: withId('') }), /guard "calendar-ok"/);
  const ok = harness({ event: EVENT });
  await runTriage(ok, mailEvent([LINDA]), 'r2', { graph: withId('abc123@group.calendar.google.com') });
  assert.equal(ok.events()[0]!.calendar, 'abc123@group.calendar.google.com');
});

test('the settings node is where the calendar, zone and history days are edited: changing them changes the calls', async () => {
  const t = harness({ event: EVENT });
  const graph: Graph = {
    ...TRIAGE.graph,
    nodes: TRIAGE.graph.nodes.map((n) => (n.id === 'settings'
      ? { ...n, config: { fields: { calendarAccount: 'other@example.org', calendarId: 'cal-2', timezone: 'America/Chicago', historyDays: 7, historyMax: 3, sentSamples: 2, sentChars: 500 } } }
      : n)),
  };
  await runTriage(t, mailEvent([LINDA]), 'r1', { graph });
  assert.deepEqual(t.events()[0], { ...t.events()[0]!, account: 'other@example.org', calendar: 'cal-2', timezone: 'America/Chicago' });
  const search = t.calls.find((c) => c.cmd === 'gmail-search')!;
  assert.match(flagValue(search.args, '--query'), /newer_than:7d$/);
  assert.equal(flagValue(search.args, '--max-results'), '3');
  const sent = t.calls.find((c) => c.cmd === 'gmail-search' && flagValue(c.args, '--query').startsWith('from:me'))!;
  assert.equal(flagValue(sent.args, '--max-results'), '2', 'the sent-mail sample count is a setting too');
});

test('a malformed model answer for the analysis fails the run rather than drafting garbage', async () => {
  const t = harness();
  const ask = t.caps.llm.ask;
  (t.caps.llm as { ask: typeof ask }).ask = async (p, o) => (p.startsWith('Write the triage') ? '{"summary": 5}' : ask(p, o));
  await assert.rejects(runTriage(t, mailEvent([LINDA])), /write "analysis"/);
  assert.deepEqual(t.drafts(), []);
});

// ---------------------------------------------------------------------------
// The gaps this version closed
// ---------------------------------------------------------------------------

test('the event end is computed from the start (one hour), never taken from the model, and the start is normalised to seconds', async () => {
  const t = harness({ event: EVENT, startText: '2026-09-18T14:30' });
  await runTriage(t, mailEvent([LINDA]));
  assert.equal(t.events()[0]!.start, '2026-09-18T14:30:00');
  assert.equal(t.events()[0]!.end, '2026-09-18T15:30:00');
});

test('an event that crosses midnight or a DST change still ends one hour later on the wall clock', async () => {
  const late = harness({ event: EVENT, startText: '2026-09-18T23:30:00' });
  await runTriage(late, mailEvent([LINDA]));
  assert.equal(late.events()[0]!.end, '2026-09-19T00:30:00');
  const dst = harness({ event: EVENT, startText: '2026-03-08T01:30:00' });
  await runTriage(dst, mailEvent([LINDA]));
  assert.equal(dst.events()[0]!.end, '2026-03-08T03:30:00', 'elapsed hour across spring forward');
});

test('a start the model garbled fails the run rather than proposing a wrong time', async () => {
  const t = harness({ event: EVENT, startText: 'next thursday' });
  await assert.rejects(runTriage(t, mailEvent([LINDA])), /cannot read "next thursday"/);
  assert.deepEqual(t.events(), []);
});

test('an event key of null means no event, and the schema still requires the key and forbids an end', async () => {
  const none = harness();
  await runTriage(none, mailEvent([LINDA]));
  assert.deepEqual(none.events(), []);
  assert.equal(none.drafts().length, 1);

  const withEnd = harness({ event: EVENT });
  const ask = withEnd.caps.llm.ask;
  (withEnd.caps.llm as { ask: typeof ask }).ask = async (p, o) => (p.startsWith('Write the triage')
    ? JSON.stringify({ summary: 's', reply: 'r', event: { title: 't', start: '2026-09-18T14:00:00', end: '2026-09-18T15:00:00' } })
    : ask(p, o));
  await assert.rejects(runTriage(withEnd, mailEvent([LINDA])), /unexpected property "end"/);

  const omitted = harness();
  const ask2 = omitted.caps.llm.ask;
  (omitted.caps.llm as { ask: typeof ask2 }).ask = async (p, o) => (p.startsWith('Write the triage') ? JSON.stringify({ summary: 's', reply: 'r' }) : ask2(p, o));
  await assert.rejects(runTriage(omitted, mailEvent([LINDA])), /missing required property "event"/);
});

test('the voice is his real profile under the data root, read once per writing prompt', async () => {
  const t = harness();
  await runTriage(t, mailEvent([LINDA]));
  assert.ok(t.reads.includes('MEMORY/voice/email-voice.md'), `reads: ${t.reads.join(', ')}`);
  assert.equal(t.reads.some((p) => p.endsWith('rules/voice.md')), false, 'no shipped fallback voice');
});

test('a missing voice profile fails the run BY NAME and nothing is drafted or proposed', async () => {
  const t = harness({ event: EVENT, noVoice: true });
  await assert.rejects(runTriage(t, mailEvent([LINDA])), /file "\/MEMORY\/voice\/email-voice\.md" could not be read/);
  assert.deepEqual(t.drafts(), []);
  assert.deepEqual(t.events(), []);
  assert.deepEqual(t.notified, []);
});

test('a long thread is capped: only the last 8 messages reach the model and the text is cut at 16000 characters with ...', async () => {
  const t = harness({ thread: { messages: 12, bodyChars: 5000 } });
  await runTriage(t, mailEvent([LINDA]));
  const prompt = t.asked.find((a) => a.startsWith('Decide whether'))!;
  const section = prompt.slice(prompt.indexOf('THE THREAD SO FAR (json):\n') + 'THE THREAD SO FAR (json):\n'.length, prompt.indexOf('\n\nOTHER MAIL FROM THIS SENDER'));
  assert.equal(section.length, 16003);
  assert.ok(section.endsWith('...'));
  assert.equal(prompt.includes('t1-0'), false, 'the oldest message is dropped');
  assert.equal(prompt.includes('t1-4'), true, 'the 8 newest start at message 4');
  assert.equal(t.asked.find((a) => a.startsWith('Write the triage'))!.includes('THE THREAD SO FAR (json):\n[\n'), true);
});

test('a short thread is passed whole, with no ...', async () => {
  const t = harness({ thread: { messages: 2, bodyChars: 30 } });
  await runTriage(t, mailEvent([LINDA]));
  const prompt = t.asked.find((a) => a.startsWith('Decide whether'))!;
  assert.match(prompt, /"id": "t1-0"[\s\S]*"id": "t1-1"/);
  assert.equal(/THE THREAD SO FAR \(json\):\n[\s\S]*\.\.\.\n\nOTHER/.test(prompt), false);
});

test('the mailbox is named from the task account in the digest and the event description', async () => {
  const t = harness({ event: EVENT });
  await runTriage(t, mailEvent([LINDA]));
  assert.match(t.notified[0]!.text, /^\[exsecai\] inbox triage \(owner@example\.com\): 1 new message\(s\)\./);
  assert.match(t.events()[0]!.description, /from mail in owner@example\.com: /);
});

test('with no Automation Account the run fails at the first reference to it instead of naming a blank mailbox', async () => {
  const t = harness({ event: EVENT });
  (t.caps as { account: string | null }).account = null;
  await assert.rejects(runTriage(t, mailEvent([LINDA])), /needs the automation's account/);
  assert.deepEqual(t.notified, []);
});

test('the fixtures mirror the real google-all envelope: {status, data} with the field names of tools/gmail.py and tools/calendar.py', () => {
  const thread = threadEnvelope('t9', 2).data as { threadId: string; subject: string; messageCount: number; messages: Record<string, unknown>[] };
  assert.deepEqual(Object.keys(thread).sort(), ['messageCount', 'messages', 'subject', 'threadId']);
  assert.deepEqual(Object.keys(thread.messages[0]!).sort(), ['body', 'date', 'from', 'id', 'subject']);
  const rows = (searchEnvelope([{ id: 'a' }]).data as { messages: unknown[]; nextPageToken: unknown });
  assert.deepEqual(Object.keys(rows).sort(), ['messages', 'nextPageToken']);
  assert.deepEqual(Object.keys(draftEnvelope('t').data as object).sort(), ['draftId', 'messageId']);
  assert.deepEqual(Object.keys(eventEnvelope().data as object).sort(), ['end', 'htmlLink', 'id', 'start', 'summary']);
  assert.equal(threadEnvelope('t').status, 'success');
});
