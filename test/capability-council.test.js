import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import councilsRouter from '../scripts/dashboard/server/routes/orchestration/councils.js';
import councilCapability, { mapCouncilStatus } from '../scripts/dashboard/server/lib/capabilities/council.js';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';

// Real router mounted on a throwaway data root (never the live D:\ExSecAI-Data
// root). NOTHING in this file calls POST /:id/start against the real router --
// that fires council-service.js#_startRun, which spawns a real seat backend
// and burns real model tokens. Real-router coverage is limited to actions the
// engine cannot reach while no council is running: list, get, stop (on an
// idle council, a no-op), inject (409 with nothing running). The 'spend'
// actions (convene, start) are proved instead against a RECORDING fake api
// that never touches the router, per the task's explicit ban on starting a
// real council in a test.

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures', 'capabilities', 'council');

function readFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(fixturesDir, `${name}.json`), 'utf8'));
}

/** Write a council fixture straight onto disk, bypassing the store's create (which slugifies a NEW id/folder) so the fixture keeps its own id. */
function plantCouncil(dataRoot, name) {
  const { council, messages } = readFixture(name);
  const folder = council.id.replace(/^council_/, '');
  const dir = path.join(dataRoot, 'COUNCILS', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'council.json'), JSON.stringify(council, null, 2));
  if (messages.length) {
    fs.writeFileSync(
      path.join(dir, 'messages.jsonl'),
      messages.map((m) => JSON.stringify(m)).join('\n') + '\n',
    );
  }
  return { folder, council };
}

function mkDataRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-council-'));
}

const servers = [];
function startServer(dataRoot) {
  const app = express();
  app.use(express.json());
  app.use('/api/councils', councilsRouter(dataRoot, {}));
  const server = app.listen(0);
  servers.push(server);
  const base = () => `http://127.0.0.1:${server.address().port}`;
  const api = async (method, p, body) => {
    const res = await fetch(`${base()}${p}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  };
  return { server, api };
}

after(() => { for (const s of servers) s.close(); });

function ctxFor(dataRoot, api) {
  return { api, projectRoot: dataRoot, dataRoot };
}

/** Recording fake api for 'spend' action tests: never touches a real router. */
function fakeApi(handlers) {
  const calls = [];
  const api = async (method, p, body) => {
    calls.push({ method, path: p, body });
    const handler = handlers[`${method} ${p}`] || handlers[p];
    if (handler) return typeof handler === 'function' ? handler(body) : handler;
    // A path with an id segment: try prefix match against handlers keyed with a trailing '*'.
    for (const [key, value] of Object.entries(handlers)) {
      if (key.endsWith('*') && `${method} ${p}`.startsWith(key.slice(0, -1))) {
        return typeof value === 'function' ? value(body) : value;
      }
    }
    throw new Error(`unexpected api call: ${method} ${p}`);
  };
  return { api, calls };
}

// ---------------------------------------------------------------------------
// Registration -- the module passes the real registry's checks (summary on
// every action, describe on every spend action, a job adapter, and every
// params schema inside validate.js's supported subset).
// ---------------------------------------------------------------------------

test('council module registers cleanly with the real capability registry', () => {
  const dataRoot = mkDataRoot();
  ensureWorkspace(dataRoot);
  const store = createCardStore({ dir: createWorkspaceContext(dataRoot).capabilitiesDir });
  const registry = createCapabilityRegistry({
    modules: [councilCapability], api: async () => ({}), cardStore: store, projectRoot: dataRoot, dataRoot,
  });
  const listed = registry.list().capabilities.find((c) => c.id === 'council');
  assert.ok(listed, 'council capability is listed');
  assert.deepEqual(listed.actions.map((a) => a.name).sort(), ['convene', 'get', 'inject', 'list', 'start', 'stop']);
});

test('mapCouncilStatus is exported and covers every real status', () => {
  assert.equal(mapCouncilStatus('idle'), 'submitted');
  assert.equal(mapCouncilStatus('running'), 'working');
  assert.equal(mapCouncilStatus('complete'), 'completed');
  assert.equal(mapCouncilStatus('failed'), 'failed');
  assert.equal(mapCouncilStatus('stopped'), 'canceled');
  assert.equal(mapCouncilStatus('something-unknown'), 'working');
});

// ---------------------------------------------------------------------------
// Read actions against the REAL router
// ---------------------------------------------------------------------------

test('council.list -- no councils yet', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const result = await councilCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.equal(result.text, 'No councils exist yet.');
});

test('council.list -- real router, real created councils', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const created = await api('POST', '/api/councils', {
    name: 'Real council one',
    question: 'Should we ship?',
    panel: [{ label: 'Optimist', persona: 'Argues the upside' }],
  });
  const result = await councilCapability.actions.list.run({}, ctxFor(dataRoot, api));
  assert.match(result.text, /1 council\(s\)/);
  assert.match(result.text, new RegExp(created.id));
  assert.match(result.text, /status=idle/);
});

test('council.get -- real router surfaces status and verdict text', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  plantCouncil(dataRoot, 'council-complete');
  const result = await councilCapability.actions.get.run({ id: 'council_fixture_complete' }, ctxFor(dataRoot, api));
  assert.match(result.text, /status=complete/);
  assert.match(result.text, /Verdict:/);
  assert.match(result.text, /Ship it\./);
});

test('council.get -- unknown id propagates the route\'s 404 message', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => councilCapability.actions.get.run({ id: 'nope' }, ctxFor(dataRoot, api)),
    /not found/i,
  );
});

test('council.stop -- write action, real router, idle council is a safe no-op', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const created = await api('POST', '/api/councils', {
    name: 'Stoppable',
    question: 'Q?',
    panel: [{ label: 'A', persona: 'p' }],
  });
  const result = await councilCapability.actions.stop.run({ id: created.id }, ctxFor(dataRoot, api));
  assert.match(result.text, /idle/);
});

test('council.inject -- write action, real router, 409 when nothing is running', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  const created = await api('POST', '/api/councils', {
    name: 'Not running',
    question: 'Q?',
    panel: [{ label: 'A', persona: 'p' }],
  });
  await assert.rejects(
    () => councilCapability.actions.inject.run({ id: created.id, message: 'hello' }, ctxFor(dataRoot, api)),
    /not running/i,
  );
});

test('council.inject -- message is required', async () => {
  const dataRoot = mkDataRoot();
  const { api } = startServer(dataRoot);
  await assert.rejects(
    () => councilCapability.actions.inject.run({ id: 'x', message: '  ' }, ctxFor(dataRoot, api)),
    /message is required/,
  );
});

// ---------------------------------------------------------------------------
// Spend actions -- RECORDING fake api only, never a real run
// ---------------------------------------------------------------------------

test('council.convene -- neither template nor seatCount: suggest-panel drives the full suggested panel', async () => {
  const suggested = { panel: [{ label: 'Optimist', persona: 'p' }, { label: 'Skeptic', persona: 'q' }] };
  const { api, calls } = fakeApi({
    'POST /api/councils/suggest-panel': suggested,
    'POST /api/councils': (body) => ({ id: 'council_new1', name: body.name }),
    'POST /api/councils/council_new1/start': () => ({ id: 'council_new1', status: 'running' }),
  });
  const result = await councilCapability.actions.convene.run(
    { question: 'Move to HQ?' },
    ctxFor('/does-not-matter', api),
  );
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'POST /api/councils/suggest-panel',
    'POST /api/councils',
    'POST /api/councils/council_new1/start',
  ]);
  assert.deepEqual(calls[1].body.panel, suggested.panel);
  assert.equal(calls[1].body.question, 'Move to HQ?');
  assert.equal(calls[1].body.name, 'Move to HQ?'); // defaults to question
  assert.deepEqual(result.job, { id: 'council_new1' });
  assert.match(result.text, /council_new1/);
});

test('council.convene -- seatCount calls suggest-panel and trims the panel', async () => {
  const suggested = { panel: [{ label: 'A', persona: 'a' }, { label: 'B', persona: 'b' }, { label: 'C', persona: 'c' }] };
  const { api, calls } = fakeApi({
    'POST /api/councils/suggest-panel': suggested,
    'POST /api/councils': (body) => ({ id: 'council_new2', name: body.name }),
    'POST /api/councils/council_new2/start': () => ({}),
  });
  await councilCapability.actions.convene.run({ question: 'Q?', seatCount: 2 }, ctxFor('/x', api));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'POST /api/councils/suggest-panel',
    'POST /api/councils',
    'POST /api/councils/council_new2/start',
  ]);
  assert.equal(calls[1].body.panel.length, 2);
  assert.deepEqual(calls[1].body.panel, suggested.panel.slice(0, 2));
});

test('council.convene -- template is passed through, no suggest-panel call', async () => {
  const { api, calls } = fakeApi({
    'POST /api/councils': (body) => ({ id: 'council_new3', name: body.name }),
    'POST /api/councils/council_new3/start': () => ({}),
  });
  await councilCapability.actions.convene.run({ question: 'Q?', template: 'career-panel' }, ctxFor('/x', api));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'POST /api/councils',
    'POST /api/councils/council_new3/start',
  ]);
  assert.equal(calls[0].body.template, 'career-panel');
  assert.equal(calls[0].body.panel, undefined);
});

test('council.convene -- a suggest-panel that returns nothing usable throws rather than creating an empty-panel council', async () => {
  const { api, calls } = fakeApi({
    'POST /api/councils/suggest-panel': { panel: [] },
  });
  await assert.rejects(
    () => councilCapability.actions.convene.run({ question: 'Q?' }, ctxFor('/x', api)),
    /Could not suggest a panel/,
  );
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /api/councils/suggest-panel']);
});

test('council.convene -- question is required', async () => {
  const { api } = fakeApi({});
  await assert.rejects(
    () => councilCapability.actions.convene.run({ question: '  ' }, ctxFor('/x', api)),
    /question is required/,
  );
});

test('council.convene -- describe() names the question and seat shape', () => {
  const text1 = councilCapability.actions.convene.describe({ question: 'Move to HQ?', seatCount: 2 });
  assert.match(text1, /Move to HQ\?/);
  assert.match(text1, /2 seat/);
  const text2 = councilCapability.actions.convene.describe({ question: 'Q?' });
  assert.match(text2, /suggested panel/);
  const text3 = councilCapability.actions.convene.describe({ question: 'Q?', template: 'career-panel' });
  assert.match(text3, /template "career-panel"/);
});

test('council.start -- spend action calls exactly the start route', async () => {
  const { api, calls } = fakeApi({
    'POST /api/councils/council_abc/start': () => ({ id: 'council_abc', status: 'running' }),
  });
  const result = await councilCapability.actions.start.run({ id: 'council_abc' }, ctxFor('/x', api));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/councils/council_abc/start');
  assert.deepEqual(result.job, { id: 'council_abc' });
});

test('council.start -- describe() warns about wiping the transcript', () => {
  const text = councilCapability.actions.start.describe({ id: 'council_abc' });
  assert.match(text, /council_abc/);
  assert.match(text, /wipes/);
});

// ---------------------------------------------------------------------------
// job.snapshot / job.watch -- read straight off disk, mapped from fixtures
// ---------------------------------------------------------------------------

test('job.snapshot -- idle maps to submitted, empty feed, no controls', async () => {
  const dataRoot = mkDataRoot();
  plantCouncil(dataRoot, 'council-idle');
  const snap = await councilCapability.job.snapshot('council_fixture_idle', { dataRoot });
  assert.equal(snap.status, 'submitted');
  assert.equal(snap.capability, 'council');
  assert.deepEqual(snap.feed, []);
  assert.deepEqual(snap.controls, []);
  assert.equal(snap.result, undefined);
  assert.equal(snap.page, '/councils/council_fixture_idle');
  assert.deepEqual(snap.progress, { done: 0, total: 3 });
});

test('job.snapshot -- running maps to working, carries the feed and stop/inject controls', async () => {
  const dataRoot = mkDataRoot();
  plantCouncil(dataRoot, 'council-running');
  const snap = await councilCapability.job.snapshot('council_fixture_running', { dataRoot });
  assert.equal(snap.status, 'working');
  assert.equal(snap.feed.length, 2);
  assert.equal(snap.feed[0].who, 'Optimist');
  assert.equal(snap.feed[0].text, 'This looks promising.');
  assert.deepEqual(snap.controls.map((c) => c.action).sort(), ['inject', 'stop']);
  assert.deepEqual(snap.progress, { done: 1, total: 3 });
});

test('job.snapshot -- complete maps to completed and carries the verdict as result', async () => {
  const dataRoot = mkDataRoot();
  plantCouncil(dataRoot, 'council-complete');
  const snap = await councilCapability.job.snapshot('council_fixture_complete', { dataRoot });
  assert.equal(snap.status, 'completed');
  assert.equal(snap.result.text, '## The call\nShip it.\n\n## Confidence\nHigh.');
  assert.deepEqual(snap.controls, []);
});

test('job.snapshot -- failed maps to failed', async () => {
  const dataRoot = mkDataRoot();
  plantCouncil(dataRoot, 'council-failed');
  const snap = await councilCapability.job.snapshot('council_fixture_failed', { dataRoot });
  assert.equal(snap.status, 'failed');
  assert.deepEqual(snap.controls, []);
});

test('job.snapshot -- stopped maps to canceled', async () => {
  const dataRoot = mkDataRoot();
  plantCouncil(dataRoot, 'council-stopped');
  const snap = await councilCapability.job.snapshot('council_fixture_stopped', { dataRoot });
  assert.equal(snap.status, 'canceled');
  assert.deepEqual(snap.controls, []);
});

test('job.snapshot -- unknown id throws', async () => {
  const dataRoot = mkDataRoot();
  await assert.rejects(
    () => councilCapability.job.snapshot('council_does_not_exist', { dataRoot }),
    /not found/i,
  );
});

test('job.snapshot -- feed messages are truncated at 2000 chars', async () => {
  const dataRoot = mkDataRoot();
  const { folder } = plantCouncil(dataRoot, 'council-running');
  const long = 'x'.repeat(2500);
  fs.appendFileSync(
    path.join(dataRoot, 'COUNCILS', folder, 'messages.jsonl'),
    JSON.stringify({ id: 'msg-long', speaker: 'seat-0-abcde', label: 'Optimist', round: 2, content: long, ts: '2026-09-02T00:03:00.000Z' }) + '\n',
  );
  const snap = await councilCapability.job.snapshot('council_fixture_running', { dataRoot });
  const last = snap.feed[snap.feed.length - 1];
  assert.equal(last.text.length, 2003); // 2000 chars + '...'
  assert.ok(last.text.endsWith('...'));
});

test('job.watch -- returns the council\'s folder, [] for an unknown id', () => {
  const dataRoot = mkDataRoot();
  const { folder } = plantCouncil(dataRoot, 'council-idle');
  const paths = councilCapability.job.watch('council_fixture_idle', { dataRoot });
  assert.deepEqual(paths, [path.join(dataRoot, 'COUNCILS', folder)]);
  assert.deepEqual(councilCapability.job.watch('nope', { dataRoot }), []);
});
