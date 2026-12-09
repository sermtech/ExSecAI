/**
 * `priority-inbox` -- mail from a watched sender, gathered, summarised, drafted
 * and proposed.
 *
 * Capabilities are injected, so every assertion here is about WIRING and about
 * the properties this automation exists to guarantee: that it NEVER sends, that
 * it never writes to the primary calendar by accident, that a Gmail outage costs
 * the context and not the heads-up, and that a second run does not re-draft a
 * reply it already staged. No network, no channel, no filesystem, no model.
 *
 * IT ASSEMBLES THE SPLIT FORM ITSELF rather than calling the host loader, which
 * this subtree may not import (`scripts/automation/AGENTS.md`). The assembly is
 * the loader's, minus the refusals it owns: parse `graph.json`, call the
 * `bodies.ts` factory once with this run's capabilities, hand both to `execute`.
 * `test/automation-templates.test.js` is what proves the REAL loader accepts it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { execute, type Bodies } from '../src/run/execute.ts';
import { parseGraphFile } from '../src/graph/graph-file.ts';
import type { AutomationCapabilities, NotifyResult, TriggerEvent } from '../src/graph/define.ts';
import type { Workflow } from '../src/graph/authoring.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import makeBodies from '../src/automations/priority-inbox/bodies.ts';

/** `import.meta.dirname`, never `process.cwd()` -- a test must not care where it was launched. */
const GRAPH_FILE = path.join(
  import.meta.dirname, '..', 'src', 'automations', 'priority-inbox', 'graph.json',
);
const FILE = parseGraphFile(JSON.parse(fs.readFileSync(GRAPH_FILE, 'utf8')), GRAPH_FILE);

const MAILBOX = 'owner@example.com';
const CALENDAR = 'owner@example.com';
const PROPOSED_CAL = 'proposed-cal-id@group.calendar.google.com';
const VOICE = 'He signs off "Owner Example" and never writes "circling back".';

interface Incoming {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly subject: string;
  readonly date?: string;
  readonly snippet?: string;
}

const LINDA: Incoming = {
  id: 'm1',
  threadId: 't1',
  from: 'Linda Jones <lj.jones7@example.net>',
  subject: 'Need Confirmation of Tomorrow\'s Speaker',
  date: 'Fri, 11 Sep 2026 16:48:57 -0400',
  snippet: 'just want to confirm that Moses Okafor is speaking',
};

const mailEvent = (messages: readonly Incoming[], id = 'evt-1'): TriggerEvent => ({
  id,
  at: '2026-09-16T12:00:00.000Z',
  payload: {
    type: 'email',
    firedAt: '2026-09-16T12:00:00.000Z',
    count: messages.length,
    messages: messages.map((m) => ({ date: '', snippet: '', ...m })),
  },
});

/** The value after a CLI flag, the way every `google-all` call spells its arguments. */
const flagValue = (args: readonly string[], flag: string): string => args[args.indexOf(flag) + 1] ?? '';

/** The template exactly as it ships, placeholder calendar id and all. */
const SHIPPED: Workflow = { id: FILE.id, label: FILE.label, decls: [], graph: FILE.graph };

/**
 * The graph, with node config patched.
 *
 * Every test needs a real `calendarId`, because the shipped one is a placeholder
 * the node refuses by name -- which is itself asserted below.
 */
function workflowWith(patch: Readonly<Record<string, Record<string, unknown>>> = {}): Workflow {
  const merged: Record<string, Record<string, unknown>> = {
    'make-event': { calendarId: PROPOSED_CAL },
    ...patch,
  };
  const nodes: GraphNode[] = FILE.graph.nodes.map((n) => {
    const extra = merged[n.id];
    return extra === undefined ? n : { ...n, config: { ...(n.config ?? {}), ...extra } };
  });
  const graph: Graph = { ...FILE.graph, nodes };
  return { ...SHIPPED, graph };
}

// ---------------------------------------------------------------------------
// The world the automation is run against.
// ---------------------------------------------------------------------------

interface World {
  /** Full thread messages by thread id, as `gmail-thread` returns them. */
  readonly threads?: Record<string, { id: string; from: string; date: string; body: string }[]>;
  /** `gmail-search` answers, by the query's leading token. */
  readonly history?: { id: string; subject: string; date: string; snippet: string }[];
  readonly sent?: { id: string }[];
  readonly bodies?: Record<string, string>;
  /** Every Google call throws. */
  readonly dead?: boolean;
}

const DEFAULT_WORLD: World = {
  threads: {
    t1: [
      { id: 'm0', from: 'Linda Jones <lj.jones7@example.net>', date: 'Fri, 11 Sep', body: 'Is Moses speaking?' },
      { id: 'm1', from: 'Linda Jones <lj.jones7@example.net>', date: 'Fri, 11 Sep', body: 'And the $25 fee?' },
    ],
  },
  history: [{ id: 'h1', subject: 'New Computer Install', date: 'Sep 10', snippet: 'the new laptop' }],
  sent: [{ id: 's1' }],
  bodies: { s1: 'Yes and yes. Thank you!\n\nOwner Example' },
};

function googleOf(world: World) {
  return (cmd: string, args: readonly string[]): unknown => {
    if (world.dead === true) throw new Error('Gmail API is down');
    const arg = (flag: string) => flagValue(args, flag);
    if (cmd === 'gmail-thread') {
      return { data: { messages: world.threads?.[arg('--thread-id')] ?? [] } };
    }
    if (cmd === 'gmail-search') {
      return arg('--query').startsWith('from:me')
        ? { data: { messages: world.sent ?? [] } }
        : { data: { messages: world.history ?? [] } };
    }
    if (cmd === 'gmail-read') {
      return { data: { body: world.bodies?.[arg('--message-id')] ?? '' } };
    }
    if (cmd === 'gmail-draft') return { data: { draftId: `d-${arg('--thread-id')}`, messageId: 'x' } };
    if (cmd === 'calendar-create') return { data: { id: 'ev-1' } };
    throw new Error(`unexpected google command "${cmd}"`);
  };
}

/**
 * A model that answers the EVENT SCAN with `line` and every other question with
 * prose. Six tests drive the calendar half and none of them cares what the brief
 * or the draft says, so only the scan's answer is worth spelling out.
 */
const answeringEventScan = (line: string) => (prompt: string) =>
  prompt.startsWith('Below are emails') ? line : 'text';

/** A capability set that RECORDS, plus one cursor that can be carried across runs. */
function harness(options: {
  world?: World;
  account?: string | null;
  sent?: boolean;
  cursor?: Record<string, unknown>;
  voice?: string | null;
  ask?: (prompt: string) => string;
} = {}) {
  const google = googleOf(options.world ?? DEFAULT_WORLD);
  const calls: { cmd: string; args: readonly string[] }[] = [];
  const notified: { key: string; text: string }[] = [];
  const written: { key: string; summary: string }[] = [];
  const asked: string[] = [];
  const spent = new Set<string>();
  let cursor: Record<string, unknown> = options.cursor ?? {};

  const caps: AutomationCapabilities = {
    account: options.account === undefined ? MAILBOX : options.account,
    google: async (cmd, args) => {
      calls.push({ cmd, args });
      return google(cmd, args);
    },
    sink: async (key, summary) => {
      if (spent.has(`sink:${key}`)) return;
      spent.add(`sink:${key}`);
      written.push({ key, summary });
    },
    notify: async (key, text): Promise<NotifyResult> => {
      if (spent.has(`notify:${key}`)) return { sent: false, reason: 'already-notified' };
      if (options.sent === false) return { sent: false, reason: 'telegram-disabled' };
      spent.add(`notify:${key}`);
      notified.push({ key, text });
      return { sent: true };
    },
    state: {
      read: async () => cursor,
      write: async (value) => { cursor = value as Record<string, unknown>; },
    },
    file: {
      read: async () => {
        if (options.voice === null) throw new Error('ENOENT: MEMORY/voice/email-voice.md');
        return options.voice ?? VOICE;
      },
      write: async () => { throw new Error('priority-inbox writes no files'); },
      list: async () => { throw new Error('priority-inbox lists no files'); },
    },
    agent: async () => { throw new Error('priority-inbox runs no agent'); },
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
        if (options.ask !== undefined) return options.ask(prompt);
        if (prompt.startsWith('Below are emails')) return 'NONE';
        if (prompt.startsWith('Draft a reply')) return 'Yes and yes. Thank you!';
        return 'Linda Jones - Speaker\nASKS\n- Confirm Moses Okafor';
      },
      choose: async () => { throw new Error('priority-inbox asks no closed question'); },
    },
  };

  const cmds = () => calls.map((c) => c.cmd);
  const argsFor = (cmd: string) => calls.filter((c) => c.cmd === cmd).map((c) => c.args);
  return {
    caps,
    calls,
    cmds,
    argsFor,
    notified,
    written,
    asked,
    cursor: () => cursor,
    /** The value a flag carried on the FIRST call to `cmd`, or `''` if it never ran. */
    flag: (cmd: string, name: string) => flagValue(argsFor(cmd)[0] ?? [], name),
    /** The one Telegram message, or `''` -- a dead channel sends nothing. */
    message: () => notified[0]?.text ?? '',
  };
}

/** The factory takes `AutomationCapabilities` and the executor takes `Bodies`. */
const bodiesOf = (caps: AutomationCapabilities): Bodies => makeBodies(caps) as unknown as Bodies;

const run = (
  caps: AutomationCapabilities,
  event: TriggerEvent,
  runId: string,
  patch?: Readonly<Record<string, Record<string, unknown>>>,
) => execute(workflowWith(patch), bodiesOf(caps), event, runId);

// ---------------------------------------------------------------------------
// The guarantee the whole graph form exists for.
// ---------------------------------------------------------------------------

test('inbox: `uses` declares no way to SEND mail or to delete anything', () => {
  // The prose probe this replaces has the same rule enforced by nothing at all:
  // `AllowedActions` is parsed and read by no code, and `action_tiers` is
  // honoured for one of its ten entries. Here it is the declaration, and the
  // host refuses an undeclared action at the call site.
  assert.ok(FILE.uses.includes('google:gmail-draft'), 'it must be able to draft');
  for (const forbidden of [
    'google:gmail-send', 'google:calendar-delete', 'google:calendar-update',
    'google:gmail-delete', 'file:write',
  ]) {
    assert.equal(FILE.uses.includes(forbidden), false, `must not declare ${forbidden}`);
  }
});

test('inbox: a happy run drafts and NEVER calls gmail-send', async () => {
  const h = harness();
  const result = await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(result.outcomes['deliver'], 'ok');
  assert.equal(h.cmds().includes('gmail-send'), false, 'it sent mail');
  assert.equal(h.cmds().filter((c) => c === 'gmail-draft').length, 1);
  assert.equal(h.notified.length, 1);
  assert.match(h.message(), /DRAFTS STAGED \(nothing sent\)/);
});

// ---------------------------------------------------------------------------
// Refusals at the edges.
// ---------------------------------------------------------------------------

test('inbox: the factory REFUSES to build without an Automation Account', () => {
  // Before any node runs -- an unconfigured capability that throws inside a body
  // is routed down that body's error edge and reports a degraded but SUCCESSFUL
  // run, which is a wiring bug wearing an outage's clothes.
  assert.throws(
    () => makeBodies(harness({ account: null }).caps),
    /Automation Account/,
  );
});

test('inbox: a schedule fire is refused by name, not drafted at', async () => {
  const h = harness();
  const scheduled: TriggerEvent = { id: 'schedule:2026-09-16', at: '2026-09-16T12:00:00.000Z', payload: null };
  await assert.rejects(() => run(h.caps, scheduled, 'r1'), /expects an email trigger event/);
  assert.equal(h.cmds().length, 0, 'it reached Gmail on a run with no email');
});

test('inbox: a message with no threadId is refused rather than started as a new conversation', async () => {
  const h = harness();
  const orphan = { ...LINDA, threadId: '' };
  await assert.rejects(() => run(h.caps, mailEvent([orphan]), 'r1'), /no id or no threadId/);
  assert.equal(h.cmds().includes('gmail-draft'), false);
});

test('inbox: the placeholder calendar id is refused by name', async () => {
  const h = harness({ ask: answeringEventScan('2026-10-24T10:00|90|25th Anniversary with Linda') });
  // SHIPPED, not `workflowWith()`, so `make-event` keeps its CHANGE-ME-SEE-HEADER.
  await assert.rejects(
    () => execute(SHIPPED, bodiesOf(h.caps), mailEvent([LINDA]), 'r1'),
    /still carries the placeholder calendar id/,
  );
  assert.equal(h.cmds().includes('calendar-create'), false, 'it guessed a calendar');
});

test('inbox: a missing voice profile stops the run instead of drafting in a generic voice', async () => {
  const h = harness({ voice: null });
  await assert.rejects(() => run(h.caps, mailEvent([LINDA]), 'r1'), /voice profile/);
  assert.equal(h.cmds().includes('gmail-draft'), false);
});

// ---------------------------------------------------------------------------
// Context gathering, and the one node allowed to fail softly.
// ---------------------------------------------------------------------------

test('inbox: it reads the thread, 30 days of the sender, and his own sent mail to them', async () => {
  const h = harness();
  await run(h.caps, mailEvent([LINDA]), 'r1');

  const queries = h.argsFor('gmail-search').map((a) => flagValue(a, '--query'));
  assert.deepEqual(queries, [
    'from:lj.jones7@example.net newer_than:30d',
    'from:me to:lj.jones7@example.net',
  ]);
  assert.equal(h.argsFor('gmail-thread')[0]?.includes('t1'), true);
  // Snippets cannot carry a voice, so the sent samples are read in full. That is
  // the only reason `google:gmail-read` is declared.
  assert.equal(h.cmds().filter((c) => c === 'gmail-read').length, 1);
});

test('inbox: a Gmail outage costs the CONTEXT, not the heads-up, and the message says so', async () => {
  const h = harness({ world: { dead: true } });
  const result = await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(result.outcomes['gather'], 'failed');
  assert.equal(result.outcomes['gather-down'], 'ok');
  assert.equal(result.outcomes['deliver'], 'ok', 'the outage took the whole run down');
  assert.match(h.message(), /CONTEXT INCOMPLETE/);
  // No dossier means no draft -- a reply composed from a snippet is a guess
  // wearing his signature.
  assert.equal(h.cmds().includes('gmail-draft'), false);
});

test('inbox: an automated sender gets no draft and costs no model call', async () => {
  const h = harness();
  const robot: Incoming = { ...LINDA, id: 'm9', from: 'no-reply@notifications.example.com' };
  await run(h.caps, mailEvent([robot]), 'r1');

  assert.equal(h.cmds().includes('gmail-draft'), false);
  assert.equal(h.asked.filter((p) => p.startsWith('Draft a reply')).length, 0);
  // It still gets summarised: he asked to be told, and being told is free of the
  // question of whether a reply is appropriate.
  assert.match(h.message(), /no draft \(automated sender\)/);
});

test('inbox: only the first `maxMessages` are handled, and the cap is config', async () => {
  const h = harness();
  const many = [LINDA, { ...LINDA, id: 'm2' }, { ...LINDA, id: 'm3' }, { ...LINDA, id: 'm4' }];
  await run(h.caps, mailEvent(many), 'r1', { read: { maxMessages: 2 } });
  assert.equal(h.cmds().filter((c) => c === 'gmail-thread').length, 2);
});

// ---------------------------------------------------------------------------
// The cursor: what stops a second run re-drafting the same reply.
// ---------------------------------------------------------------------------

test('inbox: a second run on the same message does NOT stage a second draft', async () => {
  const first = harness();
  await run(first.caps, mailEvent([LINDA]), 'r1');
  assert.equal(first.cmds().filter((c) => c === 'gmail-draft').length, 1);

  const second = harness({ cursor: first.cursor() });
  await run(second.caps, mailEvent([LINDA], 'evt-2'), 'r2');
  assert.equal(second.cmds().includes('gmail-draft'), false, 'it drafted twice');
  assert.match(second.message(), /already staged/);
});

test('inbox: the draft cursor is written even when the channel is down', async () => {
  // Whether a draft already exists must not depend on whether Telegram answered.
  // `desk-check` writes its cursor only on a successful send because there the
  // cursor decides what gets REPORTED; here it decides what gets CREATED.
  const h = harness({ sent: false });
  await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(h.notified.length, 0);
  assert.deepEqual(h.cursor()['drafted'], { m1: 'd-t1' });
  assert.equal(h.cursor()['lastSentAt'], undefined, 'it stamped a send that did not happen');
  // The durable record lands anyway.
  assert.equal(h.written.length, 1);
});

test('inbox: a corrupt cursor is refused rather than silently reset', async () => {
  const h = harness({ cursor: { drafted: ['m1'] } });
  await assert.rejects(() => run(h.caps, mailEvent([LINDA]), 'r1'), /cursor is corrupt/);
});

// ---------------------------------------------------------------------------
// The calendar half.
// ---------------------------------------------------------------------------

test('inbox: no date mentioned means the make-event branch never runs', async () => {
  const h = harness();
  const result = await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(result.outcomes['no-event'], 'ok');
  assert.equal(result.outcomes['make-event'], 'blocked');
  assert.equal(h.cmds().includes('calendar-create'), false);
});

test('inbox: a proposed event lands on the CONFIGURED calendar, not the primary one', async () => {
  const h = harness({ ask: answeringEventScan('2026-10-24T10:00|90|25th Anniversary with Linda') });
  const result = await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(result.outcomes['make-event'], 'ok');
  assert.equal(h.flag('calendar-create', '--calendar-id'), PROPOSED_CAL);
  assert.equal(h.flag('calendar-create', '--account'), CALENDAR);
  assert.equal(h.flag('calendar-create', '--start'), '2026-10-24T10:00:00');
  assert.equal(h.flag('calendar-create', '--end'), '2026-10-24T11:30:00');
  assert.match(h.message(), /PROPOSED ON YOUR CALENDAR \(not confirmed\)/);
});

test('inbox: find-event.defaultDurationMinutes is READ, by both the prompt and the parser', async () => {
  // It lived on `make-event` until 2026-09-16, where `eventConfig` validated it
  // and nothing read it -- a field an operator can set and a canvas will show
  // that changed no behaviour. Two assertions, because it has two readers and a
  // config wired to only one of them is the same defect in half.
  const h = harness({
    // No duration field at all, so the parser's fallback is what decides.
    ask: answeringEventScan('2026-11-02T14:00|not-a-number|Board meeting'),
  });
  await run(h.caps, mailEvent([LINDA]), 'r1', { 'find-event': { defaultDurationMinutes: 25 } });

  assert.equal(h.flag('calendar-create', '--start'), '2026-11-02T14:00:00');
  assert.equal(h.flag('calendar-create', '--end'), '2026-11-02T14:25:00', 'the parser ignored the config');
  const prompt = h.asked.find((p) => p.startsWith('Below are emails')) ?? '';
  assert.match(prompt, /a duration of 25\./, 'the prompt ignored the config');
});

test('inbox: the calendar account does NOT follow the mailbox', async () => {
  // Mail arrives at work; his life is on his personal calendar. Two different
  // facts, so `caps.account` drives the mailbox and node config drives the
  // calendar.
  const h = harness({
    account: 'professor@example.org',
    ask: answeringEventScan('2026-10-24T10:00|60|Board meeting'),
  });
  await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(h.flag('gmail-draft', '--account'), 'professor@example.org');
  assert.equal(h.flag('calendar-create', '--account'), 'owner@example.com');
});

test('inbox: the event end is WALL CLOCK and does not move with the host timezone', async () => {
  // Measured 2026-09-16: computing the end through a LOCAL `new Date(...)` gave
  // 04:00 on this machine (America/New_York) and 03:00 under TZ=UTC for the same
  // input, because a local parse turns a wall clock into an instant and a DST
  // jump inside the window then moves it -- while `config.timezone` said
  // America/New_York and had no say in either answer. The arithmetic is now done
  // in UTC space, so this expectation holds on any host.
  const h = harness({ ask: answeringEventScan('2026-03-08T01:30|90|Spans the DST jump') });
  await run(h.caps, mailEvent([LINDA]), 'r1');

  assert.equal(h.flag('calendar-create', '--start'), '2026-03-08T01:30:00');
  assert.equal(h.flag('calendar-create', '--end'), '2026-03-08T03:00:00');
  // The zone travels as its own flag; Google resolves both naive strings with it.
  assert.equal(h.flag('calendar-create', '--timezone'), 'America/New_York');
});

test('inbox: an underscore-spelled no-reply address is still recognised as automated', async () => {
  // The separator is `[-._]?` everywhere. It was a literal `-` until 2026-09-16,
  // so `do_not_reply@` read as a human and got a draft sent to a mailbox that
  // discards it.
  for (const from of ['do_not_reply@example.com', 'do.not.reply@example.com', 'no_reply@example.com']) {
    const h = harness();
    await run(h.caps, mailEvent([{ ...LINDA, id: `m-${from}`, from }]), 'r1');
    assert.equal(h.cmds().includes('gmail-draft'), false, `drafted a reply to ${from}`);
  }
});

test('inbox: compose has its OWN empty-draft guard, reachable past summarise', async () => {
  // The blanket "model returns blank" test always trips `summarise` first,
  // because it runs earlier and carries an identical check -- so `compose`'s
  // guard had no coverage at all and could have been deleted silently.
  const h = harness({ ask: (p) => (p.startsWith('Draft a reply') ? '  \n ' : 'a real brief') });
  await assert.rejects(() => run(h.caps, mailEvent([LINDA]), 'r1'), /empty reply draft/);
  assert.equal(h.cmds().includes('gmail-draft'), false);
});

test('inbox: the draft cursor is TRIMMED at cursorCap, oldest first', async () => {
  // The header calls the cap load-bearing for the automation's own memory growth,
  // and it shipped with no coverage.
  const old = Object.fromEntries([...Array(5)].map((_, i) => [`old-${i}`, `d-${i}`]));
  const h = harness({ cursor: { drafted: old } });
  await run(h.caps, mailEvent([LINDA]), 'r1', { draft: { cursorCap: 3 } });

  const drafted = h.cursor()['drafted'] as Record<string, string>;
  assert.equal(Object.keys(drafted).length, 3);
  // The newest write survives; the oldest entries are the ones dropped.
  assert.equal(drafted['m1'], 'd-t1');
  assert.equal(drafted['old-0'], undefined, 'the oldest entry was kept');
  assert.deepEqual(Object.keys(drafted), ['old-3', 'old-4', 'm1']);
});

test('inbox: a malformed event line FAILS the run rather than being skipped', async () => {
  // A line the model meant as an event and this could not read is a meeting he
  // will not be told about, and dropping it looks exactly like there being none.
  const h = harness({ ask: answeringEventScan('next Thursday sometime, the board') });
  await assert.rejects(() => run(h.caps, mailEvent([LINDA]), 'r1'), /could not read the model's event line/);
});

test('inbox: the same event is not proposed twice across runs', async () => {
  const ask = answeringEventScan('2026-10-24T10:00|90|25th Anniversary');
  const first = harness({ ask });
  await run(first.caps, mailEvent([LINDA]), 'r1');
  assert.equal(first.cmds().filter((c) => c === 'calendar-create').length, 1);

  const second = harness({ ask, cursor: first.cursor() });
  await run(second.caps, mailEvent([{ ...LINDA, id: 'm2' }], 'evt-2'), 'r2');
  assert.equal(second.cmds().includes('calendar-create'), false, 'it proposed the same event twice');
});

// ---------------------------------------------------------------------------
// Cost, and what the model is shown.
// ---------------------------------------------------------------------------

test('inbox: one brief for the batch, one draft per message, one event scan', async () => {
  const h = harness();
  await run(h.caps, mailEvent([LINDA, { ...LINDA, id: 'm2', threadId: 't1' }]), 'r1');

  assert.equal(h.asked.filter((p) => p.startsWith('Mail from someone')).length, 1);
  assert.equal(h.asked.filter((p) => p.startsWith('Draft a reply')).length, 2);
  assert.equal(h.asked.filter((p) => p.startsWith('Below are emails')).length, 1);
});

test('inbox: the reply prompt carries his own sent mail and says it outranks the profile', async () => {
  const h = harness();
  await run(h.caps, mailEvent([LINDA]), 'r1');

  const prompt = h.asked.find((p) => p.startsWith('Draft a reply')) ?? '';
  assert.match(prompt, /Owner Example/, 'the sent sample did not reach the prompt');
  assert.match(prompt, /THESE WIN/);
  assert.match(prompt, /never sent automatically/);
});

test('inbox: an empty answer from the model is refused, not delivered blank', async () => {
  const h = harness({ ask: () => '   ' });
  await assert.rejects(() => run(h.caps, mailEvent([LINDA]), 'r1'), /empty summary/);
});

test('inbox: at most one Telegram message per event identity', async () => {
  const h = harness();
  await run(h.caps, mailEvent([LINDA]), 'r1');
  await run(h.caps, mailEvent([LINDA], 'evt-1'), 'r2');
  assert.equal(h.notified.length, 1, 'the same mail was announced twice');
});
