/**
 * Phase 6 A: `POST /api/automations/:name/draft` (the agent co-builder route).
 *
 * The route runs `draft-automation.js --json` as a CHILD process, so a fake model can
 * only reach it as a different script: `AutomationService`'s `draftScript` option
 * (a test seam; production passes nothing). The stub below runs the REAL
 * `draftAutomation` loop, prompt and load check with a scripted `ask`, and prints
 * the CLI's JSON line, so what is asserted here is the route's contract over the
 * real drafter -- 409, 422, shape, never-writes -- and not over a canned answer.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

import { CODE_ROOT, NOTIFY_GRAPH, closeServers, seedSplit, serve, tempRoot } from './helpers/automation-api.js';

after(closeServers);

const DRAFT_LIB = pathToFileURL(path.join(CODE_ROOT, 'scripts', 'supervisor', 'automation-draft.js')).href;

/** A one-file stand-in for `draft-automation.js`: real drafter, scripted model. */
function stubScript(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-stub-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'stub-draft.mjs');
  fs.writeFileSync(file, `
import fs from 'fs';
const [, , name, description, ...flags] = process.argv;
const gate = process.env.DRAFT_STUB_GATE;
while (gate && !fs.existsSync(gate)) await new Promise((r) => setTimeout(r, 25));
if (description.includes('EXPLODE')) {
  process.stdout.write(JSON.stringify({ ok: false, error: 'provider unreachable' }) + '\\n');
  process.exit(2);
}
const { draftAutomation } = await import(${JSON.stringify(DRAFT_LIB)});
const answers = JSON.parse(process.env.DRAFT_STUB_ANSWERS);
let n = 0;
const ask = async () => ({ text: JSON.stringify(answers[Math.min(n++, answers.length - 1)]), costUsd: 0.0125 });
const draft = await draftAutomation({ dataRoot: process.env.EXSECAI_DATA_DIR, codeRoot: ${JSON.stringify(CODE_ROOT)}, name, description, ask });
if (process.env.DRAFT_STUB_SEEN) fs.writeFileSync(process.env.DRAFT_STUB_SEEN, JSON.stringify({ description, flags }));
process.stdout.write(JSON.stringify({ ...draft, written: false }) + '\\n');
process.exit(draft.valid ? 0 : 1);
`, 'utf8');
  return file;
}

function env(t, vars) {
  const before = {};
  for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

const A = (graph, when) => (when === undefined ? { graph } : { graph, when });
const BLANK = (id) => ({ id, label: 'Blank', uses: [], nodes: [{ id: 'wake', kind: 'trigger' }], edges: [] });
const BAD = (id) => ({ id, label: 'Bad', uses: [], nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'x', kind: 'step', type: 'teleport', config: {} }], edges: [{ from: 'wake', to: 'x' }] });

function fixture(t, answers) {
  const root = tempRoot(t);
  const dir = seedSplit(root, 'demo', BLANK('demo'));
  env(t, { DRAFT_STUB_ANSWERS: JSON.stringify(answers) });
  const api = serve(root, { draftScript: stubScript(t) });
  return { root, dir, api, graphFile: path.join(dir, 'graph.json') };
}

test('a draft answers {graph, problems, costUsd, valid, effectiveUses, when, whenProblem} and writes NOTHING', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  const before = fs.readFileSync(f.graphFile, 'utf8');
  const res = await f.api.post('/demo/draft', { description: 'notify me' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['costUsd', 'effectiveUses', 'graph', 'problems', 'valid', 'when', 'whenProblem']);
  assert.equal(body.valid, true);
  assert.deepEqual(body.problems, []);
  assert.equal(body.costUsd, 0.0125);
  assert.deepEqual(body.graph.nodes.map((n) => n.id), ['wake', 'tell']);
  assert.equal(fs.readFileSync(f.graphFile, 'utf8'), before, 'the route never writes');
});

test('`graph` is the COMPILED flow-shaped graph, equal to what GET /graph returns once the candidate is saved', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  const body = await (await f.api.post('/demo/draft', { description: 'notify me' })).json();
  assert.ok(body.graph.edges.length > 0);
  for (const e of body.graph.edges) {
    assert.equal(typeof e.port, 'number', 'compiled edges carry port');
    assert.equal(typeof e.inputPort, 'number', 'compiled edges carry inputPort');
    assert.equal(e.kind, 'main');
  }
  assert.equal('document' in body, false, 'the raw document is the CLI field, not the route field');
  // The candidate the stub drafted, saved as the automation's own graph.json...
  fs.writeFileSync(f.graphFile, JSON.stringify(NOTIFY_GRAPH('demo')), 'utf8');
  const saved = await (await f.api.get('/demo/graph')).json();
  // ...compiles to exactly the graph the draft answered with.
  assert.deepEqual(body.graph, saved.graph);
});

test('a draft that fails the load check twice is a 200 with problems and valid false', async (t) => {
  const f = fixture(t, [A(BAD('demo'))]);
  const res = await f.api.post('/demo/draft', { description: 'do something odd' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.valid, false);
  assert.ok(body.problems.length > 0 && /teleport/.test(body.problems[0].message));
  assert.ok(body.graph, 'the best draft is still returned');
  assert.equal(body.costUsd, 0.025, 'draft turn plus one repair turn');
});

test('the description reaches the drafter verbatim, even when it starts with dashes; model becomes --model=', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  const seen = path.join(os.tmpdir(), `draft-seen-${process.pid}-${Date.now()}.json`);
  env(t, { DRAFT_STUB_SEEN: seen });
  t.after(() => fs.rmSync(seen, { force: true }));
  const res = await f.api.post('/demo/draft', { description: '--write everything', model: 'some/model' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(seen, 'utf8')), { description: '--write everything', flags: ['--json', '--model=some/model'] });
});

test('422: an empty, missing or non-string description, or a bad model; 400 a non-object body', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  for (const body of [{ description: '   ' }, {}, { description: 42 }, { description: 'x'.repeat(8001) }, { description: 'ok', model: '' }]) {
    const res = await f.api.post('/demo/draft', body);
    assert.equal(res.status, 422, JSON.stringify(body).slice(0, 60));
  }
  assert.equal((await f.api.post('/demo/draft', '[1]')).status, 400);
});

test('404 an unknown automation, 400 an unusable name, 422 a module automation', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  assert.equal((await f.api.post('/ghost/draft', { description: 'x' })).status, 404);
  assert.equal((await f.api.post('/..%2Fetc/draft', { description: 'x' })).status, 400);
  const modulePath = path.join(f.root, 'AUTOMATIONS', 'modish.ts');
  fs.writeFileSync(modulePath, 'export default {};\n');
  assert.equal((await f.api.post('/modish/draft', { description: 'x' })).status, 422);
});

test('409 while a draft for the same automation is running; the slot is freed after', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  const gate = path.join(os.tmpdir(), `draft-gate-${process.pid}-${Date.now()}`);
  env(t, { DRAFT_STUB_GATE: gate });
  t.after(() => fs.rmSync(gate, { force: true }));

  const first = f.api.post('/demo/draft', { description: 'first' });
  await new Promise((r) => setTimeout(r, 300));
  let second;
  try {
    second = await f.api.post('/demo/draft', { description: 'second' });
  } finally {
    // Released even when the 409 is missing, so a broken guard FAILS this test instead of hanging it.
    fs.writeFileSync(gate, 'go');
  }
  assert.equal(second.status, 409);
  assert.match((await second.json()).error, /already running/);
  assert.equal((await first).status, 200);
  assert.equal((await f.api.post('/demo/draft', { description: 'third' })).status, 200, 'the slot is released');
});

test('a drafter that cannot reach the model is a 502 naming why, and releases the slot', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'))]);
  const res = await f.api.post('/demo/draft', { description: 'EXPLODE' });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /provider unreachable/);
  assert.equal((await f.api.post('/demo/draft', { description: 'fine' })).status, 200);
});

test('a script that prints no verdict is a 500, never an empty draft', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', BLANK('demo'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-mute-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mute = path.join(dir, 'mute.mjs');
  fs.writeFileSync(mute, 'process.exit(0);\n');
  const api = serve(root, { draftScript: mute });
  const res = await api.post('/demo/draft', { description: 'x' });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /without a verdict/);
});

test('the route carries effectiveUses (declared + derived) and the validated when suggestion (item 8)', async (t) => {
  const when = { kind: 'schedule', schedule: 'daily at 9:00' };
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'), when)]);
  const body = await (await f.api.post('/demo/draft', { description: 'notify me daily' })).json();
  assert.deepEqual(body.when, when);
  assert.equal(body.whenProblem, null);
  assert.ok(Array.isArray(body.effectiveUses) && body.effectiveUses.includes('notify'), JSON.stringify(body.effectiveUses));
  // the same list the plan of the SAVED candidate reports
  fs.writeFileSync(f.graphFile, JSON.stringify(NOTIFY_GRAPH('demo')), 'utf8');
  const saved = await (await f.api.get('/demo/graph')).json();
  assert.deepEqual([...body.effectiveUses].sort(), [...saved.effectiveUses].sort());
});

test('an invalid when comes back null with whenProblem, and the draft is still valid', async (t) => {
  const f = fixture(t, [A(NOTIFY_GRAPH('demo'), { kind: 'schedule', schedule: 'whenever' })]);
  const body = await (await f.api.post('/demo/draft', { description: 'x' })).json();
  assert.equal(body.valid, true);
  assert.equal(body.when, null);
  assert.match(body.whenProblem, /trigger suggestion was dropped/);
});

test('a script answering a malformed effectiveUses or when is a 500, never passed on', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', BLANK('demo'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-badshape-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bad = path.join(dir, 'bad.mjs');
  fs.writeFileSync(bad, `process.stdout.write(JSON.stringify({ document: null, problems: [], costUsd: 0, valid: false, effectiveUses: 'notify', when: null, whenProblem: null }) + String.fromCharCode(10));`);
  const api = serve(root, { draftScript: bad });
  const res = await api.post('/demo/draft', { description: 'x' });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /unknown shape/);
});
