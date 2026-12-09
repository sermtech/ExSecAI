/**
 * The capability registry (docs/plans/2026-09-28-chat-capabilities.md section 6) against
 * FAKE modules on a throwaway data root. Pinned here:
 *   - read/write run at once; spend NEVER runs from invoke, only from confirm, and only once;
 *   - client-action capabilities answer start/open with a client_action card;
 *   - confirm/cancel/started move a card through its states and refuse (409) otherwise;
 *   - a confirmation expires 30 minutes after creation, lazily, and the expiry persists;
 *   - registration refuses irreversible actions, unsupported schema keywords, and modules
 *     missing their adapter;
 *   - the ONE job topic descriptor resolves `<capability>/<id>` and refuses unknown ones.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { createCardStore, CONFIRM_TTL_MS, CARD_FILE } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import {
  createCapabilityRegistry, cardEnvelope, toolResultText, JOB_TOPIC, CapabilityError,
} from '../scripts/dashboard/server/lib/capabilities/index.js';
import { LoopbackApiError } from '../scripts/dashboard/server/lib/capabilities/api.js';
import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';
import { extractCards } from '../scripts/core/agent-activity.js';

const ID_SCHEMA = { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false };
const NONE = { type: 'object', properties: {}, additionalProperties: false };

/** A fake capability whose actions record every call they receive. */
function fakeModule(calls) {
  return {
    id: 'fake',
    title: 'Fake',
    description: 'A fake capability for registry tests',
    page: (id) => `/fake/${id}`,
    actions: {
      list: { risk: 'read', summary: 'List fakes', params: NONE, run: async (p, ctx) => { calls.push(['list', p, ctx]); return { text: '2 fakes' }; } },
      stop: { risk: 'write', summary: 'Stop one', params: ID_SCHEMA, run: async (p) => { calls.push(['stop', p]); return { text: `stopped ${p.id}`, job: { id: p.id } }; } },
      start: {
        risk: 'spend',
        summary: 'Start one',
        params: { type: 'object', properties: { question: { type: 'string', minLength: 3 } }, required: ['question'], additionalProperties: false },
        describe: (p) => `ask "${p.question}"`,
        run: async (p) => { calls.push(['start', p]); return { text: `started on ${p.question}`, job: { id: 'j-1' } }; },
      },
      touch: { risk: 'spend', summary: 'Spend with no job', params: NONE, describe: () => 'touch', run: async () => { calls.push(['touch']); return { text: 'touched' }; } },
      boom: { risk: 'write', summary: 'Upstream 404', params: NONE, run: async () => { throw new LoopbackApiError('GET /api/fake/x failed (404): Fake not found', 404); } },
      explode: { risk: 'spend', summary: 'Fails on confirm', params: NONE, describe: () => 'explode', run: async () => { throw new Error('kaboom'); } },
    },
    job: {
      snapshot: async (id, ctx) => ({ capability: 'fake', id, title: 'Fake job', status: 'working', feed: [], page: `/fake/${id}`, controls: [], root: ctx.dataRoot }),
      watch: (id, ctx) => [path.join(ctx.dataRoot, 'FAKE', id)],
    },
  };
}

function recorderModule(calls) {
  return {
    id: 'rec',
    title: 'Recording',
    description: 'A fake client-action capability',
    actions: {
      start: { risk: 'write', summary: 'Start recording', params: NONE, run: async () => { calls.push(['rec.start']); return { text: 'ran' }; } },
      stop: { risk: 'write', summary: 'Stop recording', params: ID_SCHEMA, run: async (p) => ({ text: `stopped ${p.id}` }) },
    },
    job: { snapshot: async (id) => ({ capability: 'rec', id }), watch: () => [] },
    clientAction: { type: 'start_recording', label: 'Start recording' },
  };
}

let root;
let store;
let calls;
let clock;
let registry;

function build(modules) {
  return createCapabilityRegistry({
    modules, api: async () => ({}), cardStore: store, projectRoot: root, dataRoot: root, now: () => clock,
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-registry-'));
  ensureWorkspace(root);
  store = createCardStore({ dir: createWorkspaceContext(root).capabilitiesDir });
  calls = [];
  clock = 1_000_000;
  registry = build([fakeModule(calls), recorderModule(calls)]);
});

async function rejectsWith(promiseOrFn, status, re) {
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
  } catch (err) {
    assert.ok(err instanceof CapabilityError, `expected CapabilityError, got ${err}`);
    assert.equal(err.status, status, err.message);
    if (re) assert.match(err.message, re);
    return err;
  }
  assert.fail(`expected a ${status} CapabilityError`);
}

test('the card store lives in the seeded CAPABILITIES dir', () => {
  assert.equal(store.file, path.join(root, 'CAPABILITIES', CARD_FILE));
  assert.ok(fs.existsSync(path.join(root, 'CAPABILITIES')), 'ensureWorkspace seeds CAPABILITIES');
});

test('list() has the 6.2 GET / shape', () => {
  const listed = registry.list();
  assert.deepEqual(Object.keys(listed), ['capabilities']);
  const fake = listed.capabilities.find((c) => c.id === 'fake');
  assert.equal(fake.title, 'Fake');
  assert.deepEqual(Object.keys(fake).sort(), ['actions', 'description', 'id', 'title']);
  const stop = fake.actions.find((a) => a.name === 'stop');
  assert.deepEqual(stop, { name: 'stop', risk: 'write', summary: 'Stop one', params: ID_SCHEMA });
  JSON.stringify(listed); // JSON-safe
});

test('a read action runs at once and returns text only, with ctx = {api, projectRoot, dataRoot, caller}', async () => {
  const out = await registry.invoke({ capability: 'fake', action: 'list' });
  assert.deepEqual(out, { text: '2 fakes' });
  const ctx = calls[0][2];
  assert.deepEqual(Object.keys(ctx).sort(), ['api', 'caller', 'dataRoot', 'projectRoot']);
  assert.equal(ctx.dataRoot, root);
  assert.equal(ctx.caller, null, 'no calling chat named');
});

test('invoke passes the calling chat as ctx.caller; a malformed caller is a 400', async () => {
  calls.length = 0;
  await registry.invoke({ capability: 'fake', action: 'list', caller: 'general/chat-1-abcd' });
  assert.equal(calls[0][2].caller, 'general/chat-1-abcd');
  for (const bad of ['chat-1-abcd', 42, 'a/b/c']) {
    await assert.rejects(() => registry.invoke({ capability: 'fake', action: 'list', caller: bad }),
      (err) => err.status === 400 && /caller/.test(err.message), JSON.stringify(bad));
  }
});

test('a write action that returns a job runs at once and yields a running job card', async () => {
  const out = await registry.invoke({ capability: 'fake', action: 'stop', params: { id: 'x1' } });
  assert.equal(out.text, 'stopped x1');
  assert.equal(out.card.kind, 'job');
  assert.equal(out.card.state, 'running');
  assert.equal(out.card.jobId, 'x1');
  assert.equal(out.card.expiresAt, undefined, 'only confirmations expire');
  assert.deepEqual(registry.getCard(out.card.id), out.card);
});

test('a spend action NEVER runs from invoke: it returns a pending confirm card', async () => {
  const out = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'Move to HQ?' } });
  assert.equal(calls.length, 0, 'nothing ran');
  assert.match(out.text, /confirm card/);
  const card = out.card;
  assert.match(card.id, /^card-1000000-[0-9a-f]+$/);
  assert.equal(card.v, 1);
  assert.equal(card.kind, 'confirm');
  assert.equal(card.state, 'pending');
  assert.equal(card.describe, 'ask "Move to HQ?"');
  assert.deepEqual(card.params, { question: 'Move to HQ?' });
  assert.equal(card.createdAt, clock);
  assert.equal(card.expiresAt, clock + CONFIRM_TTL_MS);
});

test('a spend from a caller confirmRequired exempts runs at once; every other caller still gets a card', async () => {
  const asked = [];
  const reg = createCapabilityRegistry({
    modules: [fakeModule(calls)], api: async () => ({}), cardStore: store, projectRoot: root, dataRoot: root,
    now: () => clock, confirmRequired: async (caller) => { asked.push(caller); return caller !== 'general/gm-1'; },
  });
  const ran = await reg.invoke({ capability: 'fake', action: 'start', params: { question: 'Qux' }, caller: 'general/gm-1' });
  assert.deepEqual(calls.map((c) => c[0]), ['start'], 'the exempt caller ran the action');
  assert.match(ran.text, /^started on Qux\n.*without a confirm card/);
  assert.equal(ran.card.kind, 'job');
  assert.equal(ran.card.state, 'running');

  const carded = await reg.invoke({ capability: 'fake', action: 'start', params: { question: 'Qux' }, caller: 'general/chat-2' });
  assert.equal(carded.card.kind, 'confirm');
  const noCaller = await reg.invoke({ capability: 'fake', action: 'start', params: { question: 'Qux' } });
  assert.equal(noCaller.card.kind, 'confirm');
  assert.equal(calls.length, 1, 'only the exempt call ran');
  assert.deepEqual(asked, ['general/gm-1', 'general/chat-2', null]);
});

test('confirm runs the stored action once and turns the card into a running job card', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'Move to HQ?' } });
  clock += 1000;
  const out = await registry.confirm(card.id);
  assert.deepEqual(calls.map((c) => c[0]), ['start']);
  assert.deepEqual(calls[0][1], { question: 'Move to HQ?' });
  assert.equal(out.text, 'started on Move to HQ?');
  assert.equal(out.card.kind, 'job');
  assert.equal(out.card.state, 'running');
  assert.equal(out.card.jobId, 'j-1');
  assert.equal(out.card.updatedAt, clock);
  await rejectsWith(registry.confirm(card.id), 409, /not a pending confirmation/);
  assert.equal(calls.length, 1, 'a second confirm ran nothing');
});

test('two confirms in the same tick spend once', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'Twice?' } });
  const results = await Promise.allSettled([registry.confirm(card.id), registry.confirm(card.id)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  assert.equal(calls.length, 1);
});

test('a confirmed spend action with no job ends the card as done', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'touch' });
  const out = await registry.confirm(card.id);
  assert.equal(out.card.state, 'done');
  assert.equal(out.card.kind, 'confirm');
});

test('a failing confirmed action marks the card failed with the error', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'explode' });
  const out = await registry.confirm(card.id);
  assert.equal(out.card.state, 'failed');
  assert.match(out.card.error, /fake\.explode failed: kaboom/);
  assert.equal(registry.getCard(card.id).state, 'failed', 'persisted');
  await rejectsWith(registry.confirm(card.id), 409);
});

test('cancel ends a pending confirmation; anything not pending is a 409', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'Cancel me' } });
  const canceled = registry.cancel(card.id);
  assert.equal(canceled.state, 'canceled');
  assert.equal(calls.length, 0);
  await rejectsWith(() => registry.cancel(card.id), 409, /not pending/);
  await rejectsWith(registry.confirm(card.id), 409);
  const job = await registry.invoke({ capability: 'fake', action: 'stop', params: { id: 'j' } });
  await rejectsWith(() => registry.cancel(job.card.id), 409);
});

test('a confirmation expires 30 minutes after creation, lazily, and the expiry persists', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'Expire?' } });
  clock += CONFIRM_TTL_MS - 1;
  assert.equal(registry.getCard(card.id).state, 'pending', 'one ms before expiry');
  clock += 1;
  const read = registry.getCard(card.id);
  assert.equal(read.state, 'expired');
  assert.equal(read.updatedAt, clock);
  const onDisk = JSON.parse(fs.readFileSync(store.file, 'utf8')).cards[card.id];
  assert.equal(onDisk.state, 'expired', 'the read persisted the expiry');
  await rejectsWith(registry.confirm(card.id), 409, /state expired/);
  assert.equal(calls.length, 0, 'an expired confirmation never runs');
});

test('confirm on an expired card that was never read is refused too', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'Stale?' } });
  clock += CONFIRM_TTL_MS + 5;
  await rejectsWith(registry.confirm(card.id), 409);
  assert.equal(calls.length, 0);
});

test('a client-action capability answers start with a client_action card and runs nothing', async () => {
  const out = await registry.invoke({ capability: 'rec', action: 'start' });
  assert.equal(calls.length, 0, 'the server-side start did not run');
  assert.equal(out.card.kind, 'client_action');
  assert.equal(out.card.state, 'pending');
  assert.equal(out.card.title, 'Start recording');
  assert.equal(out.card.expiresAt, undefined);
  const stopped = await registry.invoke({ capability: 'rec', action: 'stop', params: { id: 'cap-1' } });
  assert.deepEqual(stopped, { text: 'stopped cap-1' }, 'other actions of the capability run normally');
});

test('started records the job a client action began; only a pending client action accepts it', async () => {
  const { card } = await registry.invoke({ capability: 'rec', action: 'start' });
  await rejectsWith(() => registry.started(card.id, ''), 400, /jobId/);
  const done = registry.started(card.id, 'capture-42');
  assert.equal(done.kind, 'job');
  assert.equal(done.state, 'running');
  assert.equal(done.jobId, 'capture-42');
  await rejectsWith(() => registry.started(card.id, 'again'), 409);
  const confirmCard = (await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'abc' } })).card;
  await rejectsWith(() => registry.started(confirmCard.id, 'x'), 409, /not a pending client action/);
});

test('a pending client action can be canceled', async () => {
  const { card } = await registry.invoke({ capability: 'rec', action: 'start' });
  assert.equal(registry.cancel(card.id).state, 'canceled');
});

test('unknown capability, unknown action and invalid params are 400s naming the problem', async () => {
  await rejectsWith(registry.invoke({ capability: 'nope', action: 'list' }), 400, /unknown capability "nope"/);
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'nope' }), 400, /unknown action "nope".*known: list, stop/);
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'toString' }), 400, /unknown action/);
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'stop', params: {} }), 400, /^fake\.stop: id: is required$/);
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'start', params: { question: 'ab' } }), 400, /question: must be at least 3/);
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'list', params: { x: 1 } }), 400, /x: is not an allowed parameter/);
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'list', origin: 5 }), 400, /origin/);
  assert.equal(calls.length, 0);
});

test('an upstream route 4xx keeps its status and text', async () => {
  await rejectsWith(registry.invoke({ capability: 'fake', action: 'boom' }), 404, /Fake not found/);
});

test('an unknown card is a 404', async () => {
  await rejectsWith(() => registry.getCard('card-0-nothing'), 404);
  await rejectsWith(registry.confirm('card-0-nothing'), 404);
  await rejectsWith(() => registry.cancel('card-0-nothing'), 404);
  await rejectsWith(() => registry.started('card-0-nothing', 'x'), 404);
});

test('registration refuses irreversible actions', () => {
  const mod = fakeModule([]);
  mod.actions.delete = { risk: 'irreversible', summary: 'Delete', params: ID_SCHEMA, run: async () => ({ text: '' }) };
  assert.throws(() => build([mod]), /actions\.delete: irreversible actions are not exposed in v1/);
});

test('registration refuses an unsupported schema keyword', () => {
  const mod = fakeModule([]);
  mod.actions.list.params = { type: 'object', properties: { q: { type: 'string', pattern: 'x' } } };
  assert.throws(() => build([mod]), /fake"\.actions\.list\.params\.properties\.q: unsupported schema keyword "pattern"/);
});

test('registration refuses malformed modules, naming the field', () => {
  const cases = [
    [(m) => { m.id = 'Bad-Id'; }, /capability id "Bad-Id"/],
    [(m) => { delete m.title; }, /"fake"\.title must be a non-empty string/],
    [(m) => { m.actions = {}; }, /at least one action/],
    [(m) => { m.actions.list.risk = 'maybe'; }, /actions\.list\.risk must be one of/],
    [(m) => { delete m.actions.list.summary; }, /actions\.list\.summary/],
    [(m) => { delete m.actions.start.describe; }, /actions\.start\.describe must be a function/],
    [(m) => { delete m.actions.list.run; }, /actions\.list\.run must be a function/],
    [(m) => { delete m.job; }, /job \(the job adapter\) is required/],
    [(m) => { delete m.job.watch; }, /job\.watch must be a function/],
    [(m) => { m.clientAction = { type: 'teleport', label: 'x' }; }, /clientAction\.type/],
  ];
  for (const [mutate, re] of cases) {
    const mod = fakeModule([]);
    mutate(mod);
    assert.throws(() => build([mod]), re);
  }
  assert.throws(() => build([fakeModule([]), fakeModule([])]), /registered twice/);
});

test('the job topic descriptor resolves <capability>/<id> and registers on a real hub', async () => {
  const d = registry.jobTopicDescriptor();
  assert.equal(d.name, JOB_TOPIC);
  assert.equal(d.name, 'capability-job');
  const snap = await d.compute('fake/c-1/part');
  assert.equal(snap.id, 'c-1/part', 'split on the FIRST slash only');
  assert.equal(snap.root, root, 'the adapter receives ctx');
  assert.deepEqual(d.watch('fake/c-1'), [path.join(root, 'FAKE', 'c-1')]);

  const hub = new StreamHub();
  hub.register(d);
  const opts = hub.optionsFor('capability-job:fake/c-9');
  assert.deepEqual(opts.watch, [path.join(root, 'FAKE', 'c-9')]);
  assert.equal((await opts.compute()).id, 'c-9');
});

test('the job topic refuses an unknown capability and a malformed param', () => {
  const d = registry.jobTopicDescriptor();
  assert.throws(() => d.compute('ghost/1'), /unknown capability "ghost"/);
  assert.throws(() => d.watch('ghost/1'), /unknown capability "ghost"/);
  for (const bad of [undefined, 'fake', 'fake/', '/1']) {
    assert.throws(() => d.compute(bad), /needs a "<capability>\/<id>" parameter/, String(bad));
  }
});

test('cardEnvelope is the exact 6.4 line and round-trips through the activity reducer parser', async () => {
  const { card } = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'a </exsecai-card> b' } });
  const line = cardEnvelope(card);
  assert.match(line, /^<exsecai-card>\{"v":1,"id":"card-[^"]+","capability":"fake","kind":"confirm","title":"Fake: start"\}<\/exsecai-card>$/);
  const text = toolResultText({ text: 'ready', card });
  assert.equal(text, `ready\n${line}`);
  assert.deepEqual(extractCards(text), [{ v: 1, id: card.id, capability: 'fake', kind: 'confirm', title: 'Fake: start' }]);
  assert.equal(toolResultText({ text: 'no card' }), 'no card');

  const tricky = cardEnvelope({ ...card, title: 'x </exsecai-card> y' });
  assert.deepEqual(extractCards(tricky)[0].title, 'x </exsecai-card> y', 'a title cannot close the tag early');
});

test('a corrupt card store throws rather than starting empty', () => {
  fs.writeFileSync(store.file, '{ not json');
  assert.throws(() => registry.getCard('card-1'));
});

// Contract gaps closed at integration (plan 6.3): a client_action card says WHICH client
// action it is (the client must not keep a capability-id -> action mapping of its own),
// and an action may title its cards from its params ("Move to HQ?", not "Council: convene").
test('a client_action card carries its clientAction {type, label}', async () => {
  const { card } = await registry.invoke({ capability: 'rec', action: 'start' });
  assert.deepEqual(card.clientAction, { type: 'start_recording', label: 'Start recording' });
  assert.deepEqual(registry.getCard(card.id).clientAction, { type: 'start_recording', label: 'Start recording' }, 'persisted');
});

// Found in browser journey J5: live assist's card read "Open live assist" and never named
// the agent, because describe(params) reached confirm cards only.
test('a client_action card carries describe(params) when the action declares one', async () => {
  const mod = recorderModule(calls);
  mod.actions.start.params = { type: 'object', properties: { label: { type: 'string' } }, additionalProperties: false };
  mod.actions.start.describe = (p) => `Start recording: ${p.label}`;
  const reg = build([mod]);
  const { card } = await reg.invoke({ capability: 'rec', action: 'start', params: { label: 'standup' } });
  assert.equal(card.describe, 'Start recording: standup');
  assert.equal(reg.getCard(card.id).describe, 'Start recording: standup', 'persisted');

  const plain = await registry.invoke({ capability: 'rec', action: 'start' });
  assert.equal('describe' in plain.card, false, 'no describe declared, no describe field');
});

test('an action title(params) names its confirm and job cards; the default stays "<Title>: <action>"', async () => {
  const mod = fakeModule(calls);
  mod.actions.start.title = (p) => p.question;
  mod.actions.stop.title = (p) => `Stop ${p.id} ${'x'.repeat(300)}`;
  const reg = build([mod]);
  const confirm = await reg.invoke({ capability: 'fake', action: 'start', params: { question: 'Move to HQ?' } });
  assert.equal(confirm.card.title, 'Move to HQ?');
  const job = await reg.invoke({ capability: 'fake', action: 'stop', params: { id: 'j' } });
  assert.equal(job.card.title.length, 120, 'capped');
  const plain = await registry.invoke({ capability: 'fake', action: 'start', params: { question: 'abc' } });
  assert.equal(plain.card.title, 'Fake: start');
  const bad = fakeModule(calls);
  bad.actions.start.title = 'not a function';
  assert.throws(() => build([bad]), /title/);
});
