/**
 * The dashboard's read surface for automations: `AutomationService` and the
 * `/api/automations` routes.
 *
 * WHAT IS ACTUALLY AT STAKE HERE is not "does it list files". It is that reading
 * an automation must not RUN one, and that the page must not tell an owner
 * something false about what an automation may do. Both have their own tests
 * below, and both were mutation-checked.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';

import automationsRouter from '../scripts/dashboard/server/routes/orchestration/automations.js';
import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { createAutomation } from '../scripts/new-automation.js';
import {
  resolveAutomationModule,
  resolveAutomationSplitDir,
  resolveAutomationsDir,
} from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const servers = [];
after(() => { for (const s of servers) s.close(); });

/** A throwaway data root. NEVER the live one -- see the root AGENTS.md. */
function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-svc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  return root;
}

/** Write a split automation by hand, with no template involved. */
function seedSplit(root, name, graph, bodies) {
  const dir = resolveAutomationSplitDir(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), typeof graph === 'string' ? graph : JSON.stringify(graph), 'utf8');
  if (bodies !== undefined) fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  return dir;
}

const ONE_STEP = (id = 'demo') => ({
  id,
  label: 'Demo automation',
  uses: ['notify'],
  nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step' }],
  edges: [{ from: 'wake', to: 'one' }],
});

const BODY = 'export default () => ({ one: async () => 1 });\n';

/**
 * Since E2 a TOPOLOGY save must load, so a fixture that adds or converts a node
 * needs bodies that match: an agent step must NOT also have a code body, and an
 * added step must have one.
 */
const NO_CODE_BODIES = 'export default () => ({});\n';
const BODIES_ONE_TWO = 'export default () => ({ one: async () => 1, two: async () => 2 });\n';
/** `agent:pi` is DERIVED from an agent step's model attachment now; declaring it as well is harmless. */
const AGENT_USES = ['notify', 'agent:pi'];

function harness(t) {
  const root = tempRoot(t);
  const app = express();
  app.use(express.json());
  app.use('/api/automations', automationsRouter(root, CODE_ROOT));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    root,
    get: (p) => fetch(`${base}/api/automations${p}`),
    put: (p, body) => fetch(`${base}/api/automations${p}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  };
}

/** The write-path body for an unmodified save of `ONE_STEP`. */
function saveBody(mtimeMs, overrides = {}) {
  const { id, ...rest } = ONE_STEP();
  return { ...rest, expectedMtimeMs: mtimeMs, ...overrides };
}

function graphBytes(root, name) {
  return fs.readFileSync(path.join(resolveAutomationSplitDir(root, name), 'graph.json'), 'utf8');
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

test('lists both forms and says which is which', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'split-one', ONE_STEP('split-one'), BODY);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });

  const list = await new AutomationService(root, CODE_ROOT).list();
  assert.deepEqual(list.map((a) => [a.name, a.form]), [
    ['daily-brief', 'module'],
    ['split-one', 'split'],
  ]);
});

test('the GENERATED scaffold files are not automations', async (t) => {
  // `engine.ts`, `package.json` and the JSON Schema all live in AUTOMATIONS/ and
  // are rewritten on every run. Listing `engine` would offer a name the loader
  // itself refuses as reserved.
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'credential-canary' });

  const names = (await new AutomationService(root, CODE_ROOT).list()).map((a) => a.name);
  assert.deepEqual(names, ['credential-canary']);
});

test('A MODULE REPORTS uses: null, WHICH IS NOT THE SAME AS uses: []', async (t) => {
  // The one that would be dangerous to get wrong. An empty `uses` is a REAL and
  // meaningful value -- a fail-closed automation that reaches nothing outside the
  // app declares exactly that -- so reporting `[]` for a module whose declaration
  // has not been read would tell the owner that an automation which sends him
  // Telegram messages performs no outward action. null means "not known from the
  // file"; the graph endpoint fills it in by building the module.
  const root = tempRoot(t);
  seedSplit(root, 'quiet', { ...ONE_STEP('quiet'), uses: [] }, BODY);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });

  const byName = Object.fromEntries((await new AutomationService(root, CODE_ROOT).list()).map((a) => [a.name, a]));
  assert.deepEqual(byName['quiet'].uses, [], 'a split automation that declares nothing says so exactly');
  assert.equal(byName['daily-brief'].uses, null, 'a module has not been read, and must not claim to declare nothing');
  assert.equal(byName['daily-brief'].label, null, 'likewise its label');
});

test('a BROKEN automation is reported in the list, not thrown out of it', async (t) => {
  // One unparseable file must not blank the page -- and the list is exactly
  // where an owner would find out that it is unparseable.
  const root = tempRoot(t);
  seedSplit(root, 'good', ONE_STEP('good'), BODY);
  seedSplit(root, 'broken', '{ not json', BODY);

  const byName = Object.fromEntries((await new AutomationService(root, CODE_ROOT).list()).map((a) => [a.name, a]));
  assert.equal(byName['good'].problem, null);
  assert.match(byName['broken'].problem, /JSON|well-formed/i);
  assert.equal(Object.keys(byName).length, 2, 'the good one is still listed');
});

test('a name held by BOTH forms is listed as a conflict, naming both files', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  fs.writeFileSync(resolveAutomationModule(root, 'demo'), 'export default 1;\n', 'utf8');

  const [row] = await new AutomationService(root, CODE_ROOT).list();
  assert.equal(row.form, 'conflict');
  assert.match(row.problem, /both .* and .* exist/);
});

test('an empty data root needs no TypeScript loader at all', async (t) => {
  // A fresh root has no automations, and answering that with a 503 about a
  // loader flag would make an honest empty state look like a broken server.
  const root = tempRoot(t);
  assert.deepEqual(await new AutomationService(root, CODE_ROOT).list(), []);
});

// ---------------------------------------------------------------------------
// graph
// ---------------------------------------------------------------------------

test('a split automation hands back its graph, and says it is EDITABLE', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);

  const got = await new AutomationService(root, CODE_ROOT).graph('demo');
  assert.equal(got.form, 'split');
  assert.equal(got.editable, true);
  assert.equal(got.label, 'Demo automation');
  assert.deepEqual(got.uses, ['notify']);
  assert.deepEqual(got.graph.nodes.map((n) => n.id), ['wake', 'one']);
  assert.ok(got.mtimeMs > 0, 'and its mtime, which is what a write is checked against');
  assert.match(got.bodiesFile, /bodies\.ts$/);
});

test('EFFECTIVE uses (declared + derived from typed nodes) is its own field; `uses` stays what the file says', async (t) => {
  // The canvas said "declares no outward action" for a typed-only automation because it read
  // the file's `uses` (empty) while the plan, the loader and the plan hash all use the list
  // DERIVED from the nodes. Two lists, one of them named for the other's job.
  const root = tempRoot(t);
  seedSplit(root, 'typed', { ...ONE_STEP('typed'), uses: [], nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'tell', kind: 'step', type: 'notify', config: { text: 'hello' } },
  ], edges: [{ from: 'wake', to: 'tell' }] }, BODY);
  const svc = new AutomationService(root, CODE_ROOT);

  const got = await svc.graph('typed');
  assert.deepEqual(got.uses, [], 'declared-only stays exactly what graph.json says');
  assert.ok(got.effectiveUses.includes('notify'), `effective uses names what the node does: ${JSON.stringify(got.effectiveUses)}`);

  const row = (await svc.list()).find((a) => a.name === 'typed');
  assert.deepEqual(row.uses, []);
  assert.ok(row.effectiveUses.includes('notify'), 'the list card reads the same effective list');

  // The same list the plan endpoint prints and the plan hash covers.
  const plan = await svc.plan('typed');
  assert.deepEqual([...got.effectiveUses].sort(), [...plan.uses].sort());
});

test('effectiveUses is null where uses is null (a module is not read for the list) and equals the declaration for a module graph', async (t) => {
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });
  const svc = new AutomationService(root, CODE_ROOT);
  assert.equal((await svc.list())[0].effectiveUses, null);
  const g = await svc.graph('daily-brief');
  assert.deepEqual(g.effectiveUses, g.uses);
});

test('a MODULE automation hands back the same shape, and says it is NOT editable', async (t) => {
  // A module's wiring is TypeScript. Writing it back would need a parser, source
  // spans and a splice -- the thing the split form exists so nobody has to build
  // -- so the client is TOLD rather than left to infer it from the form name.
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });

  const got = await new AutomationService(root, CODE_ROOT).graph('daily-brief');
  assert.equal(got.form, 'module');
  assert.equal(got.editable, false);
  assert.ok(got.label.length > 0, 'built, so its label IS known here');
  assert.ok(got.uses.length > 0, 'and so is its declaration');
  assert.ok(got.graph.nodes.length > 1);
});

test('BUILDING A MODULE TO RENDER IT CANNOT ACT', async (t) => {
  // The safety argument for `_moduleGraph`. Reading a page must not be able to
  // send a Telegram message, spend an idempotency key or start an agent session,
  // and the guarantee is `planningCapabilities`: every capability throws.
  const root = tempRoot(t);
  fs.writeFileSync(resolveAutomationModule(root, 'eager'), `
import { defineAutomation, workflow, trigger, step } from './engine.ts';
export default defineAutomation({
  id: 'eager', label: 'Eager', uses: ['notify'],
  build({ notify }) {
    // An automation that acts while its SHAPE is being read.
    notify('k', 'hello');
    return workflow('eager', 'Eager', [trigger('wake'), step('one', { after: ['wake'] }, async () => 1)]);
  },
});
`, 'utf8');

  await assert.rejects(
    () => new AutomationService(root, CODE_ROOT).graph('eager'),
    (err) => /called notify while its PLAN was being built/.test(err.message) && err.status === 422,
  );
});

test('a missing automation is a 404, and a conflicting one a 409', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  await assert.rejects(() => svc.graph('nope'), (err) => err.status === 404);

  seedSplit(root, 'demo', ONE_STEP(), BODY);
  fs.writeFileSync(resolveAutomationModule(root, 'demo'), 'export default 1;\n', 'utf8');
  await assert.rejects(() => svc.graph('demo'), (err) => err.status === 409 && /BOTH forms/.test(err.message));
});

test('a name that could leave the data root is refused before anything is read', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  for (const bad of ['../../etc/passwd', '..', 'a/b', 'engine']) {
    await assert.rejects(() => svc.graph(bad), (err) => err.status === 400, `accepted ${JSON.stringify(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// the HTTP surface
// ---------------------------------------------------------------------------

test('GET /api/automations AWAITS the list', async (t) => {
  // `list()` is async because reading a split automation's label needs the
  // TypeScript parser, imported on demand. Without the await the route answered
  // `{}` -- a JSON-serialised Promise -- which is a 200 that looks exactly like
  // an empty data root. Found by a live probe, not by a unit test; this is the
  // unit test it should have had.
  const { root, get } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);

  const res = await get('/');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body), `expected an array, got ${JSON.stringify(body)}`);
  assert.equal(body[0].name, 'demo');
});

test('GET /:name/graph answers the graph, and its errors keep their status', async (t) => {
  const { root, get } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);

  const ok = await get('/demo/graph');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).graph.nodes.length, 2);

  assert.equal((await get('/nope/graph')).status, 404);
});

test('GET /:name/bodies serves the author\'s file as TEXT, unparsed', async (t) => {
  // This is what opens in Monaco beside the node that runs it. It is never
  // imported -- a body with a syntax error must still be readable, because
  // reading it is how you fix it. (It IS parsed for its outline, by a parser that
  // tolerates errors; see the next test.)
  const { root, get } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), 'export default () => ({ one: async () => { this is not valid } });');

  const res = await get('/demo/bodies');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.content, /this is not valid/);
  assert.match(body.file, /bodies\.ts$/);
});

test('GET /:name/bodies carries a PARSED outline: each body id and its line span', async (t) => {
  // The canvas's "has a body" chip and the node view's source pane both come
  // from this. Doc comments are the case the old client-side regex missed.
  const { root, get } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), [
    'export default () => ({',
    '  /** The one step. */',
    '  one: async () => 1,',
    '});',
  ].join('\n'));

  const body = await (await get('/demo/bodies')).json();
  assert.deepEqual(body.outline, { bodies: [{ id: 'one', startLine: 2, endLine: 3 }], problem: null });
});

test('asking a MODULE for its bodies file says where its bodies actually are', async (t) => {
  const { root, get } = harness(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });

  const res = await get('/daily-brief/bodies');
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /module automation.*daily-brief\.ts/);
});

// ---------------------------------------------------------------------------
// writeGraph -- the write path
//
// WHAT IS AT STAKE: `editable: false` is decided by the server on the READ path
// and must be ENFORCED by the server on the WRITE path. Honouring it only in the
// client would be a guarantee the runtime does not keep. And a refusal must
// write NOTHING -- a half-applied save is an automation that will not load.
// ---------------------------------------------------------------------------

test('a save lands on disk, and the answer is the graph RE-READ, not the body echoed', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const before = await svc.graph('demo');

  const got = await svc.writeGraph('demo', saveBody(before.mtimeMs, { label: 'Renamed' }));

  assert.equal(got.form, 'split');
  assert.equal(got.editable, true);
  assert.equal(got.label, 'Renamed');
  assert.deepEqual(got.uses, ['notify']);
  // The body sent nodes with NO label. Parsing materialises the default, so a
  // label here proves the answer came back through `parseGraphFile`.
  assert.deepEqual(got.graph.nodes.map((n) => n.label), ['wake', 'one']);
  assert.ok(got.mtimeMs > 0, 'and a fresh mtime, or the next save is guaranteed stale');
  assert.match(graphBytes(root, 'demo'), /"label": "Renamed"/);
});

test('the WHOLE agent config survives a save', async (t) => {
  // The one thing stage 3a exists to change: an agent step's configuration.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', { ...ONE_STEP(), uses: AGENT_USES }, NO_CODE_BODIES); // `one` becomes an agent step: no code body, and agent:pi declared
  const before = await svc.graph('demo');

  const agent = { access: 'read-only', cwd: '.', prompt: 'Read the inbox.', timeoutMinutes: 5 };
  const got = await svc.writeGraph('demo', saveBody(before.mtimeMs, {
    uses: AGENT_USES,
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'one', kind: 'step', config: { agent } },
      { id: 'one-model', kind: 'attachment', config: { harness: 'pi', model: 'sonnet' } },
    ],
    edges: [{ from: 'wake', to: 'one' }, { from: 'one-model', to: 'one', kind: 'model' }],
  }));

  assert.deepEqual(got.graph.nodes.find((n) => n.id === 'one').config.agent, agent);
  assert.deepEqual(
    got.graph.nodes.find((n) => n.id === 'one-model').config,
    { harness: 'pi', model: 'sonnet' },
  );
});

test('AN UNMODIFIED SAVE IS A NO-OP DIFF', async (t) => {
  // The binding rule of section 4. `graph.json` is a file a human owns and edits
  // in a real editor; a canvas that reformats the whole document on every save
  // buries the one line that changed.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'credential-canary' });
  const before = graphBytes(root, 'credential-canary');
  const doc = await svc.graph('credential-canary');

  await svc.writeGraph('credential-canary', {
    label: doc.label,
    uses: doc.uses,
    nodes: doc.graph.nodes,
    edges: doc.graph.edges,
    expectedMtimeMs: doc.mtimeMs,
  });

  assert.equal(graphBytes(root, 'credential-canary'), before);
});

test('a 400 for every malformed request, before anything is read', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const { mtimeMs } = await svc.graph('demo');

  await assert.rejects(() => svc.writeGraph('../escape', saveBody(mtimeMs)), (e) => e.status === 400);
  await assert.rejects(() => svc.writeGraph('demo', null), (e) => e.status === 400);
  await assert.rejects(() => svc.writeGraph('demo', saveBody(mtimeMs, { nodes: 'no' })), (e) => e.status === 400);
  await assert.rejects(() => svc.writeGraph('demo', saveBody(mtimeMs, { edges: null })), (e) => e.status === 400);

  // expectedMtimeMs is REQUIRED, unlike FileService's optional `expectedModified`.
  // Every caller of this endpoint is a canvas that just read the graph, so an
  // omitted token can only be a bug -- accepting it would be a control that
  // exists and is wrong.
  const { expectedMtimeMs, ...noToken } = saveBody(mtimeMs);
  await assert.rejects(() => svc.writeGraph('demo', noToken), (e) => e.status === 400 && /expectedMtimeMs/.test(e.message));
  await assert.rejects(() => svc.writeGraph('demo', saveBody('123')), (e) => e.status === 400);
});

test('a missing automation is a 404 and a name held by BOTH forms a 409', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  await assert.rejects(() => svc.writeGraph('nope', saveBody(1)), (e) => e.status === 404);

  seedSplit(root, 'demo', ONE_STEP(), BODY);
  fs.writeFileSync(resolveAutomationModule(root, 'demo'), 'export default 1;\n', 'utf8');
  await assert.rejects(() => svc.writeGraph('demo', saveBody(1)), (e) => e.status === 409 && /BOTH forms/.test(e.message));
});

test('A MODULE AUTOMATION IS REFUSED BY THE SERVER, not merely disabled in the client', async (t) => {
  // The refusal that matters architecturally. `editable: false` on the read path
  // is a promise; if only the client honours it, it is a promise the runtime
  // does not keep.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });
  const before = fs.readFileSync(resolveAutomationModule(root, 'daily-brief'), 'utf8');

  await assert.rejects(
    () => svc.writeGraph('daily-brief', saveBody(1)),
    (e) => e.status === 409 && /module automation/.test(e.message),
  );
  assert.equal(fs.readFileSync(resolveAutomationModule(root, 'daily-brief'), 'utf8'), before);
});

test('A STALE expectedMtimeMs IS REFUSED 409, WRITES NOTHING, and carries the current document', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const doc = await svc.graph('demo');
  const before = graphBytes(root, 'demo');

  let thrown;
  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs - 5000, { label: 'Mine' })),
    (err) => { thrown = err; return err.status === 409; },
  );

  assert.equal(graphBytes(root, 'demo'), before, 'a refused save must write NOTHING');
  // Carrying the current document is what lets the canvas offer "discard mine,
  // reload" without a second round trip.
  assert.equal(thrown.current.mtimeMs, doc.mtimeMs);
  assert.equal(thrown.current.label, 'Demo automation');
  assert.deepEqual(thrown.current.graph.nodes.map((n) => n.id), ['wake', 'one']);
});

test('`uses` MAY NOT CHANGE through this endpoint, in EITHER direction', async (t) => {
  // `uses` is the automation's trustworthiness claim -- what makes the plan
  // renderer believable without reading the source. Stage 3a edits an agent
  // step's configuration and cannot add or remove a node, so there is no
  // legitimate way for it to change here: any difference is a client bug or a
  // crafted request. Widening is the dangerous direction, but refusing only that
  // would leave the endpoint quietly accepting a value it does not honour.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const doc = await svc.graph('demo');
  const before = graphBytes(root, 'demo');

  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs, { uses: ['notify', 'state'] })),
    (e) => e.status === 409 && /uses/.test(e.message),
    'widening grants real outward power through a canvas save',
  );
  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs, { uses: [] })),
    (e) => e.status === 409 && /uses/.test(e.message),
    'narrowing is refused too, so the field has ONE meaning',
  );
  const { uses, ...noUses } = saveBody(doc.mtimeMs);
  await assert.rejects(() => svc.writeGraph('demo', noUses), (e) => e.status === 409);

  assert.equal(graphBytes(root, 'demo'), before, 'and none of them wrote anything');
});

test('`uses` is a SET, so reordering it is accepted', async (t) => {
  // `declaredActions()` makes it a set, and the comparison is against what the
  // FILE says now -- not against what the client last read.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', { ...ONE_STEP(), uses: ['notify', 'state'] }, BODY);
  const doc = await svc.graph('demo');

  const got = await svc.writeGraph('demo', saveBody(doc.mtimeMs, {
    uses: ['state', 'notify'],
    label: 'Reordered',
  }));
  assert.equal(got.label, 'Reordered');
  assert.deepEqual(got.uses, ['state', 'notify']);
});

test('A STALE CLIENT HEARS "the file moved", not "your uses is wrong"', async (t) => {
  // Evaluation order matters: its `uses` is stale for the same reason its mtime
  // is, so naming the second problem would send the author chasing the wrong one.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const doc = await svc.graph('demo');

  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs - 5000, { uses: ['notify', 'state'] })),
    (e) => e.status === 409 && /changed on disk/.test(e.message),
  );
});

test('a graph that would not PARSE is refused 422 and writes nothing', async (t) => {
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const doc = await svc.graph('demo');
  const before = graphBytes(root, 'demo');

  // The trust boundary is still the trust boundary: every field is checked and
  // the failure names it. (A malformed `uses` never reaches the parser now --
  // the declaration-may-not-change check refuses it 409 first.)
  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs, { label: '' })),
    (e) => e.status === 422 && /"label"/.test(e.message),
  );
  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs, {
      nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'sidestep' }],
    })),
    (e) => e.status === 422 && /kind is "sidestep"/.test(e.message),
  );
  // Structural rules apply too -- the same ones a code-authored graph gets.
  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs, { edges: [{ from: 'wake', to: 'ghost' }] })),
    (e) => e.status === 422 && /unknown node/.test(e.message),
  );
  assert.equal(graphBytes(root, 'demo'), before);
});

test('AN UNREACHABLE NODE IS REFUSED 422 -- the check parseGraphFile does not run', async (t) => {
  // `parseGraphFile` runs `validateGraph` but NOT `findUnreachable`, so this
  // endpoint adds it. It is the check that caught the defect in the owner's
  // most-executed workflow: a node with no inbound edge, silently never run.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const doc = await svc.graph('demo');
  const before = graphBytes(root, 'demo');

  await assert.rejects(
    () => svc.writeGraph('demo', saveBody(doc.mtimeMs, {
      nodes: [...ONE_STEP().nodes, { id: 'orphan', kind: 'step' }],
    })),
    (e) => e.status === 422 && /orphan/.test(e.message),
  );
  assert.equal(graphBytes(root, 'demo'), before);
});

// ---------------------------------------------------------------------------
// the HTTP surface for the write path
// ---------------------------------------------------------------------------

test('PUT /:name/graph saves and answers the same shape GET does', async (t) => {
  const { root, get, put } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const { mtimeMs } = await (await get('/demo/graph')).json();

  const res = await put('/demo/graph', saveBody(mtimeMs, { label: 'Via HTTP' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.label, 'Via HTTP');
  assert.equal(body.editable, true);
  assert.equal(body.graph.nodes.length, 2);
  assert.equal((await (await get('/demo/graph')).json()).label, 'Via HTTP');
});

test('PUT keeps every refusal at its own status, and a 409 carries `current` over the wire', async (t) => {
  const { root, get, put } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });
  const { mtimeMs } = await (await get('/demo/graph')).json();

  assert.equal((await put('/nope/graph', saveBody(1))).status, 404);
  assert.equal((await put('/daily-brief/graph', saveBody(1))).status, 409);
  assert.equal((await put('/demo/graph', { label: 'x', nodes: [], edges: [] })).status, 400);

  const stale = await put('/demo/graph', saveBody(mtimeMs - 5000));
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.match(body.error, /changed on disk/);
  assert.equal(body.current.mtimeMs, mtimeMs, 'so the canvas can offer "reload theirs" without a second round trip');
});

// ---------------------------------------------------------------------------
// writeGraph -- a node's CONFIG KEYS are structure, not content
// ---------------------------------------------------------------------------

/** A split automation whose step carries real settings, like `priority-inbox`. */
const CONFIGURED = (id = 'demo') => ({
  id,
  label: 'Demo automation',
  uses: ['notify'],
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'one', kind: 'step', config: { calendarId: 'primary', cursorCap: 10, dryRun: true } },
  ],
  edges: [{ from: 'wake', to: 'one' }],
});

function configuredBody(mtimeMs, nodes) {
  const { id, ...rest } = CONFIGURED();
  return { ...rest, nodes, expectedMtimeMs: mtimeMs };
}

test('a canvas save may change a config VALUE', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', CONFIGURED(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const before = await svc.graph('demo');

  await svc.writeGraph('demo', configuredBody(before.mtimeMs, [
    { id: 'wake', kind: 'trigger' },
    { id: 'one', kind: 'step', config: { calendarId: 'work@example.com', cursorCap: 25, dryRun: false } },
  ]));

  const after = await svc.graph('demo');
  const step = after.graph.nodes.find((n) => n.id === 'one');
  assert.deepEqual(step.config, { calendarId: 'work@example.com', cursorCap: 25, dryRun: false });
});

test('a canvas save may NOT rename, add or drop a config key on a node that already exists', async (t) => {
  // A config KEY is read by `bodies.ts` as `ctx.config.<key>`, exactly as a node
  // id keys the bodies map and the idempotency key. A rename parses, stays
  // reachable and leaves `uses` untouched -- every load-time check passes and
  // the run reads `undefined` at 04:00. So the key SET is structure and is
  // refused here, not merely left out of the client's editor: a rule the client
  // alone enforces is an affordance, not a guarantee.
  const root = tempRoot(t);
  seedSplit(root, 'demo', CONFIGURED(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const { mtimeMs } = await svc.graph('demo');

  const renamed = [
    { id: 'wake', kind: 'trigger' },
    { id: 'one', kind: 'step', config: { calendar_id: 'primary', cursorCap: 10, dryRun: true } },
  ];
  await assert.rejects(
    () => svc.writeGraph('demo', configuredBody(mtimeMs, renamed)),
    (e) => e.status === 409 && /calendarId/.test(e.message) && /calendar_id/.test(e.message),
  );

  const added = [
    { id: 'wake', kind: 'trigger' },
    { id: 'one', kind: 'step', config: { calendarId: 'primary', cursorCap: 10, dryRun: true, extra: 1 } },
  ];
  await assert.rejects(
    () => svc.writeGraph('demo', configuredBody(mtimeMs, added)),
    (e) => e.status === 409 && /extra/.test(e.message),
  );

  const dropped = [
    { id: 'wake', kind: 'trigger' },
    { id: 'one', kind: 'step', config: { calendarId: 'primary', cursorCap: 10 } },
  ];
  await assert.rejects(
    () => svc.writeGraph('demo', configuredBody(mtimeMs, dropped)),
    (e) => e.status === 409 && /dryRun/.test(e.message),
  );

  // and nothing landed
  assert.equal(JSON.parse(graphBytes(root, 'demo')).nodes[1].config.calendarId, 'primary');
});

test('a NOTE is exempt from the key-set rule: it may gain color and width, and all three keys load', async (t) => {
  // Nothing reads a note's config at run time, so the rename hazard the rule
  // guards does not exist for it. A step in the same save still may not gain a key.
  const root = tempRoot(t);
  const withNote = { ...CONFIGURED(), nodes: [...CONFIGURED().nodes, { id: 'memo', kind: 'note', config: { text: 'hello' } }] };
  seedSplit(root, 'demo', withNote, BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const { mtimeMs } = await svc.graph('demo');

  const stepStays = { id: 'one', kind: 'step', config: { calendarId: 'primary', cursorCap: 10, dryRun: true } };
  await svc.writeGraph('demo', configuredBody(mtimeMs, [
    { id: 'wake', kind: 'trigger' },
    stepStays,
    { id: 'memo', kind: 'note', config: { text: '**hello**', color: 'blue', width: 'wide' } },
  ]));
  const after = await svc.graph('demo');
  assert.deepEqual(after.graph.nodes.find((n) => n.id === 'memo').config, { text: '**hello**', color: 'blue', width: 'wide' });

  // a step gaining a key in a save that also carries a note is still refused
  await assert.rejects(
    () => svc.writeGraph('demo', configuredBody(after.mtimeMs, [
      { id: 'wake', kind: 'trigger' },
      { ...stepStays, config: { ...stepStays.config, extra: 1 } },
      { id: 'memo', kind: 'note', config: { text: 'x', color: 'blue', width: 'wide' } },
    ])),
    (e) => e.status === 409 && /extra/.test(e.message),
  );
});

test('the key-set rule binds only nodes that already exist, so topology can still land later', async (t) => {
  // Stage 3b adds nodes. A NEW node has no key set on disk to disagree with, so
  // the rule must not be a blanket "config may never differ" -- that would make
  // this guard the thing that blocks the next feature.
  const root = tempRoot(t);
  seedSplit(root, 'demo', CONFIGURED(), BODIES_ONE_TWO); // the added `two` needs a body to load (E2 checks it)
  const svc = new AutomationService(root, CODE_ROOT);
  const { mtimeMs } = await svc.graph('demo');

  const withNewNode = {
    ...configuredBody(mtimeMs, [
      { id: 'wake', kind: 'trigger' },
      { id: 'one', kind: 'step', config: { calendarId: 'primary', cursorCap: 10, dryRun: true } },
      { id: 'two', kind: 'step', config: { brandNew: 'fine' } },
    ]),
    edges: [{ from: 'wake', to: 'one' }, { from: 'one', to: 'two' }],
  };
  await svc.writeGraph('demo', withNewNode);

  const after = await svc.graph('demo');
  assert.equal(after.graph.nodes.find((n) => n.id === 'two').config.brandNew, 'fine');
});

test('an agent step may still null its cwd -- the rule is about KEYS, not values', async (t) => {
  // `cwd` moves between a string and null through the existing agent editor.
  // A rule that compared VALUE TYPES would refuse that and break stage 3a.
  const root = tempRoot(t);
  const withAgent = {
    id: 'demo',
    label: 'Demo automation',
    uses: AGENT_USES,
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'one.model', kind: 'attachment', config: { harness: 'pi', model: null } },
      { id: 'one', kind: 'step', config: { agent: { access: 'read-only', cwd: 'E:/repo', prompt: 'p' } } },
    ],
    edges: [{ from: 'wake', to: 'one' }, { from: 'one.model', to: 'one', kind: 'model' }],
  };
  seedSplit(root, 'demo', withAgent, BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const { mtimeMs } = await svc.graph('demo');

  const { id, ...rest } = withAgent;
  await svc.writeGraph('demo', {
    ...rest,
    nodes: withAgent.nodes.map((n) => (n.id === 'one'
      ? { ...n, config: { agent: { access: 'full', cwd: null, prompt: 'p' } } }
      : n)),
    expectedMtimeMs: mtimeMs,
  });

  const after = await svc.graph('demo');
  assert.equal(after.graph.nodes.find((n) => n.id === 'one').config.agent.cwd, null);
});

test('`agent` is exempt from the key-set rule, because the HOST reads it, not the author', async (t) => {
  // Every other config key is read by `bodies.ts` as `ctx.config.<key>`, so a
  // rename fails silently at run time. `agent` is read by `host/agent-body.ts`,
  // which is why a node carrying one needs no body at all -- attaching or
  // detaching one is a shape change the loader checks LOUDLY (a step with
  // neither a body nor a `config.agent` is refused at load). Without this
  // exemption the guard would refuse the one save stage 3a exists to make.
  const root = tempRoot(t);
  const svc = new AutomationService(root, CODE_ROOT);
  seedSplit(root, 'demo', { ...ONE_STEP(), uses: AGENT_USES }, NO_CODE_BODIES); // `one` becomes an agent step: no code body, and agent:pi declared
  const { mtimeMs } = await svc.graph('demo');

  await svc.writeGraph('demo', saveBody(mtimeMs, {
    uses: AGENT_USES,
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'one', kind: 'step', config: { agent: { access: 'full', cwd: null, prompt: 'p' } } },
      { id: 'one-model', kind: 'attachment', config: { harness: 'pi', model: null } },
    ],
    edges: [{ from: 'wake', to: 'one' }, { from: 'one-model', to: 'one', kind: 'model' }],
  }));

  const after = await svc.graph('demo');
  assert.equal(after.graph.nodes.find((n) => n.id === 'one').config.agent.access, 'full');
});

// ---------------------------------------------------------------------------
// runs -- what an automation's runs EMITTED, for the node view's input and
// output panes
//
// WHAT IS AT STAKE: a preview must never be listed as a live run (that is the
// reason preview-automation.js records somewhere else), another automation's
// run must never appear under this one, and a run recorded before outputs were
// captured must say so rather than render as a run in which nothing emitted.
// ---------------------------------------------------------------------------

function seedTask(root, rel, fields) {
  const file = path.join(root, 'TASKS', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# ${rel}\n\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n`, 'utf8');
  return file.replace(/\.md$/, '_output');
}

function seedRun(dir, runId, { status = 'complete', startedAt, outputs } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-record.json'), JSON.stringify({
    runId, automationId: 'demo', status, startedAt, updatedAt: startedAt,
    nodes: { one: { status: 'ok', startedAt, completedAt: startedAt, attempts: 1 } }, events: [],
  }), 'utf8');
  if (outputs) {
    fs.writeFileSync(path.join(dir, 'node-outputs.json'), JSON.stringify({ runId, nodes: outputs }), 'utf8');
  }
}

function seedRunsFixture(root) {
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const out = seedTask(root, 'Personal/demo-task.md', { Type: 'automation', Automation: 'demo', Schedule: 'daily', 'Automation Account': 'me@example.com' });
  seedRun(path.join(out, '2026-09-25', 'runs', 'demo-100'), 'demo-100', {
    startedAt: '2026-09-25T10:00:00.000Z',
    outputs: { one: { outcome: 'ok', at: '2026-09-25T10:00:01.000Z', output: { n: 1 } } },
  });
  // An UNSCHEDULED task's runs sit directly under the flat dir.
  const flat = seedTask(root, 'Work/demo-once.md', { Type: 'automation', Automation: 'demo' });
  seedRun(path.join(flat, 'runs', 'demo-200'), 'demo-200', { status: 'failed', startedAt: '2026-09-26T09:00:00.000Z' });
  // Another automation's task, whose run must never be listed under `demo`.
  const other = seedTask(root, 'Personal/other.md', { Type: 'automation', Automation: 'other' });
  seedRun(path.join(other, 'runs', 'other-1'), 'other-1', { startedAt: '2026-09-26T11:00:00.000Z' });
  // A preview, recorded where preview-automation.js puts it.
  seedRun(path.join(resolveAutomationsDir(root), '.previews', 'demo', 'preview-300'), 'preview-300', {
    startedAt: '2026-09-26T12:00:00.000Z',
    outputs: { one: { outcome: 'ok', at: '2026-09-26T12:00:01.000Z', output: 'P' } },
  });
}

test('runs() lists live runs from every task pointing at it, and previews, newest first', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const runs = await new AutomationService(root, CODE_ROOT).runs('demo');
  assert.deepEqual(runs.map((r) => [r.runId, r.source, r.task, r.status]), [
    ['preview-300', 'preview', null, 'complete'],
    // FORWARD slashes on every platform: the name the scanner and the arming routes use.
    ['demo-200', 'live', 'Work/demo-once.md', 'failed'],
    ['demo-100', 'live', 'Personal/demo-task.md', 'complete'],
  ]);
});

test('a LIVE run carries the account its task ran as; a preview carries none', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const byId = Object.fromEntries((await new AutomationService(root, CODE_ROOT).runs('demo')).map((r) => [r.runId, r]));
  assert.equal(byId['demo-100'].account, 'me@example.com');
  assert.equal(byId['demo-200'].account, null);
  assert.equal(byId['preview-300'].account, null);
});

test('run() returns the record and what each node emitted', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const run = await new AutomationService(root, CODE_ROOT).run('demo', 'demo-100');
  assert.equal(run.source, 'live');
  assert.equal(run.record.nodes.one.status, 'ok');
  assert.deepEqual(run.outputs.nodes.one.output, { n: 1 });
});

test('run() returns journal.json for a PREVIEW run and null for a live one', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const dir = path.join(resolveAutomationsDir(root), '.previews', 'demo', 'preview-300');
  const body = { runId: 'preview-300', journal: { llmCalls: [{ node: 'one', kind: 'ask', prompt: 'RENDERED' }] } };
  fs.writeFileSync(path.join(dir, 'journal.json'), JSON.stringify(body), 'utf8');
  const svc = new AutomationService(root, CODE_ROOT);
  assert.deepEqual((await svc.run('demo', 'preview-300')).journal, body.journal);
  // A live run is never captured, even if a stray file sits there.
  const live = path.join(root, 'TASKS', 'Personal', 'demo-task_output', '2026-09-25', 'runs', 'demo-100');
  fs.writeFileSync(path.join(live, 'journal.json'), JSON.stringify(body), 'utf8');
  assert.equal((await svc.run('demo', 'demo-100')).journal, null);
});

test('a preview recorded before journals existed has journal null', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  assert.equal((await new AutomationService(root, CODE_ROOT).run('demo', 'preview-300')).journal, null);
});

test('a run recorded before outputs were captured says so: outputs is NULL, not empty', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const run = await new AutomationService(root, CODE_ROOT).run('demo', 'demo-200');
  assert.equal(run.outputs, null);
});

test('another automation\'s run is a 404 here, and a malformed run id a 400', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const svc = new AutomationService(root, CODE_ROOT);
  await assert.rejects(svc.run('demo', 'other-1'), (err) => err.status === 404);
  await assert.rejects(svc.run('demo', '../other-1'), (err) => err.status === 400);
});

test('the previews directory is never listed as an automation', async (t) => {
  const root = tempRoot(t);
  seedRunsFixture(root);
  const list = await new AutomationService(root, CODE_ROOT).list();
  assert.deepEqual(list.map((a) => a.name), ['demo']);
});

test('GET /:name/runs and /:name/runs/:runId serve the same answers', async (t) => {
  const { root, get } = harness(t);
  seedRunsFixture(root);
  const list = await (await get('/demo/runs')).json();
  assert.equal(list.length, 3);
  const one = await get('/demo/runs/preview-300');
  assert.equal(one.status, 200);
  assert.equal((await one.json()).outputs.nodes.one.output, 'P');
  assert.equal((await get('/demo/runs/other-1')).status, 404);
});

// ---------------------------------------------------------------------------
// configSchema on the WRITE path (D, 2026-09-26)
// ---------------------------------------------------------------------------

const DESCRIBED = (days) => ({
  id: 'demo',
  label: 'Demo automation',
  uses: ['notify'],
  nodes: [
    { id: 'wake', kind: 'trigger' },
    {
      id: 'one', kind: 'step',
      config: { historyDays: days },
      configSchema: { historyDays: { label: 'History', unit: 'days', min: 1, max: 365, integer: true } },
    },
  ],
  edges: [{ from: 'wake', to: 'one' }],
});

test('a save with a value OUTSIDE its declared range is 422 naming the key, and nothing is written', async (t) => {
  // The browser refuses this first; the server is the guarantee, because a rule
  // only the client keeps is an affordance.
  const { root, put } = harness(t);
  seedSplit(root, 'demo', DESCRIBED(30), BODY);
  const before = graphBytes(root, 'demo');
  const { mtimeMs } = await new AutomationService(root, CODE_ROOT).graph('demo');
  const { id, ...doc } = DESCRIBED(0);

  const res = await put('/demo/graph', { ...doc, expectedMtimeMs: mtimeMs });
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /config\.historyDays is 0, below its min of 1/);
  assert.equal(graphBytes(root, 'demo'), before);
});

test('a valid save KEEPS configSchema in graph.json', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', DESCRIBED(30), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const { mtimeMs } = await svc.graph('demo');
  const { id, ...doc } = DESCRIBED(60);

  const saved = await svc.writeGraph('demo', { ...doc, expectedMtimeMs: mtimeMs });
  assert.equal(saved.graph.nodes[1].config.historyDays, 60);
  assert.equal(saved.graph.nodes[1].configSchema.historyDays.label, 'History');
  assert.match(graphBytes(root, 'demo'), /"configSchema"/);
});

// ---------------------------------------------------------------------------
// layout -- node positions, kept OUT of graph.json (2026-09-26)
//
// Positions are presentation: the engine never reads them, a drag must not run
// the load check, and graph.json must stay a no-op diff when only a node moved.
// ---------------------------------------------------------------------------

test('saved positions come back on the graph, and graph.json is untouched by a drag', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const before = graphBytes(root, 'demo');

  await svc.writeLayout('demo', { positions: { wake: { x: 10, y: 20 }, one: { x: 300, y: 20 } } });
  assert.equal(graphBytes(root, 'demo'), before);
  assert.deepEqual((await svc.graph('demo')).positions, { wake: { x: 10, y: 20 }, one: { x: 300, y: 20 } });
});

test('with no layout saved, positions are NULL -- the canvas lays the graph out itself', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  assert.equal((await new AutomationService(root, CODE_ROOT).graph('demo')).positions, null);
});

test('a position for a node that does not exist, or that is not a finite point, is refused', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  await assert.rejects(svc.writeLayout('demo', { positions: { ghost: { x: 1, y: 1 } } }), (err) => err.status === 422);
  await assert.rejects(svc.writeLayout('demo', { positions: { one: { x: 'a', y: 1 } } }), (err) => err.status === 400);
});

test('a MODULE automation has no layout to write -- 409', async (t) => {
  const root = tempRoot(t);
  createAutomation({ dataRoot: root, codeRoot: CODE_ROOT, template: 'daily-brief' });
  await assert.rejects(new AutomationService(root, CODE_ROOT).writeLayout('daily-brief', { positions: {} }), (err) => err.status === 409);
});

test('a tidy saves its DIRECTION with the positions, and a later drag keeps it', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  assert.equal((await svc.graph('demo')).direction, null);

  await svc.writeLayout('demo', { positions: { one: { x: 1, y: 2 } }, direction: 'RIGHT' });
  assert.equal((await svc.graph('demo')).direction, 'RIGHT');

  // A drag sends positions only; the cards' port sides must not revert.
  await svc.writeLayout('demo', { positions: { one: { x: 9, y: 9 } } });
  const doc = await svc.graph('demo');
  assert.equal(doc.direction, 'RIGHT');
  assert.deepEqual(doc.positions, { one: { x: 9, y: 9 } });

  await assert.rejects(svc.writeLayout('demo', { positions: {}, direction: 'UP' }), (err) => err.status === 400);
});

test('a layout.json from before directions existed (a flat map of positions) still reads', async (t) => {
  const root = tempRoot(t);
  const dir = seedSplit(root, 'demo', ONE_STEP(), BODY);
  fs.writeFileSync(path.join(dir, 'layout.json'), JSON.stringify({ one: { x: 3, y: 4 } }));
  const doc = await new AutomationService(root, CODE_ROOT).graph('demo');
  assert.deepEqual(doc.positions, { one: { x: 3, y: 4 } });
  assert.equal(doc.direction, null);
});

test('PUT /:name/layout writes it', async (t) => {
  const { root, put } = harness(t);
  seedSplit(root, 'demo', ONE_STEP(), BODY);
  const res = await put('/demo/layout', { positions: { one: { x: 5, y: 6 } } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).positions, { one: { x: 5, y: 6 } });
});

// ---------------------------------------------------------------------------
// Node `type` (behaviour) -- Phase 1A
// ---------------------------------------------------------------------------

const TYPED = () => ({
  ...ONE_STEP(),
  nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step', type: 'set' }],
});

function typedBody(mtimeMs, one) {
  return saveBody(mtimeMs, { nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step', ...one }] });
}

test('a save carries a node `type` through untouched', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', TYPED(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const before = await svc.graph('demo');
  await svc.writeGraph('demo', typedBody(before.mtimeMs, { type: 'set', label: 'Renamed' }));
  const one = (await svc.graph('demo')).graph.nodes.find((n) => n.id === 'one');
  assert.equal(one.type, 'set');
  assert.match(graphBytes(root, 'demo'), /"type": "set"/);
});

test('a kept id may not CHANGE, ADD or DROP its `type` -- 409, nothing written', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', TYPED(), BODY);
  const svc = new AutomationService(root, CODE_ROOT);
  const before = await svc.graph('demo');
  const bytes = graphBytes(root, 'demo');
  for (const one of [{ type: 'if' }, {}]) {
    await assert.rejects(
      svc.writeGraph('demo', typedBody(before.mtimeMs, one)),
      (e) => e.status === 409 && /"one"/.test(e.message) && /type/.test(e.message),
      JSON.stringify(one),
    );
  }
  assert.equal(graphBytes(root, 'demo'), bytes);

  const bare = tempRoot(t);
  seedSplit(bare, 'demo', ONE_STEP(), BODY);
  const svc2 = new AutomationService(bare, CODE_ROOT);
  const b2 = await svc2.graph('demo');
  await assert.rejects(
    svc2.writeGraph('demo', typedBody(b2.mtimeMs, { type: 'set' })),
    (e) => e.status === 409 && /"one"/.test(e.message) && /type/.test(e.message),
  );
});

test('plan(): carries every CHANGE-ME placeholder, and the text names the node by label with its id', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'holes', { ...ONE_STEP('holes'), uses: [], nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'tell', kind: 'step', type: 'notify', label: 'Tell the owner', config: { text: 'CHANGE-ME: what to say' } },
  ], edges: [{ from: 'wake', to: 'tell' }] }, BODY);
  const plan = await new AutomationService(root, CODE_ROOT).plan('holes');
  assert.deepEqual(plan.placeholders, [{ node: 'tell', label: 'Tell the owner', setting: 'text', value: 'CHANGE-ME: what to say' }]);
  assert.match(plan.text, /NOT READY -- fill these before arming/);
  assert.match(plan.text, /Tell the owner \[tell\]/);
});

test('plan(): a graph with no placeholder answers an empty list', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'clean', { ...ONE_STEP('clean'), uses: [], nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'tell', kind: 'step', type: 'notify', config: { text: 'hello' } },
  ], edges: [{ from: 'wake', to: 'tell' }] }, BODY);
  assert.deepEqual((await new AutomationService(root, CODE_ROOT).plan('clean')).placeholders, []);
});
