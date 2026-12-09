/**
 * The example automations that are BUILT, not drafted, driven with no network,
 * no channel and no real filesystem.
 *
 * `test/automation-templates.test.js` proves each template COPIES, LOADS and
 * PLANS -- structure. This file proves the three that were decomposed from the
 * owner's live tasks BEHAVE the way those tasks describe, which is the claim the
 * whole exercise rests on: that a sentence like "a single failing account must
 * never abort the whole brief" becomes a property of the machine rather than a
 * request to a model.
 *
 * Capabilities are injected, so every assertion here is about wiring. The live
 * runs (`test/manual/live-automation-*.mjs`) are what prove the capabilities.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { execute } from '../src/run/execute.ts';
import type { AutomationCapabilities, NotifyResult } from '../src/graph/define.ts';
import type { Workflow } from '../src/graph/authoring.ts';

// THE FROZEN TWIN, not the shipped template. `credential-canary` shipped as a
// split `graph.json` + `bodies.ts` pair on 2026-09-11, and a split automation can
// only be assembled by the HOST loader, which this subtree may not import. So the
// five canary tests below drive the module form it was converted from, and
// `test/automation-split-form.test.js` proves the two are the same run.
import canary from '../src/automations/credential-canary.legacy.ts';
import brief from '../src/automations/daily-brief.declared.ts';
import awaited from '../src/automations/awaited-reply.declared.ts';
import queue from '../src/automations/queue-worker.declared.ts';
import ambient from '../src/automations/ambient-watch.declared.ts';

const ACCOUNT = 'owner@example.com';

const event = (id: string, payload: unknown = null) =>
  ({ id, at: '2026-09-10T06:00:00.000Z', payload });

/**
 * A capability set that RECORDS, plus one cursor shared across the runs a test
 * makes -- which is what makes "the second run behaves differently" assertable.
 */
function harness(options: {
  google?: (cmd: string, args: readonly string[]) => unknown;
  sent?: boolean;
  cursor?: Record<string, unknown>;
  files?: Record<string, string>;
  /** Answers a model would give. Absent means "this example asks no model". */
  llm?: {
    ask?: (prompt: string) => string | Promise<string>;
    choose?: (prompt: string, choices: readonly string[]) => string | Promise<string>;
  };
} = {}) {
  const calls: string[] = [];
  const notified: { key: string; text: string }[] = [];
  const spentKeys = new Set<string>();
  const written: { key: string; summary: string }[] = [];
  // Every prompt that reached the model, in order. The point of recording them is
  // that a template's prompt is the part a reader cannot check any other way --
  // `renderPlan` sees the declaration, not the words.
  const asked: string[] = [];
  const chosen: { prompt: string; choices: readonly string[]; choice: string }[] = [];
  let cursor: Record<string, unknown> = options.cursor ?? {};
  // An in-memory data root, keyed by the same relative paths the real capability
  // takes. It THROWS on a missing file and on a missing directory, exactly as
  // `automation-file.js` does, because three of these automations branch on that.
  const files = new Map<string, string>(Object.entries(options.files ?? {}));

  const caps: AutomationCapabilities = {
    account: ACCOUNT,
    google: async (cmd, args) => {
      calls.push(cmd);
      if (!options.google) throw new Error(`no google handler for "${cmd}"`);
      return options.google(cmd, args);
    },
    sink: async (key, summary) => {
      if (spentKeys.has(`sink:${key}`)) return;
      spentKeys.add(`sink:${key}`);
      written.push({ key, summary });
    },
    // The real `notify` spends a key ONLY on a send. This mirrors that, because
    // three of these automations branch on the answer.
    notify: async (key, text): Promise<NotifyResult> => {
      if (spentKeys.has(`notify:${key}`)) return { sent: false, reason: 'already-notified' };
      if (options.sent === false) return { sent: false, reason: 'telegram-disabled' };
      spentKeys.add(`notify:${key}`);
      notified.push({ key, text });
      return { sent: true };
    },
    state: {
      read: async () => cursor,
      write: async (value) => { cursor = value as Record<string, unknown>; },
    },
    file: {
      read: async (relPath) => {
        const found = files.get(relPath);
        if (found === undefined) throw new Error(`ENOENT: no such file, open '${relPath}'`);
        return found;
      },
      write: async (relPath, content) => { files.set(relPath, content); },
      list: async (relDir) => {
        const prefix = relDir === '' || relDir === '.' ? '' : `${relDir}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const first = key.slice(prefix.length).split('/')[0];
          if (first !== undefined && first !== '') names.add(first);
        }
        // A MISSING DIRECTORY THROWS, like `fs.readdirSync`. Answering `[]` would
        // make "the folder is not there" and "the folder is empty" one answer, and
        // two of these automations decide what to do next on exactly that.
        if (names.size === 0 && prefix !== '') throw new Error(`ENOENT: no such directory, scandir '${relDir}'`);
        return [...names].sort();
      },
    },
    // None of the built examples runs an agent. Throwing rather than no-opping
    // keeps that assertable: if one grows an agent step, this file fails instead
    // of quietly passing over a session it never checked.
    agent: async () => { throw new Error('this example runs no agent'); },
    table: {
      read: async () => { throw new Error('table not expected'); },
      lookup: async () => { throw new Error('table not expected'); },
      append: async () => { throw new Error('table not expected'); },
      upsert: async () => { throw new Error('table not expected'); },
    },
    publish: async () => { throw new Error('publish not expected'); },
    http: { request: async () => { throw new Error('http not expected'); } },
    ask: async () => { throw new Error('ask not expected'); },
    // A model that ONLY answers what the test told it to. Absent handlers throw,
    // for the same reason `agent` does: a template that starts asking must be
    // asserted on here rather than passed over.
    llm: {
      ask: async (prompt) => {
        asked.push(prompt);
        if (!options.llm?.ask) throw new Error('this example asks no model');
        return options.llm.ask(prompt);
      },
      choose: async <T extends string>(prompt: string, choices: readonly T[]) => {
        if (!options.llm?.choose) throw new Error('this example asks no model');
        const answer = await options.llm.choose(prompt, choices);
        // THE REAL CONTRACT, MIRRORED: `choose` returns a member of `choices` or
        // it throws. A fake that could hand back anything would let a template
        // pass here and take a branch nobody chose in production.
        if (!(choices as readonly string[]).includes(answer)) {
          throw new Error(
            `llm.choose asked for one of [${choices.join(', ')}] and did not get one in 2 attempts. ` +
            `Last answer: "${answer}".`,
          );
        }
        chosen.push({ prompt, choices, choice: answer });
        return { choice: answer as T, why: 'the fake was told to say so' };
      },
    },
  };

  return { caps, calls, notified, written, cursor: () => cursor, files, asked, chosen };
}

const authStatus = (status: string) => ({ data: { email: ACCOUNT, status, scopes: ['a'] } });

// ---------------------------------------------------------------------------
// credential-canary
// ---------------------------------------------------------------------------

test('canary: a healthy account says NOTHING', async () => {
  const h = harness({ google: () => authStatus('valid') });
  const run = await execute(canary.build(h.caps) as Workflow, {}, event('day-1'), 'r1');

  assert.equal(run.outcomes['healthy'], 'ok');
  assert.equal(run.outcomes['broken'], 'blocked', 'the untaken port is blocked by the executor');
  assert.deepEqual(h.notified, [], 'a canary that reports daily is a canary you mute');
  assert.equal(h.cursor()['consecutiveFailures'], 0);
});

test('canary: the FIRST failure speaks and the second stays quiet', async () => {
  // The reason `state` is a declared capability at all. Without a counter across
  // runs the only options are "alert every run" or "alert never".
  const h = harness({ google: () => authStatus('expired') });

  await execute(canary.build(h.caps) as Workflow, {}, event('day-1'), 'r1');
  assert.equal(h.notified.length, 1, 'the transition into failure');
  assert.match(h.notified[0]!.text, /FAILED its credential check/);
  assert.match(h.notified[0]!.text, /gw authorize --email/, 'and it says what to do about it');
  assert.equal(h.cursor()['consecutiveFailures'], 1);

  await execute(canary.build(h.caps) as Workflow, {}, event('day-2'), 'r2');
  assert.equal(h.notified.length, 1, 'a DIFFERENT occurrence, still silent -- the counter decided');
  assert.equal(h.cursor()['consecutiveFailures'], 2);
});

test('canary: a RECOVERY closes the alert it already sent', async () => {
  const broken = harness({ google: () => authStatus('expired') });
  await execute(canary.build(broken.caps) as Workflow, {}, event('day-1'), 'r1');

  const fixed = harness({ google: () => authStatus('valid'), cursor: broken.cursor() });
  await execute(canary.build(fixed.caps) as Workflow, {}, event('day-2'), 'r2');

  assert.equal(fixed.notified.length, 1);
  assert.match(fixed.notified[0]!.text, /is working again after 1 failed check/);
  assert.equal(fixed.cursor()['consecutiveFailures'], 0, 'and the counter resets');
});

test('canary: a probe that cannot RUN is broken, not a crash', async () => {
  // The error edge. The thing being watched being unreachable is the case a
  // canary exists for, so it must not be the case that kills it.
  const h = harness({ google: () => { throw new Error('uv: command not found'); } });
  const run = await execute(canary.build(h.caps) as Workflow, {}, event('day-1'), 'r1');

  assert.equal(run.outcomes['probe'], 'failed');
  assert.equal(run.outcomes['probe-unreachable'], 'ok', 'the handler ran');
  assert.equal(run.outcomes['record'], 'ok', 'and the run finished');
  assert.match(h.notified[0]!.text, /uv: command not found/);
});

test('canary: the same occurrence twice writes and sends once', async () => {
  const h = harness({ google: () => authStatus('expired') });
  await execute(canary.build(h.caps) as Workflow, {}, event('day-1'), 'r1');
  await execute(canary.build(h.caps) as Workflow, {}, event('day-1'), 'r2-DIFFERENT');

  assert.equal(h.notified.length, 1, 'one occurrence, one message');
  assert.equal(h.written.length, 1, 'one occurrence, one record');
});

test('canary: no account is refused at BUILD time', () => {
  const h = harness();
  assert.throws(
    () => canary.build({ ...h.caps, account: null }),
    /needs an account to watch/,
  );
});

// ---------------------------------------------------------------------------
// daily-brief
// ---------------------------------------------------------------------------

const briefGoogle = (cmd: string) => {
  if (cmd === 'calendar-list') {
    // The shapes `calendar-list` really returns, found by previewing against the
    // owner's account: a full offset instant for a timed event, a bare date for an
    // all-day one. Both were rendered raw before that run.
    return {
      data: {
        events: [
          { start: '2026-09-10T09:30:00-04:00', summary: 'Standup', location: 'Zoom' },
          { start: '2026-09-10', summary: 'PAY DAY' },
        ],
      },
    };
  }
  if (cmd === 'gmail-search') {
    return { data: { messages: [{ from: 'a@b.c', subject: 'Invoice', id: 'm1' }] } };
  }
  throw new Error(`unexpected ${cmd}`);
};

/**
 * The three questions `daily-brief` asks a model, and a fake that answers each by
 * the marker the template's own prompt carries. Routing on the marker rather than
 * on call order is what makes "the tighten call did not happen" assertable.
 */
const DIGEST = '- One task failed overnight\n- Spend was low\n- Nothing else moved';
function briefAsk(prompt: string): string {
  if (prompt.includes('WHY IT MATTERS')) {
    const n = prompt.split('\n').filter((l) => /^\d+\. /.test(l)).length;
    return Array.from({ length: n }, (_, i) => `${i + 1}. it matters, reason ${i + 1}`).join('\n');
  }
  if (prompt.includes('LAST 24 HOURS')) return DIGEST;
  if (prompt.includes('TIGHTEN')) return 'CALENDAR (many)\n- tightened by the model';
  throw new Error(`unexpected brief prompt: ${prompt.slice(0, 120)}`);
}
const briefHarness = (extra: Parameters<typeof harness>[0] = {}) =>
  harness({ google: briefGoogle, llm: { ask: briefAsk }, ...extra });

test('brief: gathers both sources and delivers ONCE', async () => {
  const h = briefHarness();
  const run = await execute(brief.build(h.caps) as Workflow, {}, event('2026-09-10T07:00'), 'r1');

  assert.deepEqual(h.calls.sort(), ['calendar-list', 'gmail-search']);
  assert.equal(run.outcomes['skipped'], 'blocked', 'the gate let it through');
  assert.equal(h.notified.length, 1);
  assert.match(h.notified[0]!.text, /CALENDAR \(2\)/);
  assert.match(h.notified[0]!.text, /09:30 - Standup - Zoom/, 'a timed event reads as a time');
  assert.match(h.notified[0]!.text, /2026-09-10 - PAY DAY/, 'an all-day one keeps its date');
  assert.match(h.notified[0]!.text, /EMAIL \(1\)/);
  assert.match(h.notified[0]!.text, /a@b\.c - Invoice/);
});

test('brief: every email carries a WHY IT MATTERS clause, from ONE call for all of them', async () => {
  // The gap the header never admitted: `prompt-daily-briefing.md` asks for
  // "sender - subject - one-line why-it-matters" and this template emitted the
  // first two. ONE call covers the whole inbox -- see the header for the cost
  // argument, which is that a per-email call multiplies a 07:00 daily job by the
  // size of the inbox.
  const h = briefHarness();
  await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');

  assert.match(h.notified[0]!.text, /a@b\.c - Invoice - it matters, reason 1/);
  const whyPrompts = h.asked.filter((p) => p.includes('WHY IT MATTERS'));
  assert.equal(whyPrompts.length, 1, 'one call, whatever the inbox size');
  assert.match(whyPrompts[0]!, /1\. a@b\.c - Invoice/, 'numbered, so the answer maps back by position');
  assert.doesNotMatch(whyPrompts[0]!, /snippet|body/i, 'sender and subject leave the box, the body does not');
});

test('brief: a why-line the model skipped FAILS that account rather than shipping a half-judged list', async () => {
  // Fail fast, and visibly. A brief where some lines carry a judgement and some do
  // not gives the reader no way to tell "nothing to say" from "the model skipped
  // it" -- so the account's error edge reports the outage instead.
  const h = briefHarness({
    llm: { ask: (p: string) => (p.includes('WHY IT MATTERS') ? 'nothing numbered here' : briefAsk(p)) },
  });
  const run = await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');

  assert.equal(run.outcomes['email-1'], 'failed');
  assert.equal(run.outcomes['email-1-down'], 'ok');
  assert.equal(run.outcomes['deliver'], 'ok', 'the calendar half still went out');
  assert.match(h.notified[0]!.text, /email unavailable: .*why-line/);
  assert.match(h.notified[0]!.text, /09:30 - Standup/, 'and the healthy half is intact');
});

/** 200 events is about 800 words of calendar, over the 400-word cap. */
const crowdedCalendar = (cmd: string) => {
  if (cmd !== 'calendar-list') return briefGoogle(cmd);
  return {
    data: {
      events: Array.from({ length: 200 }, (_, i) => ({
        start: '2026-09-10T09:30:00-04:00', summary: `Meeting number ${i} about something`,
      })),
    },
  };
};

test('brief: a SHORT brief is not tightened, a long one is', async () => {
  const short = briefHarness();
  await execute(brief.build(short.caps) as Workflow, {}, event('e1'), 'r1');
  assert.deepEqual(short.asked.filter((p) => p.includes('TIGHTEN')), [],
    'a brief already under the word cap costs nothing extra every morning');

  const long = briefHarness({ google: crowdedCalendar });
  await execute(brief.build(long.caps) as Workflow, {}, event('e2'), 'r2');

  const tighten = long.asked.filter((p) => p.includes('TIGHTEN'));
  assert.equal(tighten.length, 1);
  assert.match(tighten[0]!, /400 words/);
  assert.equal(long.notified[0]!.text, 'CALENDAR (many)\n- tightened by the model',
    'what goes out is the tightened text, not the draft');
  assert.equal(long.written[0]!.summary, long.notified[0]!.text, 'and the record matches what was sent');
});

test('brief: a TIGHTEN that fails sends the long brief and SAYS it was not shortened', async () => {
  // The shortener is the one cosmetic call in this template, so it is the one
  // that may not kill the brief: an untightened brief is complete and accurate,
  // just long, and trading it for no brief at all on the owner's most important
  // daily job is strictly worse. What it may NOT do is arrive long with no
  // explanation -- then he cannot tell a busy day from a broken shortener, and
  // that silent degradation is the thing the rail actually forbids.
  const h = briefHarness({
    google: crowdedCalendar,
    llm: { ask: (p: string) => { if (p.includes('TIGHTEN')) throw new Error('provider 503'); return briefAsk(p); } },
  });
  const run = await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');

  assert.equal(run.outcomes['compose'], 'ok', 'a dead shortener is not a failed brief');
  assert.equal(run.outcomes['deliver'], 'ok');
  const text = h.notified[0]!.text;
  assert.match(text, /NOT SHORTENED/, 'it announces its own degradation');
  assert.match(text, /provider 503/, 'and names the cause, so it is diagnosable from the message alone');
  assert.match(text, /Meeting number 199 about something/, 'the full content went out, unshortened');
  assert.match(text, /a@b\.c - Invoice - it matters, reason 1/, 'including the halves that did work');
  assert.equal(h.written[0]!.summary, text, 'and the record is what was sent, degradation line and all');

  // THE FIRST LINE IS THE PHONE'S NOTIFICATION PREVIEW, because this is
  // delivered over Telegram. It must still say what the message IS. Spending it
  // on a formatting problem costs the owner the only thing the preview is for,
  // so the notice goes SECOND -- still above the fold, still ahead of the wall
  // of text it explains.
  const lines = text.split('\n');
  assert.match(lines[0]!, /^Good morning/, 'the greeting keeps line one -- it is the push preview');
  assert.match(lines[1]!, /NOT SHORTENED/, 'and the notice is immediately under it');
});

test('brief: "a single failing account must never abort the whole brief"', async () => {
  // The sentence from `prompt-daily-briefing.md` step 2, as an error edge. The
  // calendar dies; the email section still arrives, and the outage is REPORTED
  // rather than silently missing.
  const h = briefHarness({
    google: (cmd: string) => {
      if (cmd === 'calendar-list') throw new Error('Calendar API is down');
      return briefGoogle(cmd);
    },
  });
  const run = await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');

  assert.equal(run.outcomes['calendar-1'], 'failed');
  assert.equal(run.outcomes['calendar-1-down'], 'ok');
  assert.equal(run.outcomes['deliver'], 'ok', 'the brief still went out');
  assert.match(h.notified[0]!.text, /calendar unavailable: Calendar API is down/);
  assert.match(h.notified[0]!.text, /a@b\.c - Invoice/, 'and the healthy half is intact');
});

test('brief: the same occurrence twice sends once', async () => {
  // "Call notify AT MOST ONCE per run" -- and, more than the live task promises,
  // at most once per OCCURRENCE, so a crash and resume cannot double-send.
  const h = briefHarness();
  await execute(brief.build(h.caps) as Workflow, {}, event('07:00-monday'), 'r1');
  await execute(brief.build(h.caps) as Workflow, {}, event('07:00-monday'), 'r2-DIFFERENT');

  assert.equal(h.notified.length, 1);
  assert.equal(h.written.length, 1);
});

test('brief: a disabled channel keeps the durable record and the key', async () => {
  const h = briefHarness({ sent: false });
  const run = await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');

  assert.equal(run.outcomes['deliver'], 'ok', 'a dead channel is not a failed run');
  assert.equal(h.written.length, 1, 'the brief is preserved even when no channel is configured');
  assert.deepEqual(h.notified, []);
});

test('brief: an empty ACCOUNTS list would be refused at build time', () => {
  // Guarding the guard: the check exists so an edited copy cannot quietly send an
  // empty brief every morning. There is no way to reach it without editing the
  // module, so this asserts the graph the SHIPPED literal produces instead.
  const h = briefHarness();
  const built = brief.build(h.caps) as Workflow;
  assert.ok(built.graph.nodes.some((n) => n.id === 'calendar-1'), 'one account, one calendar node');
  assert.ok(!built.graph.nodes.some((n) => n.id === 'calendar-2'), 'and no second one');
});

// ---------------------------------------------------------------------------
// awaited-reply
// ---------------------------------------------------------------------------

const emailEvent = (ids: string[]) => ({
  type: 'email',
  firedAt: '2026-09-10T09:00:00.000Z',
  count: ids.length,
  messages: ids.map((id) => ({
    id, from: 'jane@acme.com', subject: 'Re: proposal', date: 'Thu, 10 Sep 2026', snippet: 'Looks good.',
  })),
});

/** What the model gives back when asked for the action items. */
const ASKS = '- Send the revised proposal by Friday\n- Confirm the budget number';
const awaitedHarness = () => harness({ llm: { ask: () => ASKS } });

test('awaited: summarises the messages the daemon already fetched', async () => {
  const h = awaitedHarness();
  const run = await execute(
    awaited.build(h.caps) as Workflow, {}, event('email:abc', emailEvent(['m1', 'm2'])), 'r1',
  );

  assert.equal(run.outcomes['tell-me'], 'ok');
  assert.deepEqual(h.calls, [], 'NO Google call -- the mail is already in hand');
  assert.match(h.notified[0]!.text, /2 new message\(s\)/);
  assert.match(h.notified[0]!.text, /jane@acme\.com - Re: proposal/);
  assert.match(h.notified[0]!.text, /Looks good\./);
});

test('awaited: the ACTION ITEMS come from the model, and the prompt carries the mail', async () => {
  // The live task asks for "the key asks or action items in the body". Until
  // 2026-09-11 this template reported the envelope and said in its header that it
  // could not read the body. It can now.
  const h = awaitedHarness();
  await execute(awaited.build(h.caps) as Workflow, {}, event('email:abc', emailEvent(['m1'])), 'r1');

  assert.equal(h.asked.length, 1, 'ONE call for the whole message set, not one per message');
  assert.match(h.asked[0]!, /Re: proposal/, 'the subject reached the model');
  assert.match(h.asked[0]!, /Looks good\./, 'and so did the snippet, which is the only body it has');

  const text = h.notified[0]!.text;
  assert.match(text, /ACTION ITEMS/);
  assert.match(text, /Send the revised proposal by Friday/);
});

test('awaited: a model that FAILS fails the run -- no heads-up with the asks missing', async () => {
  // Fail fast. A summary that silently lost the half the owner reads it for is
  // worse than no message, because nothing tells him it is incomplete.
  const h = harness({ llm: { ask: () => { throw new Error('provider 503'); } } });
  await assert.rejects(
    () => execute(awaited.build(h.caps) as Workflow, {}, event('email:abc', emailEvent(['m1'])), 'r1'),
    /provider 503/,
  );
  assert.deepEqual(h.notified, []);
});

test('awaited: one message id, one heads-up, across two runs', async () => {
  // The claim this example exists to make. `automation-event.js` derives the event
  // id from the message ids, so a re-poll that hands back the same mail produces
  // the same `Ctx.key` -- and the key, not the daemon's bookkeeping, is what stops
  // the second message.
  const h = awaitedHarness();
  await execute(awaited.build(h.caps) as Workflow, {}, event('email:abc', emailEvent(['m1'])), 'r1');
  await execute(awaited.build(h.caps) as Workflow, {}, event('email:abc', emailEvent(['m1'])), 'r2');

  assert.equal(h.notified.length, 1);
});

test('awaited: a DIFFERENT message still gets through', async () => {
  const h = awaitedHarness();
  await execute(awaited.build(h.caps) as Workflow, {}, event('email:abc', emailEvent(['m1'])), 'r1');
  await execute(awaited.build(h.caps) as Workflow, {}, event('email:def', emailEvent(['m2'])), 'r2');

  assert.equal(h.notified.length, 2, 'the key must not deduplicate genuinely new mail');
});

test('awaited: a scheduled fire is REFUSED, not reported as a quiet success', async () => {
  // A null payload means no email arrived. Carrying on would tell the owner about
  // a reply that does not exist.
  const h = harness();
  await assert.rejects(
    () => execute(awaited.build(h.caps) as Workflow, {}, event('schedule:task@2026-09-10'), 'r1'),
    /expects an email trigger event[\s\S]*no payload at all/,
  );
  assert.deepEqual(h.notified, []);
});

test('awaited: it CANNOT send mail, and the declaration is what proves it', () => {
  // It asks a model now, so `llm:pi` is on the list. `gmail-send` still is not,
  // which is the whole point: the declaration is what refuses it at the call site.
  assert.deepEqual([...(awaited.uses ?? [])], ['notify', 'llm:pi']);
});

test('brief: LAST 24H is arithmetic over the daily ledgers, THEN a digest of them', async () => {
  // Step 5 of `prompt-daily-briefing.md`, which was dropped entirely until the
  // file capability existed. The window CROSSES MIDNIGHT, so both days are read --
  // a 07:00 brief that took only today's file would report on seven hours.
  const now = new Date();
  const day = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const line = (task: string, status: string, cost: string, at: Date) =>
    `- **${task}** | ${status} | 10.0s | ${cost} | ${at.toISOString()}`;

  const h = briefHarness({
    files: {
      [`MEMORY/daily/${day(new Date(now.getTime() - 86400000))}.md`]:
        [line('A/one.md', 'Completed', '$0.10', new Date(now.getTime() - 3600000 * 20)),
         line('A/old.md', 'Failed', '$0.50', new Date(now.getTime() - 86400000 * 3))].join('\n'),
      [`MEMORY/daily/${day(now)}.md`]:
        ['# not a run line',
         line('B/two.md', 'Failed', '$0.25', new Date(now.getTime() - 3600000))].join('\n'),
    },
  });
  await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');

  const text = h.notified[0]!.text;
  assert.match(text, /LAST 24H/);
  assert.match(text, /2 task run\(s\), \$0\.35, 1 not completed/,
    'the 3-day-old row is outside the window and the prose line is not a run');
  assert.match(text, /B\/two\.md - Failed/, 'a failure is named, because that is what gets acted on');

  // The live task asks for a "3-6 bullet digest". The counted line stays ABOVE it:
  // arithmetic over a table cannot be wrong the way a generated summary can, so
  // the digest is added to it rather than substituted for it.
  assert.match(text, /One task failed overnight/);
  const digestPrompts = h.asked.filter((p) => p.includes('LAST 24 HOURS'));
  assert.equal(digestPrompts.length, 1);
  assert.match(digestPrompts[0]!, /B\/two\.md \| Failed/, 'the rows it summarises reached the model');
  assert.doesNotMatch(digestPrompts[0]!, /A\/old\.md/, 'and only the ones inside the window did');
});

test('brief: no runs means NO digest call -- there is nothing to summarise', async () => {
  const h = briefHarness();
  const run = await execute(brief.build(h.caps) as Workflow, {}, event('e1'), 'r1');
  assert.equal(run.outcomes['activity'], 'ok', 'an absent ledger is not an outage');
  assert.match(h.notified[0]!.text, /No task runs recorded in the last 24h\./);
  assert.deepEqual(h.asked.filter((p) => p.includes('LAST 24 HOURS')), []);
});

// ---------------------------------------------------------------------------
// queue-worker -- the file IS the ledger
// ---------------------------------------------------------------------------

const QUEUE = 'MEMORY/pinterest/pin-queue.md';
const queueFile = (items: string[]) =>
  ['# Queue', '', '## Queue', ...items, '', '## Log', '', 'How it works: prose that must survive.'].join('\n');

test('queue: takes exactly ONE item and flips exactly ONE box', async () => {
  const h = harness({ files: { [QUEUE]: queueFile(['- [ ] first', '- [ ] second']) } });
  await execute(queue.build(h.caps) as Workflow, {}, event('run-1'), 'r1');

  const after = h.files.get(QUEUE)!;
  assert.match(after, /- \[x\] first/);
  assert.match(after, /- \[ \] second/, 'the second item is untouched');
  assert.equal(h.notified.length, 1);
  assert.match(h.notified[0]!.text, /first \(1 left after this\)/);
});

test('queue: the SECOND run takes the NEXT item -- the checkbox is the whole memory', async () => {
  // The claim the file capability exists to make. Nothing is remembered in
  // `state`; the owner's own document is the cursor.
  const h = harness({ files: { [QUEUE]: queueFile(['- [ ] first', '- [ ] second']) } });
  await execute(queue.build(h.caps) as Workflow, {}, event('run-1'), 'r1');
  await execute(queue.build(h.caps) as Workflow, {}, event('run-2'), 'r2');

  const after = h.files.get(QUEUE)!;
  assert.match(after, /- \[x\] first/);
  assert.match(after, /- \[x\] second/);
  assert.deepEqual(h.notified.map((n) => n.text.replace(/ \(.*/, '')), ['[queue] first', '[queue] second']);
});

test('queue: a FAILED item stays unchecked so the next run retries it', async () => {
  // "If pin creation fails, leave the checkbox UNCHECKED" -- the rule most easily
  // lost in a rewrite, and the one that decides whether a queue drains or
  // silently eats items.
  const h = harness({ sent: false, files: { [QUEUE]: queueFile(['- [ ] first']) } });
  await execute(queue.build(h.caps) as Workflow, {}, event('run-1'), 'r1');

  const after = h.files.get(QUEUE)!;
  assert.match(after, /- \[ \] first/, 'still unchecked');
  assert.match(after, /FAILED "first": telegram-disabled/, 'and the Log says why');
});

test('queue: a drained queue STOPS and invents nothing', async () => {
  const h = harness({ files: { [QUEUE]: queueFile(['- [x] first']) } });
  const run = await execute(queue.build(h.caps) as Workflow, {}, event('run-1'), 'r1');

  assert.equal(run.outcomes['drained'], 'ok');
  assert.equal(run.outcomes['work'], 'blocked', 'there is no edge from drained to the work');
  assert.deepEqual(h.notified, []);
  assert.match(h.files.get(QUEUE)!, /queue complete, nothing to do/);
});

test('queue: the rest of the file survives a rewrite byte for byte', async () => {
  // "Never delete or reorder existing queue lines" -- the file is rewritten from
  // its own lines with ONE character changed and one entry inserted.
  const h = harness({ files: { [QUEUE]: queueFile(['- [ ] first', '- [ ] second']) } });
  await execute(queue.build(h.caps) as Workflow, {}, event('run-1'), 'r1');

  const after = h.files.get(QUEUE)!;
  assert.match(after, /How it works: prose that must survive\./);
  assert.match(after, /^# Queue$/m);
});

test('queue: a missing queue file is SEEDED and the run stops', async () => {
  const h = harness();
  await execute(queue.build(h.caps) as Workflow, {}, event('run-1'), 'r1');
  assert.match(h.files.get(QUEUE)!, /- \[ \] first item/);
  assert.deepEqual(h.notified, [], 'nothing to do on the run that created the file');
});

// ---------------------------------------------------------------------------
// ambient-watch -- the `act` outcome
// ---------------------------------------------------------------------------

const ambientGoogle = (subject: string) => (cmd: string) => {
  if (cmd === 'gmail-search') return { data: { messages: [{ id: 'm1', from: 'a@b.c', subject }] } };
  if (cmd === 'calendar-list') return { data: { events: [] } };
  throw new Error(`unexpected ${cmd}`);
};

/** Primed, with an empty hour -- the state in which the watch would speak. */
const PRIMED = { seen: [], notifiedAt: [], primed: true };

/**
 * A tick at 14:00 LOCAL, which is what these assertions need and why it is not
 * the shared `event()` helper: `QUIET_HOURS` is compared against `getHours()`, so
 * the fixture's 06:00Z is 02:00 here and every "it speaks" case would silently
 * become "it drafted, because it was the middle of the night".
 */
const tick = (id: string) => ({
  id,
  at: new Date(2026, 8, 10, 14, 0, 0).toISOString(),
  payload: null,
});

/** A watch whose model judges every signal the same way. */
const ambientHarness = (level: string, extra: Parameters<typeof harness>[0] = {}) =>
  harness({
    google: ambientGoogle('Invoice'),
    cursor: { ...PRIMED },
    llm: { choose: () => level },
    ...extra,
  });

test('ambient: a primed watch with a fresh signal the model calls NOTIFY speaks', async () => {
  const h = ambientHarness('notify');
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['speak'], 'ok');
  assert.equal(run.outcomes['draft'], 'blocked');
  assert.match(h.notified[0]!.text, /important mail: a@b\.c - Invoice/);
  assert.equal(h.chosen.length, 1, 'one judgement per fresh signal');
  assert.match(h.chosen[0]!.prompt, /important mail: a@b\.c - Invoice/, 'the signal reached the model');
});

test('ambient: the levels are offered QUIETEST FIRST and the prompt says to break ties that way', async () => {
  // "When unsure between two levels, pick the QUIETER one" -- the live task's own
  // rule. It is encoded as the ORDER of the closed set plus a sentence naming that
  // order, rather than as a post-hoc adjustment of whatever the model said, which
  // would be a second copy of the rule that could disagree with the first.
  const h = ambientHarness('ignore');
  await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.deepEqual([...h.chosen[0]!.choices], ['ignore', 'act', 'notify']);
  assert.match(h.chosen[0]!.prompt, /QUIETEST to LOUDEST/);
  assert.match(h.chosen[0]!.prompt, /unsure between two of them, choose the one listed EARLIER/);
});

test('ambient: a signal judged ACT is written down, never spoken', async () => {
  // The task's `act` outcome, now fired by judgement rather than by a gate: the
  // model found something real that can wait, so it becomes a silent draft.
  const h = ambientHarness('act');
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['draft'], 'ok');
  assert.equal(run.outcomes['speak'], 'blocked');
  assert.deepEqual(h.notified, [], 'act is silent by definition');
  const drafts = [...h.files.keys()].filter((k) => k.startsWith('TASKS/SELF/draft-ambient-'));
  assert.equal(drafts.length, 1);
  assert.match(h.files.get(drafts[0]!)!, /worth writing down, not worth interrupting/);
});

test('ambient: a signal judged IGNORE is dropped and never resurfaces', async () => {
  // The cut this migration restores. Before it, every fresh signal was worth the
  // same as every other and the watch interrupted on routine mail.
  const h = ambientHarness('ignore');
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['stay-quiet'], 'ok');
  assert.deepEqual(h.notified, []);
  assert.deepEqual([...h.files.keys()], [], 'routine mail does not become paperwork either');
  assert.deepEqual(h.cursor()['seen'], ['mail:m1'], 'but the cursor advances, so it is judged once');
});

test('ambient: a judgement that FAILS fails the run -- it does not quietly default to quiet', async () => {
  // The failure `choose` was built to prevent, one layer up. Swallowing the throw
  // and defaulting to silence would mean a watch that has stopped judging looks
  // exactly like a watch with nothing to say, forever.
  const h = ambientHarness('not-a-level');
  await assert.rejects(
    () => execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1'),
    /llm\.choose asked for one of \[ignore, act, notify\]/,
  );
  assert.deepEqual(h.notified, []);
  assert.deepEqual([...h.files.keys()], [], 'and nothing was filed on a judgement nobody made');
  assert.deepEqual(h.cursor()['seen'], [], 'the cursor did NOT advance, so the signal is judged again');
});

test('ambient: a signal the watch MAY NOT SPEAK about is DRAFTED, not dropped', async () => {
  // The `act` outcome, restored. The hourly cap forbids speaking; it does not
  // forbid drafting ("a Draft is silent"), so the signal survives as a task file
  // the owner can approve instead of vanishing.
  const h = ambientHarness('notify', {
    cursor: { seen: [], notifiedAt: [new Date().toISOString(), new Date().toISOString()], primed: true },
  });
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['draft'], 'ok');
  assert.equal(run.outcomes['speak'], 'blocked', 'the cap held');
  assert.deepEqual(h.notified, [], 'and it stayed silent');

  const drafts = [...h.files.keys()].filter((k) => k.startsWith('TASKS/SELF/draft-ambient-'));
  assert.equal(drafts.length, 1);
  const draft = h.files.get(drafts[0]!)!;
  assert.match(draft, /^Status: Draft$/m, 'inert until the owner flips one word');
  assert.doesNotMatch(draft, /^Schedule:/m, 'a draft that armed itself on a clock is not a draft');
  assert.match(draft, /already spoke 2 time\(s\) this hour/, 'and it says why it could not speak');
  assert.match(draft, /important mail: a@b\.c - Invoice/);
});

test('ambient: a dead channel falls back to DRAFTING rather than losing the signal', async () => {
  // The live task's step 4 fallback -- and NOT a rare path: a data root with no
  // channel configured takes it on every run.
  const h = ambientHarness('notify', { sent: false });
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['speak'], 'ok');
  const drafts = [...h.files.keys()].filter((k) => k.startsWith('TASKS/SELF/draft-ambient-'));
  assert.equal(drafts.length, 1, 'it tried to speak, could not, and wrote it down');
  assert.match(h.files.get(drafts[0]!)!, /notify unavailable: telegram-disabled/);
});

test('ambient: nothing new writes NO draft -- silence is still the common case', async () => {
  const h = harness({ google: ambientGoogle('Invoice'), cursor: { seen: ['mail:m1'], notifiedAt: [], primed: true } });
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['stay-quiet'], 'ok');
  assert.equal(run.outcomes['draft'], 'blocked');
  assert.deepEqual([...h.files.keys()], [], 'a watch that files paperwork about nothing is a watch you mute');
});

test('ambient: the FIRST run primes and writes nothing at all', async () => {
  const h = harness({ google: ambientGoogle('Invoice') });
  const run = await execute(ambient.build(h.caps) as Workflow, {}, tick('tick-1'), 'r1');

  assert.equal(run.outcomes['stay-quiet'], 'ok');
  assert.deepEqual(h.notified, []);
  assert.deepEqual([...h.files.keys()], [], 'no backlog fired, and no backlog filed');
  assert.equal(h.cursor()['primed'], true);
});
