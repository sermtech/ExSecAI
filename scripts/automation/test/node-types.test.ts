/**
 * The four Wave 2A node types, built through the registry and RUN by the real
 * executor. The point of running them is the references: a unit test of `set`
 * proves `resolveValue` works, while only a run proves `{{ prep.items }}` reaches
 * a node three hops away and `{{ item }}` reaches a loop body.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, graphProblems, type NodeEnv } from '../src/nodes/registry.ts';

const EVENT = {
  id: 'e-1',
  at: '2026-06-15T12:00:00.000Z',
  payload: {
    people: [
      { name: 'Ann', age: 30, born: '1990-06-16' },
      { name: 'Bo', age: 12, born: '2014-12-01' },
      { name: 'Cy', age: 45, born: '1980-06-15' },
    ],
    empty: [],
  },
};

function env(reads: string[] = []): NodeEnv {
  const caps = {
    file: { read: async (p: string) => { reads.push(p); return 'RULES TEXT'; }, write: async () => { throw new Error('no'); }, list: async () => [] },
  } as unknown as AutomationCapabilities;
  return {
    caps,
    automationDir: 'AUTOMATIONS/demo',
    runDir: 'runs/r1',
    timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T16:00:00Z'),
    llmBackend: 'pi',
    onRunSuccess: () => undefined,
    updateState: async () => { throw new Error('unused'); },
    resolveDataPath: () => { throw new Error('unused'); },
    ...{},
  };
}

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });

async function run(graph: Graph, payload: unknown = EVENT.payload, reads: string[] = []) {
  assert.deepEqual(graphProblems(graph.id, graph, 'pi'), [], 'the fixture must itself be valid');
  const e = env(reads);
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, e) as Body;
  return execute({ id: graph.id, label: graph.id, decls: [], graph }, bodies, { ...EVENT, payload }, 'r-1');
}

test('set: fields resolve against the trigger, keep raw types for exact references, interpolate otherwise', async () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('prep', 'step', { type: 'set', config: { fields: { first: '{{ trigger.people[0].name }}', all: '{{ trigger.people }}', line: 'Hi {{ trigger.people[1].name }}, {{ today }}', literal: 7, nested: { k: '{{ trigger.people[2].age }}' } } } }),
    ],
    edges: [edge('wake', 'prep')],
  };
  const r = await run(g);
  const out = r.outputs['prep'] as Record<string, unknown>;
  assert.equal(out['first'], 'Ann');
  assert.equal((out['all'] as unknown[]).length, 3, 'a list stays a list');
  assert.equal(out['line'], 'Hi Bo, 2026-06-15');
  assert.equal(out['literal'], 7);
  assert.deepEqual(out['nested'], { k: 45 });
});

test('set: a reference to something missing fails the node, naming it', async () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [n('wake', 'trigger'), n('prep', 'step', { type: 'set', config: { fields: { x: '{{ trigger.nothing.here }}' } } })],
    edges: [edge('wake', 'prep')],
  };
  await assert.rejects(run(g), /trigger\.nothing\.here/);
});

test('set: a file reference is read through caps.file from the automation folder', async () => {
  const reads: string[] = [];
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [n('wake', 'trigger'), n('prep', 'step', { type: 'set', config: { fields: { rules: '{{ file "rules/important.md" | trim }}', folder: '{{ automation.folder }}', run: '{{ run.folder }}' } } })],
    edges: [edge('wake', 'prep')],
  };
  const r = await run(g, EVENT.payload, reads);
  assert.deepEqual(reads, ['AUTOMATIONS/demo/rules/important.md']);
  assert.deepEqual(r.outputs['prep'], { rules: 'RULES TEXT', folder: 'AUTOMATIONS/demo', run: 'runs/r1' });
});

test('if: routes on port 0 (true) or 1 (false); the untaken side does not run (blocked)', async () => {
  const g = (list: string): Graph => ({
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('any', 'branch', { type: 'if', outputs: ['true', 'false'], config: { combinator: 'and', conditions: [{ left: `{{ trigger.${list} | length }}`, op: 'gt', right: 0 }] } }),
      n('yes', 'step', { type: 'set', config: { fields: { v: 'some' } } }),
      n('no', 'step', { type: 'set', config: { fields: { v: 'none' } } }),
    ],
    edges: [edge('wake', 'any'), edge('any', 'yes', 0), edge('any', 'no', 1)],
  });
  const some = await run(g('people'));
  assert.equal(some.outcomes['yes'], 'ok');
  assert.equal(some.outcomes['no'], 'blocked');
  const none = await run(g('empty'));
  assert.equal(none.outcomes['yes'], 'blocked');
  assert.equal(none.outcomes['no'], 'ok');
});

test('if: a date operator with the zone-aware clock (Ann is born the 16th, today is the 15th in New York)', async () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('birthday', 'branch', { type: 'if', outputs: ['true', 'false'], config: { combinator: 'or', conditions: [
        { left: '{{ trigger.people[0].born }}', op: 'anniversaryWithinDays', right: 1 },
        { left: '{{ trigger.people[1].born }}', op: 'isToday' },
      ] } }),
      n('t', 'step', { type: 'set', config: { fields: { v: 'yes' } } }),
    ],
    edges: [edge('wake', 'birthday'), edge('birthday', 't', 0)],
  };
  const r = await run(g);
  assert.equal(r.outcomes['t'], 'ok', 'the true port fired');
});

test('filter: keeps matching items, item is the element, output may be empty, a non-list fails', async () => {
  const g = (list: string, conditions: unknown[]): Graph => ({
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('adults', 'step', { type: 'filter', config: { list, combinator: 'and', conditions } }),
    ],
    edges: [edge('wake', 'adults')],
  });
  const adults = await run(g('{{ trigger.people }}', [{ left: '{{ item.age }}', op: 'gte', right: 18 }]));
  assert.deepEqual((adults.outputs['adults'] as { name: string }[]).map((p) => p.name), ['Ann', 'Cy']);
  const either = await run(g('{{ trigger.people }}', [{ left: '{{ item.name }}', op: 'equals', right: 'Bo' }, { left: '{{ item.age }}', op: 'gt', right: 40 }]));
  assert.equal((either.outputs['adults'] as unknown[]).length, 0, 'and: nobody is both Bo and over 40');
  const nobody = await run(g('{{ trigger.empty }}', [{ left: '{{ item }}', op: 'exists' }]));
  assert.deepEqual(nobody.outputs['adults'], []);
  await assert.rejects(run(g('{{ trigger.people[0].name }}', [{ left: '{{ item }}', op: 'exists' }])), /filter "adults".*not a list/);
});

/** trigger -> prep(set) -> check(if) -true-> each(for-each) -each-> tag(set) -> back; -done-> fin(set). */
function loopGraph(): Graph {
  return {
    id: 'g', label: 'g',
    nodes: [
      n('wake', 'trigger'),
      n('prep', 'step', { type: 'set', config: { fields: { items: '{{ trigger.people }}', tag: 'vip' } } }),
      n('check', 'branch', { type: 'if', outputs: ['true', 'false'], config: { combinator: 'and', conditions: [{ left: '{{ prep.items | length }}', op: 'gt', right: 0 }] } }),
      n('each', 'loop', { type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ prep.items }}' } }),
      n('tag', 'step', { type: 'set', config: { fields: { label: '{{ item.name }}-{{ prep.tag }}', via: '{{ each.name }}' } } }),
      n('fin', 'step', { type: 'set', config: { fields: { count: '{{ prep.items | length }}', labels: '{{ each }}' } } }),
      n('empty', 'step', { type: 'set', config: { fields: { note: 'nothing to do' } } }),
    ],
    edges: [
      edge('wake', 'prep'), edge('prep', 'check'),
      edge('check', 'each', 0), edge('check', 'empty', 1),
      edge('each', 'tag', 1), edge('tag', 'each'),
      edge('each', 'fin', 0),
    ],
  };
}

test('end to end: set -> if -> for-each -> set inside the loop -> back -> done; references resolved in every hop', async () => {
  const r = await run(loopGraph());
  assert.equal(r.outcomes['empty'], 'blocked');
  assert.equal(r.executed.filter((id) => id === 'tag').length, 3, 'the body ran once per item');
  assert.deepEqual(r.outputs['tag'], { label: 'Cy-vip', via: 'Cy' }, 'last iteration: item, a far ancestor, and the loop id all resolve');
  const fin = r.outputs['fin'] as { count: number; labels: { label: string }[] };
  assert.equal(fin.count, 3);
  assert.deepEqual(fin.labels.map((l) => l.label), ['Ann-vip', 'Bo-vip', 'Cy-vip'], 'the done port sees the collected results');
});

test('end to end: an empty list takes the false port, and a for-each over an empty list runs zero passes', async () => {
  const r = await run(loopGraph(), { people: [] });
  // an If forwards its input on the chosen port; the decision is the port, not the payload
  assert.equal(r.outcomes['each'], 'blocked');
  assert.equal(r.outcomes['empty'], 'ok');

  const g = loopGraph();
  const noCheck: Graph = { ...g, nodes: g.nodes.filter((x) => x.id !== 'check' && x.id !== 'empty'), edges: [edge('wake', 'prep'), edge('prep', 'each'), edge('each', 'tag', 1), edge('tag', 'each'), edge('each', 'fin', 0)] };
  const zero = await run(noCheck, { people: [] });
  assert.equal(zero.executed.filter((id) => id === 'tag').length, 0);
  assert.deepEqual((zero.outputs['fin'] as { labels: unknown[] }).labels, []);
});

test('for-each over something that is not a list fails naming the node', async () => {
  const g = loopGraph();
  const bad: Graph = { ...g, nodes: g.nodes.map((x) => (x.id === 'each' ? { ...x, config: { list: '{{ prep.tag }}' } } : x)) };
  await assert.rejects(run(bad), /for-each "each".*not a list/);
});

test('a typed graph is refused at load when a loop body reads a node outside its scope', () => {
  const g = loopGraph();
  const leaky: Graph = { ...g, nodes: g.nodes.map((x) => (x.id === 'fin' ? { ...x, config: { fields: { v: '{{ tag.label }}' } } } : x)) };
  assert.match(graphProblems('g', leaky, 'pi').join('|'), /node "fin".*"tag", which is not an ancestor/);
});
