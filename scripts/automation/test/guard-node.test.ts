/**
 * `guard` -- a step that STOPS THE RUN, by name, when its conditions do not hold.
 * It has no actions and no output port to choose: a guard that only routes to a
 * quiet "false" branch is an `if`, and a refusal that nobody sees is not one.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Body } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import { buildTypedBody, derivedActions, graphProblems, listNodeTypes, type NodeEnv } from '../src/nodes/registry.ts';

const env = (): NodeEnv => ({
  caps: { account: 'me@example.org', file: { read: async () => 'x', write: async () => undefined, list: async () => [] } } as unknown as AutomationCapabilities,
  automationDir: 'AUTOMATIONS/demo',
  runDir: 'runs/r1',
  timeZone: 'America/New_York',
  now: () => new Date('2026-06-15T16:00:00Z'),
  llmBackend: 'pi',
  onRunSuccess: () => undefined,
  updateState: async () => ({}),
  resolveDataPath: (rel) => `/data/${rel}`,
});

const n = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string) => ({ from, to, kind: 'main' as const, port: 0, inputPort: 0 });

const guardNode = (config: Record<string, unknown>): GraphNode => n('check', 'step', { type: 'guard', config });
const graphOf = (guard: GraphNode): Graph => ({
  id: 'g', label: 'g',
  nodes: [n('wake', 'trigger'), guard, n('after', 'step', { type: 'set', config: { fields: { reached: 'yes' } } })],
  edges: [edge('wake', 'check'), edge('check', 'after')],
});

async function run(graph: Graph, payload: unknown = {}) {
  assert.deepEqual(graphProblems(graph.id, graph, 'pi'), [], 'the fixture must itself be valid');
  const e = env();
  const bodies: Bodies = {};
  for (const node of graph.nodes) if (node.type !== undefined) bodies[node.id] = buildTypedBody(node, graph, e) as Body;
  return execute({ id: graph.id, label: graph.id, decls: [], graph }, bodies, { id: 'e-1', at: '2026-06-15T12:00:00.000Z', payload }, 'r-1');
}

const HOLDS = { combinator: 'and', conditions: [{ left: '{{ trigger.cal }}', op: 'notEquals', right: 'CHANGE-ME' }], message: 'calendar is still {{ trigger.cal }}' };

test('guard is registered as a step in the logic group with no actions', () => {
  const t = listNodeTypes().find((x) => x.type === 'guard');
  assert.ok(t);
  assert.deepEqual(t.kinds, ['step']);
  assert.equal(t.group, 'logic');
  assert.deepEqual(derivedActions(graphOf(guardNode(HOLDS)), 'pi'), []);
});

test('when the conditions hold the run goes on and the guard reports passed', async () => {
  const r = await run(graphOf(guardNode(HOLDS)), { cal: 'real-id' });
  assert.equal(r.outcomes['check'], 'ok');
  assert.equal(r.outcomes['after'], 'ok');
  assert.deepEqual(r.outputs['check'], { passed: true });
});

test('when they do not hold the run FAILS with the resolved message, naming the guard, and nothing after it runs', async () => {
  await assert.rejects(run(graphOf(guardNode(HOLDS)), { cal: 'CHANGE-ME' }), (err: Error) => {
    assert.match(err.message, /guard "check"/);
    assert.match(err.message, /calendar is still CHANGE-ME/);
    return true;
  });
});

test('"or" and several conditions follow the same rules as if', async () => {
  const cfg = {
    combinator: 'or',
    conditions: [{ left: '{{ trigger.a }}', op: 'equals', right: 1 }, { left: '{{ trigger.b }}', op: 'equals', right: 2 }],
    message: 'neither',
  };
  assert.equal((await run(graphOf(guardNode(cfg)), { a: 0, b: 2 })).outcomes['after'], 'ok');
  await assert.rejects(run(graphOf(guardNode(cfg)), { a: 0, b: 0 }), /neither/);
});

test('the message is resolved only when the guard trips: a reference that is absent on a pass does not break the pass', async () => {
  const cfg = { ...HOLDS, message: 'never shown {{ trigger.absent.deep }}' };
  assert.equal((await run(graphOf(guardNode(cfg)), { cal: 'ok' })).outcomes['after'], 'ok');
  await assert.rejects(run(graphOf(guardNode(cfg)), { cal: 'CHANGE-ME' }), /absent/);
});

test('load time: combinator, conditions and message are all required, and an unknown setting is refused', () => {
  const problems = (config: Record<string, unknown>) => graphProblems('g', graphOf(guardNode(config)), 'pi').join('\n');
  assert.match(problems({ conditions: HOLDS.conditions, message: 'm' }), /"combinator" is required/);
  assert.match(problems({ combinator: 'and', message: 'm' }), /"conditions" is required/);
  assert.match(problems({ combinator: 'and', conditions: HOLDS.conditions }), /"message" is required/);
  assert.match(problems({ ...HOLDS, message: '  ' }), /must not be empty/);
  assert.match(problems({ ...HOLDS, extra: 1 }), /unknown setting "extra"/);
});

test('load time: references in the conditions and in the message are checked like any other', () => {
  const problems = (config: Record<string, unknown>) => graphProblems('g', graphOf(guardNode(config)), 'pi').join('\n');
  assert.match(problems({ ...HOLDS, message: '{{ ghost.x }}' }), /node "ghost", which does not exist/);
  assert.match(problems({ ...HOLDS, conditions: [{ left: '{{ ghost.x }}', op: 'exists' }] }), /node "ghost", which does not exist/);
  assert.match(problems({ ...HOLDS, message: '{{ item.x }}' }), /item/);
});

test('a guard is a step: it cannot be placed as a branch', () => {
  const g: Graph = { id: 'g', label: 'g', nodes: [n('wake', 'trigger'), n('check', 'branch', { type: 'guard', config: HOLDS, outputs: ['true', 'false'] })], edges: [edge('wake', 'check')] };
  assert.match(graphProblems('g', g, 'pi').join('\n'), /only fits step/);
});
