/**
 * Phase 3 A.4: the graph-save rules for TYPED nodes, and the preview argv.
 *
 * A typed node's config keys are fixed by its TYPE, so the "key set is not editable"
 * rule (which protects `bodies.ts` reading `ctx.config.<key>` by name) no longer
 * applies to it -- but a save that changes a typed node's config or outputs must still
 * pass the child-process load check, which is what enforces the type's settings. Each
 * test pairs an accepted save with the refused one that proves the check ran.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

import { AutomationService, previewArgv } from '../scripts/dashboard/server/lib/automation-service.js';
import { resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { CODE_ROOT, NOTIFY_GRAPH, closeServers, seedSplit, serve, tempRoot } from './helpers/automation-api.js';

after(closeServers);

const graphFile = (root) => path.join(resolveAutomationSplitDir(root, 'demo'), 'graph.json');

/** The write body for `doc`, replacing nodes (and optionally edges). */
function body(doc, nodes, edges = doc.graph.edges) {
  return { label: doc.label, uses: doc.uses, nodes, edges, expectedMtimeMs: doc.mtimeMs };
}

async function typedRoot(t, graph = NOTIFY_GRAPH('demo')) {
  const root = tempRoot(t);
  seedSplit(root, 'demo', graph);
  const svc = new AutomationService(root, CODE_ROOT);
  return { root, svc, doc: await svc.graph('demo') };
}

test('a TYPED node may drop an optional setting: the key-set rule does not apply, the load check passes it', async (t) => {
  const { root, svc, doc } = await typedRoot(t);
  const nodes = doc.graph.nodes.map((n) => (n.id === 'tell' ? { ...n, config: { text: 'hello' } } : n));
  await svc.writeGraph('demo', body(doc, nodes));
  const saved = await svc.graph('demo');
  assert.deepEqual(saved.graph.nodes.find((n) => n.id === 'tell').config, { text: 'hello' });
  assert.ok(!fs.readFileSync(graphFile(root), 'utf8').includes('"key"'));
});

test('a TYPED node may ADD a setting its type has (key set is the type\'s, not the file\'s)', async (t) => {
  const { svc, doc } = await typedRoot(t, {
    ...NOTIFY_GRAPH('demo'),
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'tell', kind: 'step', type: 'notify', config: { text: 'hello' } },
    ],
  });
  const nodes = doc.graph.nodes.map((n) => (n.id === 'tell' ? { ...n, config: { text: 'hello', key: '{{ trigger }}' } } : n));
  await svc.writeGraph('demo', body(doc, nodes));
  assert.equal((await svc.graph('demo')).graph.nodes.find((n) => n.id === 'tell').config.key, '{{ trigger }}');
});

test('a TYPED key the type does not have is refused by the LOAD CHECK (422), and nothing is written', async (t) => {
  const { root, svc, doc } = await typedRoot(t);
  const before = fs.readFileSync(graphFile(root), 'utf8');
  const nodes = doc.graph.nodes.map((n) => (n.id === 'tell' ? { ...n, config: { ...n.config, bogus: 1 } } : n));
  await assert.rejects(
    svc.writeGraph('demo', body(doc, nodes)),
    (e) => e.status === 422 && /unknown setting "bogus"/.test(e.problems.map((p) => p.message).join(' ')),
  );
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before);
});

test('a TYPED value-only change ALSO takes the load check: an emptied required setting is refused', async (t) => {
  const { root, svc, doc } = await typedRoot(t);
  const before = fs.readFileSync(graphFile(root), 'utf8');
  const nodes = doc.graph.nodes.map((n) => (n.id === 'tell' ? { ...n, config: { ...n.config, text: '' } } : n));
  await assert.rejects(svc.writeGraph('demo', body(doc, nodes)), (e) => e.status === 422 && /must not be empty/.test(JSON.stringify(e.problems)));
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before);
});

test('an UNTYPED node still may not change its config key set (409), exactly as before', async (t) => {
  const { root, svc, doc } = await typedRoot(t, {
    id: 'demo', label: 'Demo', uses: ['notify'],
    nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'one', kind: 'step', config: { a: 1 } }],
    edges: [{ from: 'wake', to: 'one' }],
  });
  fs.writeFileSync(path.join(resolveAutomationSplitDir(root, 'demo'), 'bodies.ts'), 'export default () => ({ one: async () => 1 });\n', 'utf8');
  const fresh = await svc.graph('demo');
  const before = fs.readFileSync(graphFile(root), 'utf8');
  const nodes = fresh.graph.nodes.map((n) => (n.id === 'one' ? { ...n, config: { a: 1, b: 2 } } : n));
  await assert.rejects(svc.writeGraph('demo', body(fresh, nodes)), (e) => e.status === 409 && /adds \[b\]/.test(e.message));
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before);
  assert.ok(doc);
});

test('`decide` outputs (its choices) may change on a save; fewer than two is refused by the load check', async (t) => {
  const decideGraph = {
    id: 'demo', label: 'Demo', uses: [],
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'pick', kind: 'branch', type: 'decide', outputs: ['yes', 'no'], config: { prompt: 'Is it urgent?' } },
      { id: 'tell', kind: 'step', type: 'notify', config: { text: 'urgent' } },
    ],
    edges: [{ from: 'wake', to: 'pick' }, { from: 'pick', to: 'tell', port: 0 }],
  };
  const { root, svc, doc } = await typedRoot(t, decideGraph);
  const three = doc.graph.nodes.map((n) => (n.id === 'pick' ? { ...n, outputs: ['yes', 'no', 'maybe'] } : n));
  await svc.writeGraph('demo', body(doc, three));
  assert.deepEqual((await svc.graph('demo')).graph.nodes.find((n) => n.id === 'pick').outputs, ['yes', 'no', 'maybe']);

  const fresh = await svc.graph('demo');
  const before = fs.readFileSync(graphFile(root), 'utf8');
  const one = fresh.graph.nodes.map((n) => (n.id === 'pick' ? { ...n, outputs: ['yes'] } : n));
  await assert.rejects(svc.writeGraph('demo', body(fresh, one)), (e) => e.status === 422 && /at least two outputs/.test(JSON.stringify(e.problems)));
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before);
});

test('adding an AGENT step needs no hand-edited `uses`: agent:<harness> is derived, and the plan says so', async (t) => {
  const { root, svc, doc } = await typedRoot(t);
  const nodes = [
    ...doc.graph.nodes,
    { id: 'ask', kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: 'Summarise {{ trigger }}' } } },
    { id: 'ask.model', kind: 'attachment', config: { harness: 'pi', model: null } },
  ];
  const edges = [...doc.graph.edges, { from: 'tell', to: 'ask' }, { from: 'ask.model', to: 'ask', kind: 'model' }];
  await svc.writeGraph('demo', body(doc, nodes, edges));

  const onDisk = JSON.parse(fs.readFileSync(graphFile(root), 'utf8'));
  assert.deepEqual(onDisk.uses, [], 'the FILE still declares nothing: uses cannot change through a save');
  const plan = await svc.plan('demo');
  assert.ok(plan.uses.includes('agent:pi'), `effective uses: ${plan.uses.join(', ')}`);
  assert.match(plan.text, /agent/i);
});

test('an agent step with NO harness attachment is refused by the load check, by name', async (t) => {
  const { root, svc, doc } = await typedRoot(t);
  const before = fs.readFileSync(graphFile(root), 'utf8');
  const nodes = [...doc.graph.nodes, { id: 'ask', kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: 'p' } } }];
  await assert.rejects(
    svc.writeGraph('demo', body(doc, nodes, [...doc.graph.edges, { from: 'tell', to: 'ask' }])),
    (e) => e.status === 422 && /names no harness/.test(e.message + JSON.stringify(e.problems)),
  );
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before);
});

test('the preview child is started with Node ExperimentalWarning disabled, so its log tail carries only the preview', () => {
  // The job log merges the child's stdout and stderr; Node's "SQLite is an
  // experimental feature" notice landed in the owner's preview form (browser pass
  // 2026-09-29). Silenced at the source, not filtered at display.
  const args = previewArgv(CODE_ROOT, 'demo', 'preview-1', {});
  assert.equal(args[0], '--disable-warning=ExperimentalWarning');
});

test('POST /:name/preview passes `agents` only when it is exactly true; llm and agents are independent', () => {
  const base = previewArgv(CODE_ROOT, 'demo', 'preview-1', {});
  assert.ok(!base.includes('--agents') && !base.includes('--llm'), 'both default OFF: a preview is free');
  assert.ok(previewArgv(CODE_ROOT, 'demo', 'preview-1', { agents: true }).includes('--agents'));
  assert.ok(!previewArgv(CODE_ROOT, 'demo', 'preview-1', { agents: true }).includes('--llm'));
  assert.ok(previewArgv(CODE_ROOT, 'demo', 'preview-1', { llm: true }).includes('--llm'));
  assert.ok(!previewArgv(CODE_ROOT, 'demo', 'preview-1', { llm: true }).includes('--agents'));
  assert.ok(!previewArgv(CODE_ROOT, 'demo', 'preview-1', { agents: 'yes' }).includes('--agents'), 'a truthy string is not consent to spend');
  const full = previewArgv(CODE_ROOT, 'demo', 'preview-2', { until: 'tell', account: 'me@example.com', llm: true, agents: true }, 'E:/p/event.json');
  assert.deepEqual(full.slice(4), ['demo', '--run-id=preview-2', '--until=tell', '--account=me@example.com', '--llm', '--agents', '--payload=E:/p/event.json']);
});

test('the route hands `agents: true` to the service and defaults it off', async (t) => {
  const root = tempRoot(t);
  seedSplit(root, 'demo', NOTIFY_GRAPH('demo'));
  const api = serve(root);
  // `until` names a missing node: refused (422) AFTER the body is read, so this proves the
  // route parses the flag without starting anything that could spend.
  const res = await api.post('/demo/preview', { until: 'ghost', agents: true });
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /no node by that id/);
  const none = await api.get('/demo/preview-job');
  assert.equal(none.status, 200, 'no job is an ANSWER, not a missing route (a 404 is a console error on every poll)');
  assert.equal(await none.json(), null, 'no job was left behind by the refusal');
});

// ---- retry (n8n parity T1-UI): the field round-trips, and the host refusal reaches the save --------

test('a RETRY set on a step is written to graph.json, and clearing it removes the field', async (t) => {
  const { root, svc, doc } = await typedRoot(t);
  const withRetry = doc.graph.nodes.map((n) => (n.id === 'tell' ? { ...n, retry: { max: 2, waitMs: 5000 } } : n));
  await svc.writeGraph('demo', body(doc, withRetry));
  assert.deepEqual(JSON.parse(fs.readFileSync(graphFile(root), 'utf8')).nodes.find((n) => n.id === 'tell').retry, { max: 2, waitMs: 5000 });

  const saved = await svc.graph('demo');
  assert.deepEqual(saved.graph.nodes.find((n) => n.id === 'tell').retry, { max: 2, waitMs: 5000 });
  const cleared = saved.graph.nodes.map((n) => {
    const { retry: _gone, ...rest } = n;
    return n.id === 'tell' ? rest : n;
  });
  await svc.writeGraph('demo', body(saved, cleared));
  assert.ok(!('retry' in JSON.parse(fs.readFileSync(graphFile(root), 'utf8')).nodes.find((n) => n.id === 'tell')));
});

test('a RETRY on a node that is not safe to repeat is refused by the load check (422) with the host sentence, and nothing is written', async (t) => {
  const { root, svc, doc } = await typedRoot(t, {
    id: 'demo', label: 'Demo', uses: [],
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'make-event', kind: 'step', type: 'google', config: { command: 'calendar-create', args: { summary: 'x' } } },
    ],
    edges: [{ from: 'wake', to: 'make-event' }],
  });
  const before = fs.readFileSync(graphFile(root), 'utf8');
  const nodes = doc.graph.nodes.map((n) => (n.id === 'make-event' ? { ...n, retry: { max: 2, waitMs: 0 } } : n));
  await assert.rejects(
    svc.writeGraph('demo', body(doc, nodes)),
    (e) => e.status === 422 && /node "make-event" cannot retry: google:calendar-create is not safe to repeat/.test(e.message),
  );
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before);
});
