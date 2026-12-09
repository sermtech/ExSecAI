/**
 * The PLAN: what an automation will do, before it is armed.
 *
 * The load-bearing tests here are the ENFORCEMENT ones. A plan is only worth
 * approving if the runtime holds the automation to it -- otherwise it is a
 * description, and a description drifts. The design reached that guarantee by
 * AST-parsing every call site; this repo has no TypeScript parser to do that
 * with, so it is reached from the other side: declare `uses`, and refuse
 * anything outside it at the call site.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildPlan, planningCapabilities, renderPlan } from '../scripts/supervisor/automation-plan.js';
import { enforceDeclaredActions, googleAction } from '../scripts/supervisor/automation-capabilities.js';
import { declaredActions, defineAutomation, makeAgent } from '../scripts/automation/src/graph/define.ts';
import { branch, merge, step, trigger, workflow } from '../scripts/automation/src/graph/authoring.ts';

const demo = defineAutomation({
  id: 'demo',
  label: 'Demo',
  uses: ['google:calendar-list', 'google:gmail-send'],
  build({ google, sink }) {
    return workflow('demo', 'Demo', [
      trigger('fired'),
      step('look', { after: ['fired'], onError: 'degraded' }, async () => google('calendar-list', [])),
      step('degraded', {}, async () => ({ kind: 'degraded' })),
      branch('decide', { after: ['look'], outputs: ['yes', 'no'] }, async () => 0),
      step('tell', { after: [{ from: 'decide', port: 0 }] }, async (ctx) => {
        await sink(ctx.key('tell'), 'x');
        return google('gmail-send', []);
      }),
      merge('done', { after: ['tell', 'degraded'] }, async () => 'done'),
    ]);
  },
});

const planOf = (definition) => buildPlan({
  definition,
  workflow: definition.build(planningCapabilities({ account: 'a@b.c' })),
  file: 'E:/data/AUTOMATIONS/demo.ts',
});

// ---------------------------------------------------------------------------
// The guarantee
// ---------------------------------------------------------------------------

const googleFor = (definition, reached = []) => enforceDeclaredActions(
  async (c) => { reached.push(c); return {}; },
  declaredActions(definition),
  definition.id,
  googleAction,
);

test('an UNDECLARED command is refused at the call site, naming what to add', async () => {
  // This is what makes the plan a contract rather than a comment. An automation
  // that grows a call and does not declare it fails on that call -- it does not
  // quietly do something the approved plan never mentioned.
  const reached = [];
  const google = googleFor(demo, reached);

  await google('calendar-list', []);
  await assert.rejects(
    () => google('drive-share', ['--file', 'x']),
    /performed "google:drive-share", which it does not declare[\s\S]*google:calendar-list, google:gmail-send/,
  );
  assert.deepEqual(reached, ['calendar-list'], 'the undeclared command never reached the CLI');
});

test('FAIL CLOSED: declaring nothing permits nothing', async () => {
  const bare = defineAutomation({ id: 'bare', label: 'Bare', build: () => null });
  await assert.rejects(() => googleFor(bare)('auth-status', []), /declared: \(none\)/);
});

test('EVERY namespace is enforced, not just google', async () => {
  // The reason `uses` is namespaced at all: one list, one rule -- declare every
  // outward action. A capability whose entry is missing must refuse exactly the
  // way an undeclared google command does, or the plan's "WILL NOT" block is
  // only true of one capability.
  const readsOnly = defineAutomation({
    id: 'reads', label: 'Reads', uses: ['google:auth-status'], build: () => null,
  });
  const declared = declaredActions(readsOnly);
  const sent = [];

  const notify = enforceDeclaredActions(async (k, t) => { sent.push([k, t]); }, declared, 'reads', () => 'notify');
  await assert.rejects(() => notify('k', 'hello'), /performed "notify", which it does not declare/);
  assert.deepEqual(sent, [], 'nothing left the machine');

  const stateWrite = enforceDeclaredActions(async () => {}, declared, 'reads', () => 'state');
  await assert.rejects(() => stateWrite({}), /performed "state", which it does not declare/);
});

test('a malformed `uses` is refused when the module is defined', () => {
  assert.throws(
    () => defineAutomation({ id: 'x', label: 'X', uses: 'google:calendar-list', build: () => null }),
    /malformed "uses"/,
  );
  assert.throws(
    () => defineAutomation({ id: 'x', label: 'X', uses: ['notify', ''], build: () => null }),
    /malformed "uses"/,
  );
});

test('a TYPO in a namespace is refused at define time, not at the call site', () => {
  // A bare `calendar-list` or a misspelt `googl:` would otherwise define cleanly,
  // declare nothing any capability recognises, and appear on the approved plan as
  // an action the runtime does not enforce.
  assert.throws(
    () => defineAutomation({ id: 'x', label: 'X', uses: ['calendar-list'], build: () => null }),
    /"calendar-list" names no capability/,
  );
  assert.throws(
    () => defineAutomation({ id: 'x', label: 'X', uses: ['googl:calendar-list'], build: () => null }),
    /names capability "googl", which does not take a namespaced action/,
  );
  assert.throws(
    () => defineAutomation({ id: 'x', label: 'X', uses: ['google:'], build: () => null }),
    /names no action after the colon/,
  );
  assert.throws(
    () => defineAutomation({ id: 'x', label: 'X', uses: ['notify:everyone'], build: () => null }),
    /does not take a namespaced action/,
  );
});

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

test('planning runs NO step body, and a build that tries to act fails loudly', () => {
  // `build` is contracted to wire the graph and nothing else. A plan that
  // triggered a real capability would be acting during what the operator was
  // told is a read-only inspection.
  const caps = planningCapabilities({ account: 'a@b.c' });
  assert.throws(() => caps.google('calendar-list', []), /while its PLAN was being built/);
  assert.throws(() => caps.sink('k', 'v'), /while its PLAN was being built/);
  assert.throws(() => caps.notify('k', 'v'), /while its PLAN was being built/);
  assert.throws(() => caps.state.read(), /while its PLAN was being built/);
  assert.throws(() => caps.state.write({}), /while its PLAN was being built/);
});

test('the plan splits declared commands into reads and WRITES', () => {
  const plan = planOf(demo);
  assert.deepEqual(plan.reads, ['calendar-list']);
  assert.deepEqual(plan.writes, ['gmail-send'], 'a write is called out separately');
  assert.equal(plan.sends, false, 'it declares no notify');
  assert.equal(plan.remembers, false, 'and no state');
});

test('the plan names a SEND and a cursor as their own kinds of act', () => {
  // Folding `notify` into `writes` would render it as "WRITE google-all notify",
  // which is wrong twice: it is not google, and a message to a person is not the
  // same kind of act as a mutated spreadsheet.
  const chatty = defineAutomation({
    id: 'chatty', label: 'Chatty', uses: ['notify', 'state'],
    build: () => workflow('chatty', 'Chatty', [trigger('t'), step('s', { after: ['t'] }, async () => 1)]),
  });
  const plan = planOf(chatty);
  assert.equal(plan.sends, true);
  assert.equal(plan.remembers, true);

  const out = renderPlan(plan);
  assert.match(out, /SEND {3}a Telegram message to you, at most once per Ctx\.key/);
  assert.match(out, /state {2}remembers across runs/);
  assert.doesNotMatch(out, /it does not declare notify/, 'it does declare it');
});

test('an automation that cannot message you says so in the WILL NOT block', () => {
  // The absence of a capability is the thing an approver most wants stated, and
  // the thing a rendered list of what IS declared cannot say.
  assert.match(renderPlan(planOf(demo)), /message you: it does not declare notify/);
});

test('the plan derives the shape from the graph, error edges included', () => {
  const plan = planOf(demo);
  assert.deepEqual(plan.triggers, ['fired']);

  const byId = Object.fromEntries(plan.steps.map((s) => [s.id, s]));
  assert.equal(byId['look'].canFail, true, 'it declares an error edge');
  assert.deepEqual(byId['degraded'].from, ['look (on failure)'], 'reached only when look fails');
  assert.deepEqual(byId['decide'].outputs, ['yes', 'no'], 'both branch ports, not just the taken one');
  assert.deepEqual(byId['done'].from, ['tell', 'degraded'], 'the fan-in');
});

test('the render names the write, and says the list cannot drift', () => {
  const out = renderPlan(planOf(demo));
  assert.match(out, /WRITE {2}google-all gmail-send/);
  assert.match(out, /cannot drift from what the code does/);
  assert.doesNotMatch(out, /every command it declares is a read/, 'not true of this one');
});

test('an automation that only reads says so in the WILL NOT block', () => {
  const readOnly = defineAutomation({
    id: 'ro', label: 'RO', uses: ['google:auth-status'],
    build: () => workflow('ro', 'RO', [trigger('t'), step('s', { after: ['t'] }, async () => 1)]),
  });
  const out = renderPlan(planOf(readOnly));
  assert.match(out, /change anything in Google: every command it declares is a read/);
});

// ---------------------------------------------------------------------------
// file:read and file:write -- two permissions, and a bound the plan can state
// ---------------------------------------------------------------------------

const withFile = (uses) => defineAutomation({
  id: 'fa', label: 'FA', uses,
  build: () => workflow('fa', 'FA', [trigger('t'), step('s', { after: ['t'] }, async () => 1)]),
});

test('the plan splits file access into a read and a WRITE', () => {
  const plan = planOf(withFile(['file:read', 'file:write']));
  assert.equal(plan.readsFiles, true);
  assert.equal(plan.writesFiles, true);

  const out = renderPlan(plan);
  assert.match(out, /read {3}ANY FILE under your data root/);
  assert.match(out, /WRITE {2}ANY FILE under your data root/);
});

test('the plan says the ROOT is the bound and the FILENAME is not', () => {
  // Coarser than `google:calendar-list` on purpose. A path is computed inside a
  // step body from data the plan has not seen, so naming a directory here would
  // be a guess dressed as a guarantee -- a control that exists and is wrong.
  const out = renderPlan(planOf(withFile(['file:read', 'file:write'])));
  assert.match(out, /it chooses the path at run time/);
  assert.match(out, /leave your data root: an absolute path is refused/);
});

test('READ WITHOUT WRITE is statable, and the WILL NOT block says which', () => {
  // The whole reason `file` is namespaced. If read and write were one permission
  // this line could not exist.
  const out = renderPlan(planOf(withFile(['file:read'])));
  assert.match(out, /read {3}ANY FILE under your data root/);
  assert.doesNotMatch(out, /WRITE {2}ANY FILE/);
  assert.match(out, /change any file: it declares file:read only, so it can look and not touch/);
});

test('WRITE WITHOUT READ is statable too -- the case ambient-watch actually has', () => {
  // The easiest of the four combinations to leave out, and the one a real
  // template has: it may create a draft task and may not open any of the owner's
  // files. An approver can only learn that from a line that says it.
  const out = renderPlan(planOf(withFile(['file:write'])));
  assert.match(out, /WRITE {2}ANY FILE under your data root/);
  assert.doesNotMatch(out, /read {3}ANY FILE under your data root/);
  assert.match(out, /read any file: it declares file:write only, so it can create and not look/);
});

test('an automation with NO file action says that, not "it only reads"', () => {
  // The same three-way split as Google, and for the same reason: "it can look and
  // not touch" is false of an automation that cannot look either.
  const out = renderPlan(planOf(withFile(['notify'])));
  assert.match(out, /open any file: it declares no file action, so it can neither read nor write one/);
  assert.doesNotMatch(out, /can look and not touch/);
  assert.doesNotMatch(out, /ANY FILE under your data root/);
});

test('a file:<action> the capability does not offer is refused at DEFINE time', () => {
  // `file`'s action set is CLOSED and two words long, unlike a google command.
  // Leaving it open would let `file:delete` define cleanly and appear on an
  // approved plan as a permission the runtime does not enforce.
  assert.throws(
    () => withFile(['file:delete']),
    /names no action "file" has\. It offers file:read, file:write/,
  );
});

test('an automation declaring only file access is not "no outward action at all"', () => {
  const out = renderPlan(planOf(withFile(['file:read'])));
  assert.doesNotMatch(out, /it declares no outward action at all/);
});

test('an automation with NO google command says that, not "every command is a read"', () => {
  // Caught by reading a real plan: `awaited-reply` declares only `notify`, and
  // the read-only line claimed something about Google access it does not have.
  // A nearly-true reassurance is how an approver stops trusting the whole block.
  const noGoogle = defineAutomation({
    id: 'ng', label: 'NG', uses: ['notify'],
    build: () => workflow('ng', 'NG', [trigger('t'), step('s', { after: ['t'] }, async () => 1)]),
  });
  const out = renderPlan(planOf(noGoogle));
  assert.match(out, /touch Google at all: it declares no google-all command/);
  assert.doesNotMatch(out, /every command it declares is a read/);
});

// ---------------------------------------------------------------------------
// Agent steps -- where the plan stops being a bound and has to say so
// ---------------------------------------------------------------------------

const withAgent = (access, extra = {}) => defineAutomation({
  id: 'ag', label: 'Ag', uses: ['agent:claude-code'],
  build: ({ agent }) => {
    const ai = makeAgent(agent);
    return workflow('ag', 'Ag', [
      trigger('wake'),
      ...ai('review', { after: ['wake'], harness: 'claude-code', access, model: 'sonnet', ...extra },
        async () => 'Review the diff'),
    ]);
  },
});

test('the plan reads an agent step off the GRAPH, not off a declaration', () => {
  // `uses` says which harness may be reached; the tier, model and cwd are
  // per-node facts the module's own build() put in the graph, so they are exact
  // and there is nothing to keep in sync.
  const plan = planOf(withAgent('read-only', { cwd: 'E:/PROJECTS/thing', timeoutMinutes: 20 }));
  assert.deepEqual(plan.harnesses, ['claude-code']);
  assert.deepEqual(plan.agents, [{
    id: 'review', harness: 'claude-code', model: 'sonnet',
    access: 'read-only', cwd: 'E:/PROJECTS/thing', timeoutMinutes: 20,
  }]);
});

test('a read-only agent is printed in the HARNESS\'s words, with its cwd', () => {
  const out = renderPlan(planOf(withAgent('read-only')));
  assert.match(out, /AGENT {2}review {2}on claude-code \(sonnet\)/);
  assert.match(out, /read-only via claude-code's --permission-mode plan/);
  assert.match(out, /the guarantee is claude-code's, not this host's/);
  assert.match(out, /working directory: the run's own work\/ folder/);
  assert.doesNotMatch(out, /READ THIS BEFORE ARMING IT/, 'read-only needs no warning block');
});

test('FULL ACCESS makes the plan WITHDRAW its guarantee instead of printing a false one', () => {
  // THE GUARD THIS WHOLE FEATURE TURNS ON. A full-access agent can write, delete
  // and shell out. Keeping "cannot reach the filesystem or a shell" beside it
  // would be a control that exists and is wrong -- which reads as safety.
  const out = renderPlan(planOf(withAgent('full')));
  assert.match(out, /READ THIS BEFORE ARMING IT/);
  assert.match(out, /1 step\(s\) run an agent with FULL ACCESS: review/);
  assert.match(out, /NOT by the list above/);
  assert.doesNotMatch(
    out, /reach the network, filesystem or a shell except through those actions/,
    'the guarantee is withdrawn, not printed beside its own counterexample',
  );
});

test('an automation with no agent says it cannot start one', () => {
  const out = renderPlan(planOf(demo));
  assert.match(out, /start an agent session: it declares no harness/);
  assert.match(out, /reach the network, filesystem or a shell/, 'and it keeps the guarantee it can hold');
});

test('the THEN block marks an agent step as one', () => {
  const out = renderPlan(planOf(withAgent('full')));
  assert.match(out, /review\s+AGENT claude-code \(full\)/);
});

test('planning an agent step runs no session', () => {
  const caps = planningCapabilities({ account: null });
  assert.throws(() => caps.agent({ harness: 'pi' }, 'x'), /while its PLAN was being built/);
});

// ---------------------------------------------------------------------------
// llm -- the capability that reaches the network without starting a session
// ---------------------------------------------------------------------------

const withLlm = (uses) => defineAutomation({
  id: 'ml', label: 'ML', uses,
  build: () => workflow('ml', 'ML', [trigger('t'), step('s', { after: ['t'] }, async () => 1)]),
});

test('planning an llm call runs no model', () => {
  // Same contract as every other capability: `build` wires the graph, and a
  // build that asked a model something would be spending the owner's money
  // during what he was told is a read-only inspection.
  const caps = planningCapabilities({ account: null });
  assert.throws(() => caps.llm.ask('hello'), /while its PLAN was being built/);
  assert.throws(() => caps.llm.choose('hello', ['a', 'b']), /while its PLAN was being built/);
});

test('the plan derives the llm BACKENDS from the declaration', () => {
  const plan = planOf(withLlm(['llm:pi']));
  assert.deepEqual(plan.llmBackends, ['pi']);
  assert.deepEqual(planOf(withLlm(['notify'])).llmBackends, []);
});

test('the plan prints a positive line naming the backend it may reach', () => {
  const out = renderPlan(planOf(withLlm(['llm:pi'])));
  assert.match(out, /ASK {4}pi {2}a language model/);
  assert.match(out, /goes to that backend/);
});

test('an automation declaring only llm is not "no outward action at all"', () => {
  // The guard enumerates every field by hand, so a capability left out of it
  // makes an automation that DOES something print that it does nothing.
  const out = renderPlan(planOf(withLlm(['llm:pi'])));
  assert.doesNotMatch(out, /it declares no outward action at all/);
});

test('an automation with no llm says it cannot ask a model', () => {
  const out = renderPlan(planOf(demo));
  assert.match(out, /ask a language model anything: it declares no llm backend/);
});

test('THE NETWORK GUARANTEE IS WITHDRAWN when llm is declared', () => {
  // THE LOAD-BEARING TEST IN THIS FILE. `renderPlan` prints "cannot reach the
  // network, filesystem or a shell" whenever no agent step is `full`. An llm
  // call REACHES THE NETWORK -- shipping whatever the prompt contains to the
  // backend -- so an unwidened guard states a guarantee the runtime does not
  // keep, about the one capability whose entire purpose is sending the owner's
  // data somewhere. A control that exists and is wrong reads as safety.
  const out = renderPlan(planOf(withLlm(['llm:pi'])));
  assert.doesNotMatch(
    out, /reach the network, filesystem or a shell except through those actions/,
    'the network half is withdrawn, not printed over an llm call',
  );
  assert.match(out, /reach the filesystem or a shell except through those actions/);
  assert.match(out, /NETWORK is deliberately absent/);
});

test('the withdrawal holds with a READ-ONLY agent beside it, where no other warning fires', () => {
  // The combination nothing covered: read-only agents print no "READ THIS
  // BEFORE ARMING IT" block, so the network line is the only thing on the page
  // that would have been wrong -- and it would have been the only thing an
  // approver read about the network.
  const both = defineAutomation({
    id: 'ml', label: 'ML', uses: ['agent:claude-code', 'llm:pi'],
    build: ({ agent }) => {
      const ai = makeAgent(agent);
      return workflow('ml', 'ML', [
        trigger('t'),
        ...ai('look', { after: ['t'], harness: 'claude-code', access: 'read-only', model: 'sonnet' },
          async () => 'look'),
      ]);
    },
  });
  const out = renderPlan(planOf(both));
  assert.doesNotMatch(out, /READ THIS BEFORE ARMING IT/, 'read-only raises no warning block');
  assert.doesNotMatch(out, /reach the network, filesystem or a shell except through those actions/);
  assert.match(out, /reach the filesystem or a shell except through those actions/);
});

// ---------------------------------------------------------------------------
// DOWNLOADS: a google read that ALSO writes a file. The plan may not understate it.
// ---------------------------------------------------------------------------

const withDownload = (uses) => defineAutomation({
  id: 'dl', label: 'DL', uses,
  build: ({ google }) => workflow('dl', 'DL', [
    trigger('t'),
    step('get', { after: ['t'] }, async () => google('drive-download', [])),
  ]),
});

test('a download command is shown as its own DOWNLOAD line, not a plain read', () => {
  const out = renderPlan(planOf(withDownload(['google:drive-download', 'google:gmail-read'])));
  assert.match(out, /DOWNLOAD\s+google-all drive-download\s+-> into its own run folder/);
  assert.match(out, /read\s+google-all gmail-read/);
  assert.doesNotMatch(out, /read\s+google-all drive-download/, 'not also listed as a plain read');
});

test('the WILL NOT file sentence admits the downloads under every file-permission case', () => {
  for (const [uses, sentence] of [
    [['google:drive-download'], /open any file: it declares no file action.*except the downloads above/],
    [['google:drive-download', 'file:read'], /change any file: it declares file:read only.*except the downloads above/],
  ]) {
    const out = renderPlan(planOf(withDownload(uses)));
    assert.match(out, sentence, uses.join(','));
  }
  const plain = renderPlan(planOf(demo));
  assert.doesNotMatch(plain, /downloads above/, 'no download declared, no qualifier');
  assert.doesNotMatch(plain, /DOWNLOAD/);
});

test('the download set is the node type\'s own LOCAL_PATH_FLAGS, not a copy', () => {
  const plan = planOf(withDownload(['google:drive-download', 'google:gmail-download-attachment']));
  assert.deepEqual(plan.downloads, ['drive-download', 'gmail-download-attachment']);
  assert.deepEqual(plan.reads, []);
  assert.deepEqual(plan.writes, []);
});

// ---------------------------------------------------------------------------
// Placeholders and labels (journey fixes 6 and 11, 2026-09-29)
// ---------------------------------------------------------------------------

const labelled = () => buildPlan({
  definition: { id: 'lab', label: 'Lab', uses: [] },
  workflow: {
    graph: {
      nodes: [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        { id: 'settings', kind: 'step', label: 'The settings', config: { calendarId: 'CHANGE-ME-CALENDAR-ID', days: 3 } },
        { id: 'plain', kind: 'step', label: 'plain' },
      ],
      edges: [
        { from: 'wake', to: 'settings', kind: 'main', port: 0, inputPort: 0 },
        { from: 'settings', to: 'plain', kind: 'main', port: 0, inputPort: 0 },
      ],
    },
  },
  file: 'E:/data/AUTOMATIONS/lab/graph.json',
});

test('the plan lists every CHANGE-ME placeholder, and the printout leads with a NOT READY block naming them', () => {
  const plan = labelled();
  assert.deepEqual(plan.placeholders, [
    { node: 'settings', label: 'The settings', setting: 'calendarId', value: 'CHANGE-ME-CALENDAR-ID' },
  ]);
  const out = renderPlan(plan);
  assert.match(out, /NOT READY -- fill these before arming/);
  assert.match(out, /The settings \[settings\].*calendarId.*CHANGE-ME-CALENDAR-ID/);
  assert.ok(out.indexOf('NOT READY') < out.indexOf('\nWHEN'), 'the warning comes before everything else');
});

test('a plan with no placeholder prints no NOT READY block', () => {
  const plan = planOf(demo);
  assert.deepEqual(plan.placeholders, []);
  assert.doesNotMatch(renderPlan(plan), /NOT READY/);
});

test('nodes are named by LABEL with the id in brackets when they differ, in the steps and in their "after" lists', () => {
  const out = renderPlan(labelled());
  assert.match(out, /The settings \[settings\]\s+.*after wake/);
  assert.match(out, /^\s+plain\s+.*after The settings \[settings\]/m);
  assert.doesNotMatch(out, /^\s+plain \[plain\]/m, 'an id equal to its label is not doubled');
});
