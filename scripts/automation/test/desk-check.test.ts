/**
 * `desk-check` -- the three five-hourly desk tasks, merged into one automation.
 *
 * Capabilities are injected, so every assertion here is about WIRING and about
 * the two properties the merge exists to buy: one model call instead of three
 * agent sessions, and a cursor so the same email is not reported four times a day.
 * No network, no channel, no filesystem, no model.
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
import type { AutomationCapabilities, NotifyResult } from '../src/graph/define.ts';
import type { Workflow } from '../src/graph/authoring.ts';
import makeBodies from '../src/automations/desk-check/bodies.ts';

/** `import.meta.dirname`, never `process.cwd()` -- a test must not care where it was launched. */
const GRAPH_FILE = path.join(import.meta.dirname, '..', 'src', 'automations', 'desk-check', 'graph.json');
const FILE = parseGraphFile(JSON.parse(fs.readFileSync(GRAPH_FILE, 'utf8')), GRAPH_FILE);

const PERSONAL = 'owner@example.com';
const WORK = 'professor@example.org';

const event = (id: string) => ({ id, at: '2026-09-11T19:01:36.000Z', payload: null });

/** The graph as `execute` takes it. `decls: []` -- a split automation declares none. */
const workflow = (): Workflow => ({ id: FILE.id, label: FILE.label, decls: [], graph: FILE.graph });

const run = (caps: AutomationCapabilities, id: string, runId: string) =>
  execute(workflow(), makeBodies(caps) as unknown as Bodies, event(id), runId);

// ---------------------------------------------------------------------------
// The world the automation is run against.
// ---------------------------------------------------------------------------

interface World {
  /** Events per account, as `calendar-list` returns them. */
  readonly events?: Record<string, { id: string; start: string; summary: string }[]>;
  /** Messages per account, as `gmail-search` returns them. */
  readonly mail?: Record<string, { id: string; from: string; subject: string; snippet?: string }[]>;
  /** Tasks per list title, for the personal account. */
  readonly tasks?: Record<string, { id: string; title: string; due?: string }[]>;
  /** An account whose every Google call throws. */
  readonly deadAccount?: string;
}

const DEFAULT_WORLD: World = {
  events: {
    [PERSONAL]: [{ id: 'e1', start: '2026-09-12T09:30:00-04:00', summary: 'Standup' }],
    [WORK]: [],
  },
  mail: {
    [PERSONAL]: [{ id: 'm1', from: 'a@b.c', subject: 'Invoice', snippet: 'due friday' }],
    [WORK]: [],
  },
  tasks: { NOW: [{ id: 't1', title: 'Call the plumber' }], exsecAI: [], thoughts26: [] },
};

function googleOf(world: World) {
  return (cmd: string, args: readonly string[]): unknown => {
    const account = args[args.indexOf('--account') + 1] ?? '';
    if (world.deadAccount !== undefined && account === world.deadAccount) {
      throw new Error('Calendar API is down');
    }
    if (cmd === 'calendar-list') return { data: { events: world.events?.[account] ?? [] } };
    if (cmd === 'gmail-search') return { data: { messages: world.mail?.[account] ?? [] } };
    if (cmd === 'tasks-lists') {
      return {
        data: {
          tasklists: Object.keys(world.tasks ?? {}).map((title) => ({ id: `id-${title}`, title })),
        },
      };
    }
    if (cmd === 'tasks-list') {
      const listId = args[args.indexOf('--tasklist-id') + 1] ?? '';
      const title = listId.replace(/^id-/, '');
      return { data: { tasks: world.tasks?.[title] ?? [] } };
    }
    throw new Error(`unexpected google command "${cmd}"`);
  };
}

/** A capability set that RECORDS, plus one cursor that can be carried across runs. */
function harness(options: {
  world?: World;
  sent?: boolean;
  cursor?: Record<string, unknown>;
  ask?: (prompt: string) => string;
} = {}) {
  const google = googleOf(options.world ?? DEFAULT_WORLD);
  const calls: string[] = [];
  const notified: { key: string; text: string }[] = [];
  const written: { key: string; summary: string }[] = [];
  const asked: string[] = [];
  const spent = new Set<string>();
  let cursor: Record<string, unknown> = options.cursor ?? {};

  const caps: AutomationCapabilities = {
    account: null,
    google: async (cmd, args) => {
      calls.push(`${cmd} ${args[args.indexOf('--account') + 1] ?? ''}`);
      return google(cmd, args);
    },
    sink: async (key, summary) => {
      if (spent.has(`sink:${key}`)) return;
      spent.add(`sink:${key}`);
      written.push({ key, summary });
    },
    // ONLY A SEND SPENDS THE KEY, exactly as the real capability does -- this
    // automation branches on the answer, which is the whole cursor rule.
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
      read: async () => { throw new Error('desk-check reads no files'); },
      write: async () => { throw new Error('desk-check writes no files'); },
      list: async () => { throw new Error('desk-check reads no files'); },
    },
    agent: async () => { throw new Error('desk-check runs no agent'); },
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
        return (options.ask ?? (() => 'THE DESK CHECK, as the model wrote it'))(prompt);
      },
      choose: async () => { throw new Error('desk-check asks no closed question'); },
    },
  };

  return { caps, calls, notified, written, asked, cursor: () => cursor };
}

// ---------------------------------------------------------------------------
// Gathering: two accounts, one error edge each.
// ---------------------------------------------------------------------------

test('desk: BOTH accounts are gathered, each on its own node', async () => {
  const h = harness();
  const result = await run(h.caps, 'occ-1', 'r1');

  assert.equal(result.outcomes['gather-1'], 'ok');
  assert.equal(result.outcomes['gather-2'], 'ok');
  assert.equal(result.outcomes['gather-1-down'], 'blocked', 'the error edge did not fire');
  assert.equal(result.outcomes['gather-2-down'], 'blocked');

  assert.ok(h.calls.includes(`calendar-list ${PERSONAL}`));
  assert.ok(h.calls.includes(`gmail-search ${PERSONAL}`));
  assert.ok(h.calls.includes(`calendar-list ${WORK}`));
  assert.ok(h.calls.includes(`gmail-search ${WORK}`));
  // Google Tasks belongs to the personal account only -- that is what
  // `prompt-google-tasks-check-suggest.md` says, and it is config, not code.
  assert.ok(h.calls.includes(`tasks-lists ${PERSONAL}`));
  assert.equal(h.calls.filter((c) => c.startsWith('tasks-lists')).length, 1);
});

test('desk: one dead account does not abort the whole check, and the report NAMES the outage', async () => {
  // "A single failing account must never abort the whole thing" -- the rule
  // `daily-brief` already encodes, as one error edge per account.
  const h = harness({ world: { ...DEFAULT_WORLD, deadAccount: WORK } });
  const result = await run(h.caps, 'occ-1', 'r1');

  assert.equal(result.outcomes['gather-2'], 'failed');
  assert.equal(result.outcomes['gather-2-down'], 'ok', 'the handler ran');
  assert.equal(result.outcomes['deliver'], 'ok', 'and the check still went out');

  assert.match(h.asked[0]!, new RegExp(`${WORK} unavailable: Calendar API is down`));
  assert.match(h.asked[0]!, /a@b\.c - Invoice/, 'the healthy account is intact');
  assert.equal(h.notified.length, 1);
});

// ---------------------------------------------------------------------------
// The cursor. THE REASON THIS AUTOMATION EXISTS.
// ---------------------------------------------------------------------------

test('desk: the second run reports only what is NEW since the first', async () => {
  // All three live tasks re-report the same items every five hours --
  // `last-10-emails` always takes the last ten, and `prepare-me` searches
  // `is:unread OR is:important`, so an unread mail is re-reported until it is read.
  const first = harness();
  await run(first.caps, 'occ-1', 'r1');
  assert.match(first.asked[0]!, /a@b\.c - Invoice/);
  assert.match(first.asked[0]!, /Call the plumber/);

  const world: World = {
    ...DEFAULT_WORLD,
    mail: {
      [PERSONAL]: [
        { id: 'm1', from: 'a@b.c', subject: 'Invoice' },
        { id: 'm2', from: 'd@e.f', subject: 'Contract' },
      ],
      [WORK]: [],
    },
  };
  const second = harness({ world, cursor: first.cursor() });
  await run(second.caps, 'occ-2', 'r2');

  assert.match(second.asked[0]!, /d@e\.f - Contract/, 'the new mail is reported');
  assert.doesNotMatch(second.asked[0]!, /a@b\.c - Invoice/, 'and the old mail is not, again');
  assert.doesNotMatch(second.asked[0]!, /Call the plumber/, 'nor the task already reported');
});

test('desk: a cursor does NOT advance on a run that failed to send', async () => {
  // The trap this rule exists for: advancing on a run that then could not deliver
  // would swallow every item it had just claimed to report, silently and forever.
  const h = harness({ sent: false });
  const result = await run(h.caps, 'occ-1', 'r1');

  assert.equal(result.outcomes['deliver'], 'ok', 'a dead channel is not a failed run');
  assert.deepEqual(h.notified, []);
  assert.deepEqual(h.cursor(), {}, 'nothing was reported, so nothing is remembered as reported');

  // And the proof that it matters: the next run still has the item.
  const next = harness({ cursor: h.cursor() });
  await run(next.caps, 'occ-2', 'r2');
  assert.match(next.asked[0]!, /a@b\.c - Invoice/);
});

test('desk: a model that FAILS sends nothing and leaves the cursor alone', async () => {
  // The one model call produces the content the three prompts exist for -- the
  // synthesis and the suggestions -- so losing it is a report that looks complete
  // and is not. It fails the run; the cursor holds; the next run re-reports.
  const h = harness({ ask: () => { throw new Error('provider 503'); } });
  await assert.rejects(() => run(h.caps, 'occ-1', 'r1'), /provider 503/);

  assert.deepEqual(h.notified, []);
  assert.deepEqual(h.cursor(), {});
});

test('desk: ONE notify per occurrence, replacing three separate messages', async () => {
  const h = harness();
  await run(h.caps, 'occ-1', 'r1');
  await run(h.caps, 'occ-1', 'r2-DIFFERENT-RUN');

  assert.equal(h.notified.length, 1, 'one occurrence, one message');
  assert.equal(h.written.length, 1, 'one occurrence, one record');
});

test('desk: nothing new and an empty window says nothing AND ASKS NO MODEL', async () => {
  // The cost argument, as a property. A quiet run is the common one at a
  // five-hourly cadence, and it must not pay for a model turn to say so.
  const h = harness({
    world: { events: { [PERSONAL]: [], [WORK]: [] }, mail: { [PERSONAL]: [], [WORK]: [] }, tasks: {} },
  });
  const result = await run(h.caps, 'occ-1', 'r1');

  assert.equal(result.outcomes['quiet'], 'ok');
  assert.equal(result.outcomes['report'], 'blocked', 'the untaken port is blocked by the executor');
  assert.deepEqual(h.notified, []);
  assert.deepEqual(h.asked, [], 'no evidence, no question, no bill');
});

// ---------------------------------------------------------------------------
// It suggests. It never acts -- by construction, not by instruction.
// ---------------------------------------------------------------------------

test('desk: ONE model call carries the whole merged evidence', async () => {
  const h = harness();
  await run(h.caps, 'occ-1', 'r1');

  assert.equal(h.asked.length, 1, 'one call over the merged evidence, not one per source');
  assert.match(h.asked[0]!, /09:30 - Standup/, 'the schedule reached it');
  assert.match(h.asked[0]!, /a@b\.c - Invoice/, 'and the mail');
  assert.match(h.asked[0]!, /NOW/, 'and the task lists');
  assert.equal(h.notified[0]!.text, 'THE DESK CHECK, as the model wrote it',
    'what goes out is what the model wrote');
  assert.equal(h.written[0]!.summary, h.notified[0]!.text, 'and the record matches it');
});

test('desk: the prompt says SUGGEST, NEVER ACT', async () => {
  const h = harness();
  await run(h.caps, 'occ-1', 'r1');
  assert.match(h.asked[0]!, /NEVER ACT/);
  assert.match(h.asked[0]!, /suggest/i);
});

test('desk: the declaration carries NO WRITE CAPABILITY AT ALL', () => {
  // The half that makes "it never acts" true rather than requested. A sentence in
  // a prompt is a request; an undeclared action is refused by the host at the call
  // site, so there is no path from a persuasive email to a completed task.
  assert.deepEqual([...FILE.uses], [
    'google:calendar-list',
    'google:gmail-search',
    'google:tasks-lists',
    'google:tasks-list',
    'llm:pi',
    'notify',
    'state',
  ]);
  for (const action of FILE.uses) {
    assert.doesNotMatch(action, /^file:/, 'it cannot touch the data root');
    assert.doesNotMatch(action, /^agent:/, 'it cannot start a session that could');
    assert.doesNotMatch(action, /^google:(tasks-create|tasks-update|tasks-complete|tasks-delete)$/);
    assert.doesNotMatch(action, /^google:(gmail-send|calendar-create|calendar-delete)$/);
  }
});
