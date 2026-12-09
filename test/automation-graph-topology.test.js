/**
 * E2 -- topology writes through `PUT /api/automations/:name/graph`.
 *
 * WHAT IS AT STAKE: a canvas that can add, remove and connect nodes can produce a
 * graph that parses and does not RUN -- a step with no body, a node that reuses
 * an id with spent idempotency keys, an id the run record will refuse at start.
 * So a save that changes the node set or the edges runs E1's check (typecheck +
 * the real loader, child process, throwaway copy) on the CANDIDATE graph, and
 * every refusal leaves graph.json byte-for-byte as it was.
 *
 * Hand-seeded fixture in a temp root: wake -> one -> two, and bodies.ts exports
 * `one`, `two` and `three` (a body with no node yet -- "code first").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';
import { resolveAutomationForms, resolveAutomationSplitDir, resolveAutomationsDir } from '../scripts/core/automation-paths.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const GRAPH = {
  id: 'demo',
  label: 'Demo',
  // `agent:pi` is declared so the agent-step test can add one; `uses` cannot
  // change through a save, so the fixture has to start with it.
  uses: ['agent:pi'],
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'one', kind: 'step' },
    { id: 'two', kind: 'step', config: { n: 2 } },
  ],
  edges: [{ from: 'wake', to: 'one' }, { from: 'one', to: 'two' }],
};

const BODIES = 'export default () => ({\n  one: async () => 1,\n  two: async () => 2,\n  three: async () => 3,\n});\n';

function seed(t, bodies = BODIES) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topology-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
  const dir = resolveAutomationSplitDir(root, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(GRAPH, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  const forms = resolveAutomationForms(root, 'demo');
  return { root, graphFile: forms.graphFile, svc: new AutomationService(root, CODE_ROOT) };
}

/** A save of `nodes`/`edges` against the file as it is now. */
async function save(svc, graphFile, nodes, edges) {
  const { mtimeMs } = await svc.graph('demo');
  assert.equal(mtimeMs, fs.statSync(graphFile).mtimeMs);
  return svc.writeGraph('demo', { label: 'Demo', uses: GRAPH.uses, nodes, edges, expectedMtimeMs: mtimeMs });
}

test('CODE FIRST: placing an existing body as a new step and wiring it saves', async (t) => {
  const { svc, graphFile } = seed(t);
  const saved = await save(svc, graphFile,
    [...GRAPH.nodes, { id: 'three', kind: 'step' }],
    [...GRAPH.edges, { from: 'two', to: 'three' }]);
  assert.ok(saved.graph.nodes.some((n) => n.id === 'three'));
  assert.ok(saved.graph.edges.some((e) => e.from === 'two' && e.to === 'three'));
});

test('a new step with NO body is refused by the loader, naming it, and nothing is written', async (t) => {
  const { svc, graphFile } = seed(t);
  const before = fs.readFileSync(graphFile, 'utf8');
  await assert.rejects(
    save(svc, graphFile, [...GRAPH.nodes, { id: 'four', kind: 'step' }], [...GRAPH.edges, { from: 'two', to: 'four' }]),
    (err) => err.status === 422 && err.problems?.some((p) => p.kind === 'load' && /"four"/.test(p.message)),
  );
  assert.equal(fs.readFileSync(graphFile, 'utf8'), before);
});

test('an AGENT step -- step + config.agent + model attachment + model edge -- needs no body and saves', async (t) => {
  // The exact shape the canvas's "Add node > Agent step" produces. If the loader
  // ever stops accepting it, the menu item would create unsaveable nodes.
  const { svc, graphFile } = seed(t);
  const saved = await save(svc, graphFile,
    [
      ...GRAPH.nodes,
      { id: 'ask', kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: 'Summarise.' } } },
      { id: 'ask-model', kind: 'attachment', config: { harness: 'pi', model: null } },
    ],
    [...GRAPH.edges, { from: 'two', to: 'ask' }, { from: 'ask-model', to: 'ask', kind: 'model' }]);
  assert.ok(saved.graph.nodes.some((n) => n.id === 'ask'));
});

test('a kept id may not change KIND -- its idempotency keys would carry over', async (t) => {
  const { svc, graphFile } = seed(t);
  const before = fs.readFileSync(graphFile, 'utf8');
  await assert.rejects(
    save(svc, graphFile,
      [GRAPH.nodes[0], GRAPH.nodes[1], { id: 'two', kind: 'merge', config: { n: 2 } }],
      GRAPH.edges),
    (err) => err.status === 409 && /"two".*step.*merge/.test(err.message),
  );
  assert.equal(fs.readFileSync(graphFile, 'utf8'), before);
});

test('a NEW id with a character the run record refuses is 422 at save, not at 04:00', async (t) => {
  const { svc, graphFile } = seed(t);
  await assert.rejects(
    save(svc, graphFile, [...GRAPH.nodes, { id: 'bad/id', kind: 'merge' }], [...GRAPH.edges, { from: 'two', to: 'bad/id' }]),
    (err) => err.status === 422 && /bad\/id/.test(err.message),
  );
});

test('removing a node keeps its body and WARNS that bodies.ts still exports it', async (t) => {
  const { root, svc, graphFile } = seed(t);
  const bodiesBefore = fs.readFileSync(resolveAutomationForms(root, 'demo').bodiesFile, 'utf8');
  const saved = await save(svc, graphFile, [GRAPH.nodes[0], GRAPH.nodes[1]], [GRAPH.edges[0]]);
  assert.ok(!saved.graph.nodes.some((n) => n.id === 'two'));
  assert.equal(fs.readFileSync(resolveAutomationForms(root, 'demo').bodiesFile, 'utf8'), bodiesBefore);
  assert.ok(saved.warnings?.some((w) => /"two"/.test(w)), `warnings: ${JSON.stringify(saved.warnings)}`);
  // `three` was never a node, so removing `two` must not start warning about it.
  assert.ok(!saved.warnings.some((w) => /"three"/.test(w)));
});

test('a CONFIG-ONLY save does not run the check -- it passes even with a broken bodies.ts', async (t) => {
  // Config values are read by bodies at run time, not by the loader, so gating a
  // value edit on the whole file would block it for an unrelated reason.
  const { svc, graphFile } = seed(t, 'export default () => ({ one: async () => { this is not valid } });\n');
  const saved = await save(svc, graphFile,
    [GRAPH.nodes[0], GRAPH.nodes[1], { id: 'two', kind: 'step', config: { n: 3 } }], GRAPH.edges);
  assert.equal(saved.graph.nodes.find((n) => n.id === 'two').config.n, 3);
});

test('...while a TOPOLOGY save with that same broken bodies.ts is refused', async (t) => {
  const { svc, graphFile } = seed(t, 'export default () => ({ one: async () => { this is not valid } });\n');
  await assert.rejects(
    save(svc, graphFile, [GRAPH.nodes[0], GRAPH.nodes[1]], [GRAPH.edges[0]]),
    (err) => err.status === 422 && err.problems?.length > 0,
  );
});

test('an agent step on a harness `uses` does not list is ACCEPTED: the harness is derived, and the plan carries it', async (t) => {
  // This used to be refused ("uses does not declare agent:claude-code") because the host
  // only checked the declaration when the step CALLED it. Since Phase 3 the loader DERIVES
  // `agent:<harness>` from the step's model attachment (`nodes/registry.ts#derivedActions`),
  // so the effective `uses` always covers it; the FILE's `uses` still cannot change through a
  // save, and the plan hash makes the owner re-approve the added agent.
  const { svc, graphFile } = seed(t);
  await save(svc, graphFile,
    [
      ...GRAPH.nodes,
      { id: 'ask', kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: 'Summarise.' } } },
      { id: 'ask-model', kind: 'attachment', config: { harness: 'claude-code', model: null } },
    ],
    [...GRAPH.edges, { from: 'two', to: 'ask' }, { from: 'ask-model', to: 'ask', kind: 'model' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(graphFile, 'utf8')).uses, GRAPH.uses, 'the declared list is untouched');
  assert.ok((await svc.plan('demo')).uses.includes('agent:claude-code'), 'the effective uses carries the harness');
});

test('a graph changed DURING the topology check is not overwritten -- 409', async (t) => {
  const { svc, graphFile } = seed(t);
  const { mtimeMs } = await svc.graph('demo');
  const saving = svc.writeGraph('demo', {
    label: 'Demo', uses: GRAPH.uses, expectedMtimeMs: mtimeMs,
    nodes: [...GRAPH.nodes, { id: 'three', kind: 'step' }], edges: [...GRAPH.edges, { from: 'two', to: 'three' }],
  });
  await new Promise((r) => setTimeout(r, 300));
  const theirs = JSON.stringify({ ...GRAPH, label: 'Changed elsewhere' }, null, 2);
  fs.writeFileSync(graphFile, theirs, 'utf8');
  await assert.rejects(saving, (err) => err.status === 409);
  assert.equal(fs.readFileSync(graphFile, 'utf8'), theirs);
});

test('DETACHING config.agent from a step with no body is refused at save, even though no edge moved', async (t) => {
  // A config-only save skips the load check, and `agent` is exempt from the
  // key-set guard -- so this saved and failed only when the run started.
  const { svc, graphFile } = seed(t, 'export default () => ({ one: async () => 1, two: async () => 2 });\n');
  const agentNodes = [
    ...GRAPH.nodes,
    { id: 'ask', kind: 'step', config: { agent: { access: 'read-only', cwd: null, prompt: 'Summarise.' } } },
    { id: 'ask-model', kind: 'attachment', config: { harness: 'pi', model: null } },
  ];
  const agentEdges = [...GRAPH.edges, { from: 'two', to: 'ask' }, { from: 'ask-model', to: 'ask', kind: 'model' }];
  await save(svc, graphFile, agentNodes, agentEdges);
  const before = fs.readFileSync(graphFile, 'utf8');
  await assert.rejects(
    save(svc, graphFile, agentNodes.map((n) => (n.id === 'ask' ? { id: 'ask', kind: 'step', config: {} } : n)), agentEdges),
    (err) => err.status === 422 && err.problems?.some((p) => /"ask"/.test(p.message)),
  );
  assert.equal(fs.readFileSync(graphFile, 'utf8'), before);
});
