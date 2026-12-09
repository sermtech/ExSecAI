/**
 * Preview run: reads real, writes captured.
 *
 * The load-bearing test in this file is the FAIL-CLOSED one. Every other
 * assertion here is about output; that one is the safety claim the whole feature
 * rests on, because an operator has been told a preview is a dry run. If an
 * unlisted command executed, the first they would know is a sent email.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import {
  PREVIEW_LLM_ANSWER,
  PREVIEW_READ_COMMANDS,
  createPreviewCapabilities,
  renderPreview,
} from '../scripts/supervisor/automation-preview.js';
import { createSink, llmAction, WRITES_DIR } from '../scripts/supervisor/automation-capabilities.js';
import { DEFAULT_LLM_BACKEND } from '../scripts/supervisor/automation-llm.js';

/**
 * The declared name of an llm call, BUILT FROM THE HOST'S OWN NAMER AND DEFAULT
 * rather than written out here. Pasting `llm:pi` in would be a third copy of a
 * rule that already lives in two files, and a preview whose declaration check
 * disagreed with the live one would show a run the real host refuses.
 */
const LLM_ACTION = llmAction(DEFAULT_LLM_BACKEND);

/**
 * A stand-in for `child_process.spawn` that records every command it is asked to
 * run and answers with valid JSON.
 *
 * Recording the ATTEMPT rather than the result is the point: a captured write
 * must never reach here at all, and the only way to assert "never reached" is to
 * watch the spawn itself.
 */
function recordingSpawn(spawned) {
  return (cmd, argv) => {
    spawned.push(argv[argv.indexOf('google_cli.py') + 1]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify({ data: { ok: true } }));
      child.emit('close', 0);
    });
    return child;
  };
}

/**
 * PREVIEW HAS TWO INDEPENDENT GATES and these tests exercise the second one, so
 * they declare whatever they are about to call:
 *
 *   1. DECLARATION -- is the command in the automation's `uses`?  (automation-plan)
 *   2. READ/WRITE  -- is it a read, or must it be captured?       (this file)
 *
 * A command must pass both. Leaving `declared` out here would make every test
 * measure gate 1 and never reach gate 2.
 */
const caps = (spawned, declared = ALL_DECLARED, extra = {}) =>
  createPreviewCapabilities({
    codeRoot: 'E:/code',
    account: 'someone@example.com',
    declared: new Set(declared),
    automationId: 'demo',
    spawnFn: recordingSpawn(spawned),
    ...extra,
  });

const ALL_DECLARED = [
  'google:calendar-list', 'google:gmail-send', 'google:gmail-nuke-everything', 'notify', 'state',
  LLM_ACTION,
];

test('a READ command is executed for real', async () => {
  const spawned = [];
  const { caps: c, journal } = caps(spawned);

  const out = await c.google('calendar-list', ['--account', 'x']);

  assert.deepEqual(spawned, ['calendar-list'], 'it really spawned');
  assert.deepEqual(out, { data: { ok: true } }, 'and returned what the CLI said');
  assert.equal(journal.reads.length, 1);
  assert.equal(journal.captured.length, 0);
});

test('a WRITE command is REFUSED, captured, and never spawned', async () => {
  const spawned = [];
  const { caps: c, journal } = caps(spawned);

  const out = await c.google('gmail-send', ['--to', 'someone@example.com', '--subject', 'hi']);

  assert.deepEqual(spawned, [], 'nothing was spawned -- no mail left the machine');
  assert.equal(out.preview, true, 'the body got a marked synthetic result');
  assert.equal(out.captured, 'gmail-send');
  assert.deepEqual(journal.captured, [
    { command: 'gmail-send', args: ['--to', 'someone@example.com', '--subject', 'hi'] },
  ]);
});

test('FAIL CLOSED: a command nobody has classified is treated as a WRITE', async () => {
  // THE SAFETY ARGUMENT. Listing reads and refusing the rest means a command
  // added to google-all tomorrow, or a typo, is captured rather than executed.
  // Listing WRITES instead would fail open: the new command would run against
  // the owner's real account during what the operator was told is a dry run.
  const spawned = [];
  const { caps: c, journal } = caps(spawned);

  await c.google('gmail-nuke-everything', []);
  await c.google('calendar-list', ['--account', 'x']);

  assert.deepEqual(spawned, ['calendar-list'], 'only the KNOWN read ran');
  assert.deepEqual(journal.captured.map((x) => x.command), ['gmail-nuke-everything']);
});

test('every command in the read allowlist is a read, by name', () => {
  // A cheap guard on the list itself: nothing whose name announces a mutation
  // may sit in it. This would have caught a careless paste of the full command
  // list from SKILL.md, which is how the allowlist was built.
  const mutating = /^(.*-)?(send|create|delete|update|write|append|clear|insert|replace|share|draft|complete)$/;
  const offenders = [...PREVIEW_READ_COMMANDS].filter((c) => mutating.test(c));
  assert.deepEqual(offenders, [], 'these look like writes but are on the read allowlist');
});

test('preview refuses an UNDECLARED command before it ever classifies it', async () => {
  // Gate 1. A preview that allowed a command the live run refuses would show the
  // operator a run that cannot happen -- the opposite of what a dry run is for.
  const spawned = [];
  const { caps: c, journal } = caps(spawned, ['google:calendar-list']);

  await assert.rejects(() => c.google('gmail-send', []), /does not declare/);
  assert.deepEqual(spawned, [], 'nothing spawned');
  assert.deepEqual(journal.captured, [], 'and it was not recorded as a capture either');
});

test('the sink captures and writes NOTHING, so a preview cannot burn a real key', async (t) => {
  // `createSink`'s exclusive create IS the at-most-once guarantee. If a preview
  // wrote the key, the first LIVE run would find it taken and silently skip the
  // write -- the dry run would have consumed the real one's only chance.
  //
  // ASSERTED AGAINST THE REAL SINK, not against the journal. An earlier version
  // checked only that the journal recorded the write, which is true whether or
  // not a file was also created -- it could not tell the two apart.
  //
  // THE GUARANTEE IS STRUCTURAL, and worth naming as such: the preview sink is
  // never handed a `writesDir`, so it has nothing to write to. That is stronger
  // than a guard, and it is also why no mutation of this file can make this test
  // fail -- there is no check here to break. What this test does prove is the
  // CONSEQUENCE the operator cares about: after a preview, the key is still free.
  const writesDir = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'preview-sink-')), WRITES_DIR,
  );
  t.after(() => fs.rmSync(path.dirname(writesDir), { recursive: true, force: true }));

  const KEY = 'morning-readiness|evt-1|summary';
  const { caps: c, journal } = caps([]);

  await c.sink(KEY, 'the summary');
  assert.deepEqual(journal.writes, [{ key: KEY, summary: 'the summary' }], 'the preview recorded it');
  assert.equal(fs.existsSync(writesDir), false, 'and created no directory at all');

  // The key is still FREE: a real run afterwards performs its write.
  await createSink({ writesDir })(KEY, 'the real summary');
  const files = fs.readdirSync(writesDir);
  assert.equal(files.length, 1, 'the live run wrote');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(writesDir, files[0]), 'utf8')).summary,
    'the real summary',
    'the preview had not consumed the key',
  );
});

test('the sink still refuses a write with no key', async () => {
  const { caps: c } = caps([]);
  await assert.rejects(() => c.sink('', 'summary'), /needs an idempotency key/);
});

test('notify is CAPTURED: nothing reaches the owner, and the key stays free', async (t) => {
  // The same argument as the sink, with a higher price for getting it wrong: a
  // preview that spent a notify key would silence the first real run, and the
  // owner would never learn that the message he was owed was swallowed by a dry
  // run he was told was safe.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-notify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { caps: c, journal } = caps([]);
  const result = await c.notify('k1', 'the canary is dead');

  assert.equal(result.sent, false, 'a body branching on `sent` sees the truth: nothing was sent');
  assert.equal(result.preview, true, 'and it is MARKED, not a plausible-looking blank');
  assert.deepEqual(journal.notifies, [{ key: 'k1', text: 'the canary is dead' }]);
  assert.deepEqual(fs.readdirSync(dir), [], 'no key record was created anywhere');
});

test('notify in preview still refuses a call with no key', async () => {
  const { caps: c } = caps([]);
  await assert.rejects(() => c.notify('', 'x'), /needs an idempotency key/);
});

test('state.read is REAL and state.write is captured', async (t) => {
  // Read real, write captured -- the same rule the google allowlist applies. A
  // preview that could not read the cursor would take the FIRST-RUN branch every
  // time, which is the one branch a live automation almost never takes.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'automation-state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ cursor: 18, seen: ['a'] }));

  const { caps: c, journal } = caps([], ALL_DECLARED, { stateFile });

  assert.deepEqual(await c.state.read(), { cursor: 18, seen: ['a'] }, 'the real cursor');
  await c.state.write({ cursor: 19 });

  assert.deepEqual(journal.stateWrites, [{ cursor: 19 }]);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(stateFile, 'utf8')), { cursor: 18, seen: ['a'] },
    'the cursor on disk did NOT advance -- a second preview shows the same run',
  );
});

test('with no --state, the read answers empty rather than guessing a file', async () => {
  const { caps: c } = caps([], ALL_DECLARED);
  assert.deepEqual(await c.state.read(), {});
});

test('the render names a captured SEND separately from a sink write', () => {
  const out = renderPreview({
    definition: { id: 'canary', label: 'Canary' },
    run: { outcomes: { alert: 'ok' }, executed: ['alert'], routedFailures: {} },
    journal: {
      reads: [], captured: [], writes: [],
      notifies: [{ key: 'canary|e|alert', text: 'auth is broken' }],
      stateWrites: [{ consecutiveFailures: 1 }],
      stateRead: { consecutiveFailures: 0 },
    },
    event: { id: 'e' },
    nodeOrder: ['alert'],
    ms: 5,
  });

  assert.match(out, /STATE READ {8}\{"consecutiveFailures":0\}/);
  assert.match(out, /WRITES CAPTURED {3}2 {2}-- none performed/);
  assert.match(out, /would SEND {2}canary\|e\|alert/);
  assert.match(out, /auth is broken/);
  assert.match(out, /would set state {2}\{"consecutiveFailures":1\}/);
});

test('the render shows which branch was taken and which the executor blocked', () => {
  // The whole reason preview exists: choosing code gave up the definition-time
  // graph, and this is the payback -- a shape that says which way the real data
  // went, which a static graph cannot.
  const out = renderPreview({
    definition: { id: 'morning-readiness', label: 'Morning readiness' },
    run: {
      outcomes: {
        wake: 'ok', auth: 'ok', 'account-usable': 'ok',
        agenda: 'ok', 'reauth-needed': 'blocked', 'agenda-unavailable': 'blocked', summary: 'ok',
      },
      executed: ['wake', 'auth', 'account-usable', 'agenda', 'summary'],
      routedFailures: {},
    },
    journal: {
      reads: [{ command: 'auth-status', args: [], ms: 12 }],
      captured: [],
      writes: [{ key: 'morning-readiness|preview:x|summary', summary: 'account ok' }],
    },
    event: { id: 'preview:x' },
    nodeOrder: ['wake', 'auth', 'account-usable', 'agenda', 'agenda-unavailable', 'reauth-needed', 'summary'],
    ms: 1500,
  });

  assert.match(out, /\* agenda\s+ok/, 'the taken branch is marked as run');
  assert.match(out, / {2}reauth-needed\s+blocked\s+not taken/, 'and the untaken one says so');
  assert.match(out, /WRITES CAPTURED {3}1 {2}-- none performed/);
  assert.match(out, /would write morning-readiness\|preview:x\|summary/);
  assert.doesNotMatch(out, /NOTE {2}A captured call/, 'no captured CALL, so no synthetic-result caveat');
});

test('the render says out loud what a captured call makes unprovable', () => {
  const out = renderPreview({
    definition: { id: 'a', label: 'A' },
    run: { outcomes: { send: 'ok' }, executed: ['send'], routedFailures: {} },
    journal: { reads: [], captured: [{ command: 'gmail-send', args: [] }], writes: [] },
    event: { id: 'preview:y' },
    nodeOrder: ['send'],
    ms: 10,
  });

  assert.match(out, /would call {2}gmail-send/);
  assert.match(out, /does not prove a write path works/);
});

test('an AGENT is captured by default -- a preview starts no session unless --agents opts in', async () => {
  // Unlike google, there is no read half of an agent session to perform. It costs
  // money on its first turn and, at the `full` tier, can write to a real working
  // directory -- so a dry run that started one would be exactly the thing an
  // operator was promised it was not.
  const { caps: c, journal } = caps([], [...ALL_DECLARED, 'agent:claude-code']);

  const out = await c.agent(
    { harness: 'claude-code', access: 'full', cwd: 'E:/PROJECTS/thing', model: 'sonnet' },
    'Rewrite the module',
  );

  assert.equal(out.preview, true, 'marked, not a plausible-looking empty answer');
  assert.equal(out.costUsd, 0);
  assert.deepEqual(journal.agents, [{
    harness: 'claude-code', access: 'full', cwd: 'E:/PROJECTS/thing',
    model: 'sonnet', prompt: 'Rewrite the module',
  }]);
});

test('preview refuses an UNDECLARED harness before it captures anything', async () => {
  const { caps: c, journal } = caps([], ['agent:pi']);
  await assert.rejects(
    () => c.agent({ harness: 'claude-code', access: 'read-only' }, 'x'),
    /performed "agent:claude-code", which it does not declare/,
  );
  assert.deepEqual(journal.agents, [], 'and it was not recorded as a capture either');
});

test('the render names a captured agent session and what it makes unprovable', () => {
  const out = renderPreview({
    definition: { id: 'ag', label: 'Ag' },
    run: { outcomes: { review: 'ok' }, executed: ['review'], routedFailures: {} },
    journal: {
      reads: [], captured: [], writes: [], notifies: [], stateWrites: [],
      agents: [{ harness: 'claude-code', access: 'full', cwd: 'E:/PROJECTS/thing', prompt: 'Review it' }],
    },
    event: { id: 'e' },
    nodeOrder: ['review'],
    ms: 5,
  });

  assert.match(out, /WRITES CAPTURED {3}1 {2}-- none performed/);
  assert.match(out, /would RUN AGENT {2}claude-code \(full\) in E:\/PROJECTS\/thing/);
  assert.match(out, /Review it/);
  assert.match(out, /An AGENT is captured unless --agents is given/);
});

test('with agentImpl (--agents) a session RUNS for real, is journaled apart from captures, and the render says so', async () => {
  const sessions = [];
  const agentImpl = async (spec, prompt) => {
    sessions.push({ spec, prompt });
    return { text: 'done', costUsd: 0.0123, turns: 3 };
  };
  const { caps: c, journal } = caps([], [...ALL_DECLARED, 'agent:pi'], { agentImpl });

  const out = await c.agent({ harness: 'pi', access: 'full', cwd: null, model: null }, 'Build the page');

  assert.deepEqual(out, { text: 'done', costUsd: 0.0123, turns: 3 }, 'the real result comes back, not a marked stub');
  assert.equal(sessions.length, 1, 'the runner was reached');
  assert.deepEqual(journal.agents, [], 'a real session is NOT a capture');
  assert.equal(journal.agentRuns.length, 1);
  assert.equal(journal.agentRuns[0].costUsd, 0.0123);

  const text = renderPreview({
    definition: { id: 'ag', label: 'Ag' },
    run: { outcomes: { build: 'ok' }, executed: ['build'], routedFailures: {} },
    journal, event: { id: 'e' }, nodeOrder: ['build'], ms: 5,
  });
  assert.match(text, /AGENT SESSIONS {3}1 {2}-- REAL \(--agents\): cost \$0\.0123/);
  assert.match(text, /ran AGENT {2}pi \(full\)/);
  assert.match(text, /WARNING: 1 session\(s\) ran with FULL ACCESS/);
  assert.doesNotMatch(text, /would RUN AGENT/, 'nothing was captured');
});

test('agentImpl still answers to the declaration: an undeclared harness is refused BEFORE the runner is reached', async () => {
  let reached = false;
  const agentImpl = async () => { reached = true; return { text: '', costUsd: 0, turns: 0 }; };
  const { caps: c, journal } = caps([], ['agent:pi'], { agentImpl });
  await assert.rejects(
    () => c.agent({ harness: 'claude-code', access: 'read-only' }, 'x'),
    /performed "agent:claude-code", which it does not declare/,
  );
  assert.equal(reached, false);
  assert.deepEqual(journal.agentRuns, []);
});

// ---------------------------------------------------------------------------
// llm -- captured for the same recorded money reason as `agent`, with an opt-in
// ---------------------------------------------------------------------------

test('a MODEL CALL is CAPTURED by default, and the body gets a MARKED answer', async () => {
  // The same argument `agent` settled: a preview is meant to be free and
  // harmless, and a model call costs real money on its first turn. There is no
  // read half of it to perform, so the read/write split does not apply.
  const { caps: c, journal } = caps([]);

  const answer = await c.llm.ask('summarise these twenty emails', { model: 'anthropic/x' });

  assert.equal(answer, PREVIEW_LLM_ANSWER, 'marked, not a plausible-looking blank');
  assert.deepEqual(journal.llmCalls, [{
    kind: 'ask',
    prompt: 'summarise these twenty emails',
    choices: null,
    model: 'anthropic/x',
    real: false,
    answer: PREVIEW_LLM_ANSWER,
  }]);
});

test('a captured CHOOSE takes the FIRST port -- which is why this is worse than a captured write', async () => {
  // `choose` exists because a branch body picks a graph edge from the answer. A
  // captured one therefore DECIDES THE BRANCH, so the shape a preview renders is
  // not the shape a live run would take. It must be marked, and the render must
  // say so out loud rather than let an operator read the run as real.
  const { caps: c, journal } = caps([]);

  const out = await c.llm.choose('wake him?', ['stay-quiet', 'wake']);

  assert.equal(out.choice, 'stay-quiet', 'the first port -- never a parse of an answer nobody gave');
  assert.equal(out.preview, true, 'a body branching on it can see that nothing was asked');
  assert.match(out.why, /captured/);
  assert.equal(journal.llmCalls[0].kind, 'choose');
  assert.deepEqual(journal.llmCalls[0].choices, ['stay-quiet', 'wake']);
  assert.equal(journal.llmCalls[0].real, false);
});

test('--llm runs the model FOR REAL, through the backend it is handed', async () => {
  // A FAKE, never a real model call: the flag's whole job is to swap in the real
  // backend, so proving the swap happens is exactly what a fake proves. A test
  // that called a model would cost money on every run of the suite.
  const asked = [];
  const llmImpl = {
    ask: async (prompt, opts) => { asked.push(['ask', prompt, opts ?? null]); return 'the real answer'; },
    choose: async (prompt, choices) => {
      asked.push(['choose', prompt, choices]);
      return { choice: choices[1], why: 'the model said so' };
    },
  };
  const { caps: c, journal } = caps([], ALL_DECLARED, { llmImpl });

  assert.equal(await c.llm.ask('hello'), 'the real answer', 'the body sees the model, not a marker');
  assert.deepEqual(await c.llm.choose('pick', ['a', 'b']), { choice: 'b', why: 'the model said so' });

  assert.deepEqual(asked.map((a) => a[0]), ['ask', 'choose'], 'both reached the backend');
  assert.deepEqual(journal.llmCalls.map((l) => l.real), [true, true]);
  assert.deepEqual(journal.llmCalls.map((l) => l.answer), ['the real answer', 'b']);
});

test('preview refuses an UNDECLARED llm backend before it captures anything', async () => {
  // Gate 1 again, and it must hold for the newest capability exactly as it holds
  // for the oldest -- otherwise the plan's WILL NOT block is true of some
  // capabilities and not others, which is worse than being true of none.
  const { caps: c, journal } = caps([], ['notify']);

  await assert.rejects(() => c.llm.ask('x'), /which it does not declare/);
  await assert.rejects(() => c.llm.choose('x', ['a']), /which it does not declare/);
  assert.deepEqual(journal.llmCalls, [], 'and neither was recorded as a capture either');
});

test('an UNDECLARED llm backend is refused even when the model would have been REAL', async () => {
  const reached = [];
  const llmImpl = { ask: async () => { reached.push('ask'); return 'x'; }, choose: async () => ({}) };
  const { caps: c } = caps([], ['notify'], { llmImpl });

  await assert.rejects(() => c.llm.ask('x'), /which it does not declare/);
  assert.deepEqual(reached, [], 'nothing reached the backend, so nothing was spent');
});

test('the render names captured MODEL CALLS and says which branch they made meaningless', () => {
  const out = renderPreview({
    definition: { id: 'aw', label: 'AW' },
    run: { outcomes: { judge: 'ok' }, executed: ['judge'], routedFailures: {} },
    journal: {
      reads: [], captured: [], writes: [],
      llmCalls: [{
        kind: 'choose', prompt: 'wake him?', choices: ['stay-quiet', 'wake'],
        model: null, real: false, answer: 'stay-quiet',
      }],
    },
    event: { id: 'e' },
    nodeOrder: ['judge'],
    ms: 4,
  });

  assert.match(out, /MODEL CALLS {7}1 {2}-- CAPTURED/, 'and it says WHICH MODE RAN');
  assert.match(out, /--llm/, 'naming the flag that runs them for real');
  assert.match(out, /WRITES CAPTURED {3}1 {2}-- none performed/, 'a captured call is counted as one');
  assert.match(out, /would ASK MODEL {2}choose {2}\(stay-quiet \| wake\)/);
  assert.match(out, /wake him\?/);
  assert.match(out, /not the branch a live run would take/);
});

test('the render states the model calls were REAL when --llm ran them', () => {
  const out = renderPreview({
    definition: { id: 'aw', label: 'AW' },
    run: { outcomes: { judge: 'ok' }, executed: ['judge'], routedFailures: {} },
    journal: {
      reads: [], captured: [], writes: [],
      llmCalls: [{
        kind: 'ask', prompt: 'summarise it', choices: null,
        model: 'anthropic/x', real: true, answer: 'a short summary',
      }],
    },
    event: { id: 'e' },
    nodeOrder: ['judge'],
    ms: 4,
  });

  assert.match(out, /MODEL CALLS {7}1 {2}-- REAL/);
  assert.match(out, /WRITES CAPTURED {3}0/, 'a real call is not a captured write');
  assert.match(out, /asked MODEL {2}ask/);
  assert.match(out, /a short summary/, 'the answer the branch actually keyed on');
  assert.doesNotMatch(out, /not the branch a live run would take/, 'this IS the branch a live run takes');
});

test('the render shows a MULTI-LINE model answer whole, and says when it cut one', () => {
  // The answer is the thing `--llm` exists to show. It rendered only the first
  // line until 2026-09-11, so the four action items `awaited-reply` actually
  // extracted were visible nowhere in this block -- only inside the captured
  // write further down, which is the opposite of what a preview is for. Found by
  // running the real thing against a real provider, not by a unit test.
  const four = '- Send the certificate\n- Confirm the 14th\n- Remit Invoice 4471\n- Share a date';
  const short = renderPreview({
    definition: { id: 'aw', label: 'AW' },
    run: { outcomes: { asks: 'ok' }, executed: ['asks'], routedFailures: {} },
    journal: {
      reads: [], captured: [], writes: [],
      llmCalls: [{ kind: 'ask', prompt: 'p', choices: null, model: null, real: true, answer: four }],
    },
    event: { id: 'e' }, nodeOrder: ['asks'], ms: 1,
  });
  for (const item of ['Send the certificate', 'Confirm the 14th', 'Remit Invoice 4471', 'Share a date']) {
    assert.match(short, new RegExp(item), `the answer line "${item}" is shown`);
  }
  assert.ok(!/more line\(s\)/.test(short), 'a short answer is not reported as truncated');

  // A model that ignores its bounds must not flood the terminal, and the cut is
  // ANNOUNCED -- a silently shortened answer would be the same defect again.
  const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
  const cut = renderPreview({
    definition: { id: 'aw', label: 'AW' },
    run: { outcomes: { asks: 'ok' }, executed: ['asks'], routedFailures: {} },
    journal: {
      reads: [], captured: [], writes: [],
      llmCalls: [{ kind: 'ask', prompt: 'p', choices: null, model: null, real: true, answer: long }],
    },
    event: { id: 'e' }, nodeOrder: ['asks'], ms: 1,
  });
  assert.match(cut, /line 19/, 'it shows up to the cap');
  assert.ok(!/line 25/.test(cut), 'and stops there');
  assert.match(cut, /\.\.\. 20 more line\(s\)/, 'and SAYS how much it did not show');
});

// ---------------------------------------------------------------------------
// The journal carries WHICH NODE made each call, and is written beside the record
// ---------------------------------------------------------------------------

test('every journal entry is tagged with the node that was running when it was made', async () => {
  const { runInNode } = await import('../scripts/automation/src/run/node-context.ts');
  const { caps: c, journal } = caps([], [...ALL_DECLARED, 'agent:pi']);
  await runInNode('ask_node', () => c.llm.ask('P1'));
  await runInNode('decide_node', () => c.llm.choose('P2', ['x', 'y']));
  await runInNode('phase/agent_node', () => c.agent({ harness: 'pi', access: 'read-only' }, 'P3'));
  await runInNode('note_node', () => c.notify('k', 'hi'));
  await c.llm.ask('outside');

  assert.deepEqual(journal.llmCalls.map((l) => [l.prompt, l.node ?? null]),
    [['P1', 'ask_node'], ['P2', 'decide_node'], ['outside', null]]);
  assert.deepEqual(journal.agents.map((a) => [a.prompt, a.node]), [['P3', 'phase/agent_node']]);
  assert.equal(journal.notifies[0].node, 'note_node');
});

test('a REAL agent run is tagged too', async () => {
  const { runInNode } = await import('../scripts/automation/src/run/node-context.ts');
  const { caps: c, journal } = caps([], [...ALL_DECLARED, 'agent:pi'], { agentImpl: async () => ({ text: 'ok', costUsd: 0, turns: 1 }) });
  await runInNode('a1', () => c.agent({ harness: 'pi', access: 'read-only' }, 'PROMPT'));
  assert.deepEqual(journal.agentRuns.map((a) => [a.prompt, a.node]), [['PROMPT', 'a1']]);
});

test('writePreviewJournal puts journal.json in the record dir, long strings cut with a visible marker', async () => {
  const { writePreviewJournal, PREVIEW_JOURNAL_FILE } = await import('../scripts/supervisor/automation-preview.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-journal-'));
  try {
    const { caps: c, journal } = caps([]);
    const { runInNode } = await import('../scripts/automation/src/run/node-context.ts');
    await runInNode('n', () => c.llm.ask('X'.repeat(9000)));
    writePreviewJournal(dir, 'preview-1', journal);
    const written = JSON.parse(fs.readFileSync(path.join(dir, PREVIEW_JOURNAL_FILE), 'utf8'));
    assert.equal(PREVIEW_JOURNAL_FILE, 'journal.json');
    assert.equal(written.runId, 'preview-1');
    assert.equal(written.journal.llmCalls[0].node, 'n');
    assert.match(written.journal.llmCalls[0].prompt, /\[truncated \d+ chars\]$/);
    assert.ok(written.journal.llmCalls[0].prompt.length < 9000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
