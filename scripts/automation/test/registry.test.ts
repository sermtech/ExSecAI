/**
 * The node type registry and its load-time checks (`graphProblems`). Each
 * refusal here is a thing that would otherwise fail mid-run, so every test
 * names the refusal it guards and uses a graph of a different shape.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Ctx } from '../src/graph/contracts.ts';
import type { AutomationCapabilities } from '../src/graph/define.ts';
import type { Graph, GraphNode } from '../src/graph/schema.ts';
import {
  derivedActions,
  graphProblems,
  listNodeTypes,
  nodeType,
  scopeFor,
  scopeWith,
  settingsProblems,
  type NodeEnv,
} from '../src/nodes/registry.ts';

const cond = { left: '{{ trigger.n }}', op: 'gt', right: 1 };

function node(id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode {
  return { id, kind, label: id, ...extra };
}

/** trigger -> first(set) -> second(set): a straight line, node ids hyphenated on purpose. */
function line(secondFields: Record<string, unknown>, firstId = 'first-one'): Graph {
  return {
    id: 'g',
    label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node(firstId, 'step', { type: 'set', config: { fields: { a: '{{ trigger.x }}' } } }),
      node('second', 'step', { type: 'set', config: { fields: secondFields } }),
    ],
    edges: [
      { from: 'wake', to: firstId, kind: 'main', port: 0, inputPort: 0 },
      { from: firstId, to: 'second', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
}

const problems = (g: Graph): string[] => graphProblems('g', g, 'pi');

test('nodeType throws on an unknown type and lists the known ones', () => {
  assert.throws(() => nodeType('teleport'), /unknown node type "teleport".*set, if, filter, for-each/);
  assert.equal(nodeType('if').type, 'if');
});

test('the built-in list starts with the four Wave 2A types, and every type has well-formed metadata', () => {
  const types = listNodeTypes();
  assert.deepEqual(types.slice(0, 4).map((t) => t.type), ['set', 'if', 'filter', 'for-each']);
  for (const t of types) {
    assert.ok(t.label && t.description && t.kinds.length > 0, t.type);
    for (const [key, spec] of Object.entries(t.settings)) {
      assert.ok(spec.label && spec.description, `${t.type}.${key} needs label and description`);
    }
    // Only the four logic types are action-free; later types declare what they do.
    if (['set', 'if', 'filter', 'for-each'].includes(t.type)) assert.deepEqual(t.actions(node('n', t.kinds[0]!), 'pi'), [], `${t.type} declares no actions`);
  }
});

test('settingsProblems: unknown key, missing required key, wrong shapes, each naming node and key', () => {
  const set = nodeType('set');
  assert.match(settingsProblems(node('n1', 'step', { type: 'set', config: { fields: { a: 'x' }, bogus: 1 } }), set).join('|'), /node "n1".*unknown setting "bogus".*known: fields/);
  assert.match(settingsProblems(node('n2', 'step', { type: 'set' }), set).join('|'), /node "n2".*"fields" is required/);
  assert.match(settingsProblems(node('n3', 'step', { type: 'set', config: { fields: 'text' } }), set).join('|'), /node "n3".*"fields" must be an object/);
  assert.match(settingsProblems(node('n4', 'step', { type: 'set', config: { fields: {} } }), set).join('|'), /node "n4".*at least one field/);
  assert.match(settingsProblems(node('n5', 'step', { type: 'set', config: { fields: { 'bad name': 1 } } }), set).join('|'), /node "n5".*"bad name"/);
  const iff = nodeType('if');
  assert.match(settingsProblems(node('n6', 'branch', { type: 'if', config: { combinator: 'xor', conditions: [cond] } }), iff).join('|'), /node "n6".*"combinator" must be one of and, or/);
  assert.match(settingsProblems(node('n7', 'branch', { type: 'if', config: { combinator: 'and', conditions: [{ left: 1, op: 'nope' }] } }), iff).join('|'), /unknown operator "nope"/);
  const each = nodeType('for-each');
  assert.match(settingsProblems(node('n8', 'loop', { type: 'for-each', config: { list: 5 } }), each).join('|'), /node "n8".*"list" must be a string/);
  assert.match(settingsProblems(node('n9', 'loop', { type: 'for-each', config: { list: '  ' } }), each).join('|'), /node "n9".*"list" must not be empty/);
  assert.deepEqual(settingsProblems(node('ok', 'loop', { type: 'for-each', config: { list: '{{ trigger.xs }}' } }), each), []);
});

test('graphProblems: a clean typed graph has none', () => {
  assert.deepEqual(problems(line({ b: '{{ first-one.a }}' })), []);
});

test('graphProblems: unknown type, wrong kind', () => {
  const g = line({ b: 'x' });
  const unknown = { ...g, nodes: g.nodes.map((n) => (n.id === 'second' ? { ...n, type: 'teleport' } : n)) };
  assert.match(problems(unknown).join('|'), /node "second".*unknown node type "teleport"/);
  const wrongKind = { ...g, nodes: g.nodes.map((n) => (n.id === 'second' ? { ...n, kind: 'branch' as const, outputs: ['true', 'false'] } : n)) };
  assert.match(problems(wrongKind).join('|'), /node "second" is kind branch, but type set only fits step/);
});

test('graphProblems: a reference to a node that does not exist', () => {
  assert.match(problems(line({ b: '{{ ghost.value }}' })).join('|'), /node "second" setting "fields".*node "ghost", which does not exist/);
});

test('graphProblems: a reference to a node that is not an ancestor', () => {
  // `sibling` exists but hangs off the trigger on its own branch: it may never have run.
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('left', 'step', { type: 'set', config: { fields: { a: '1' } } }),
      node('sibling', 'step', { type: 'set', config: { fields: { b: '{{ left.a }}' } } }),
    ],
    edges: [
      { from: 'wake', to: 'left', kind: 'main', port: 0, inputPort: 0 },
      { from: 'wake', to: 'sibling', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  assert.match(problems(g).join('|'), /node "sibling".*node "left", which is not an ancestor of "sibling"/);
  // and a node is never its own ancestor
  assert.match(problems(line({ b: '{{ second.x }}' })).join('|'), /node "second".*"second", which is not an ancestor/);
});

test('graphProblems: a downstream node is NOT readable, but every upstream one is (not just the parent)', () => {
  assert.match(problems(line({ b: '{{ second.x }}' }, 'mid')).join('|'), /not an ancestor/);
  const three: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('a', 'step', { type: 'set', config: { fields: { v: '1' } } }),
      node('b', 'step', { type: 'set', config: { fields: { v: '{{ a.v }}' } } }),
      node('c', 'step', { type: 'set', config: { fields: { v: '{{ a.v }}-{{ b.v }}' } } }),
    ],
    edges: [
      { from: 'wake', to: 'a', kind: 'main', port: 0, inputPort: 0 },
      { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
      { from: 'b', to: 'c', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  assert.deepEqual(problems(three), []);
});

test('graphProblems: previous.<node> needs the node to exist, not to be an ancestor', () => {
  assert.deepEqual(problems(line({ b: '{{ previous.second }}' })), []);
  assert.match(problems(line({ b: '{{ previous.ghost }}' })).join('|'), /"ghost", which does not exist/);
});

test('graphProblems: a reserved word that is also a node id is ambiguous only when a template says it', () => {
  const g = line({ b: 'plain text' });
  const shadow = { ...g, nodes: g.nodes.map((n) => (n.id === 'first-one' ? { ...n, id: 'trigger', config: { fields: { a: 'literal' } } } : n)), edges: g.edges.map((e) => ({ ...e, from: e.from === 'first-one' ? 'trigger' : e.from, to: e.to === 'first-one' ? 'trigger' : e.to })) };
  assert.deepEqual(problems(shadow), [], 'no template names the word: not ambiguous');
  const says = { ...shadow, nodes: shadow.nodes.map((n) => (n.id === 'second' ? { ...n, config: { fields: { b: '{{ trigger.a }}' } } } : n)) };
  assert.match(problems(says).join('|'), /"trigger" is ambiguous.*reserved word AND the id of a node/);
});

test('graphProblems: item outside a loop body is refused, inside one it is fine, a filter supplies its own', () => {
  assert.match(problems(line({ b: '{{ item.x }}' })).join('|'), /\{\{ item \}\} is only available inside a loop body/);

  const loopG: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('each', 'loop', { type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ trigger.xs }}' } }),
      node('inner', 'step', { type: 'set', config: { fields: { v: '{{ item.name }}' } } }),
    ],
    edges: [
      { from: 'wake', to: 'each', kind: 'main', port: 0, inputPort: 0 },
      { from: 'each', to: 'inner', kind: 'main', port: 1, inputPort: 0 },
      { from: 'inner', to: 'each', kind: 'main', port: 0, inputPort: 0 },
    ],
  };
  assert.deepEqual(problems(loopG), []);
  // a for-each's own list may not use item
  const selfItem = { ...loopG, nodes: loopG.nodes.map((n) => (n.id === 'each' ? { ...n, config: { list: '{{ item.xs }}' } } : n)) };
  assert.match(problems(selfItem).join('|'), /node "each".*\{\{ item \}\}/);

  const filterG: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('keep', 'step', { type: 'filter', config: { list: '{{ trigger.rows }}', combinator: 'and', conditions: [{ left: '{{ item.age }}', op: 'gt', right: 1 }] } }),
    ],
    edges: [{ from: 'wake', to: 'keep', kind: 'main', port: 0, inputPort: 0 }],
  };
  assert.deepEqual(problems(filterG), []);
  const itemInList = { ...filterG, nodes: filterG.nodes.map((n) => (n.id === 'keep' ? { ...n, config: { ...n.config, list: '{{ item.rows }}' } } : n)) };
  assert.match(problems(itemInList).join('|'), /node "keep" setting "list".*\{\{ item \}\}/);
});

test('graphProblems: if and for-each must declare their port names exactly', () => {
  const ifG = (outputs?: string[]): Graph => ({
    id: 'g', label: 'g',
    nodes: [node('wake', 'trigger'), node('choose', 'branch', { type: 'if', ...(outputs ? { outputs } : {}), config: { combinator: 'and', conditions: [cond] } })],
    edges: [{ from: 'wake', to: 'choose', kind: 'main', port: 0, inputPort: 0 }],
  });
  assert.deepEqual(problems(ifG(['true', 'false'])), []);
  assert.match(problems(ifG()).join('|'), /type if\) must declare outputs exactly \["true","false"\], got null/);
  assert.match(problems(ifG(['false', 'true'])).join('|'), /exactly \["true","false"\]/);
  assert.match(problems(ifG(['yes', 'no'])).join('|'), /exactly \["true","false"\]/);
});

test('graphProblems: for-each must name port 0 "done" and port 1 "each"', () => {
  const g = (outputs?: string[]): Graph => ({
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('walk', 'loop', { type: 'for-each', ...(outputs ? { outputs } : {}), config: { list: '{{ trigger.xs }}' } }),
      node('body', 'step', { type: 'set', config: { fields: { a: '1' } } }),
    ],
    edges: [
      { from: 'wake', to: 'walk', kind: 'main', port: 0, inputPort: 0 },
      { from: 'walk', to: 'body', kind: 'main', port: 1, inputPort: 0 },
      { from: 'body', to: 'walk', kind: 'main', port: 0, inputPort: 0 },
    ],
  });
  assert.deepEqual(problems(g(['done', 'each'])), []);
  assert.match(problems(g()).join('|'), /type for-each\) must declare outputs exactly \["done","each"\].*got null/);
  assert.match(problems(g(['each', 'done'])).join('|'), /exactly \["done","each"\]/, 'swapped names would label the body port wrongly');
  assert.match(problems(g(['done'])).join('|'), /exactly \["done","each"\]/);
});

test('graphProblems: bad template syntax and an unknown filter are reported with the node', () => {
  assert.match(problems(line({ b: '{{ first-one.a | shout }}' })).join('|'), /node "second" setting "fields".*unknown filter "shout"/);
  assert.match(problems(line({ b: '{{ first-one.a ' })).join('|'), /node "second".*unterminated/);
});

test('graphProblems: file references must stay inside the automation folder', () => {
  assert.match(problems(line({ b: '{{ file "../secrets.txt" }}' })).join('|'), /file "\.\.\/secrets\.txt" must not climb/);
  assert.match(problems(line({ b: '{{ file "//etc/passwd" }}' })).join('|'), /must be relative/);
  assert.match(problems(line({ b: '{{ file "/../etc/passwd" }}' })).join('|'), /must not climb out of the data root/);
  assert.deepEqual(problems(line({ b: '{{ file "/MEMORY/a.md" }}' })), [], 'a leading slash is a read-only data-root path');
  assert.match(problems(line({ b: '{{ file "C:/x.txt" }}' })).join('|'), /must be relative/);
  assert.deepEqual(problems(line({ b: '{{ file "rules/a.md" }}' })), []);
});

test('graphProblems: a typed node inside a subgraph is refused, an untyped graph costs nothing', () => {
  const inner: Graph = { id: 'in', label: 'in', nodes: [node('entry', 'trigger'), node('s', 'step', { type: 'set', config: { fields: { a: '1' } } })], edges: [{ from: 'entry', to: 's', kind: 'main', port: 0, inputPort: 0 }] };
  const g: Graph = { id: 'g', label: 'g', nodes: [node('wake', 'trigger'), node('phase', 'subgraph', { graph: inner })], edges: [{ from: 'wake', to: 'phase', kind: 'main', port: 0, inputPort: 0 }] };
  assert.match(problems(g).join('|'), /"s" \(type set\) sits inside subgraph "phase"/);
  const plain: Graph = { id: 'g', label: 'g', nodes: [node('wake', 'trigger'), node('x', 'step')], edges: [{ from: 'wake', to: 'x', kind: 'main', port: 0, inputPort: 0 }] };
  assert.deepEqual(problems(plain), []);
});

test('derivedActions: none for the logic types, file:read when any template reads a file, unique', () => {
  assert.deepEqual(derivedActions(line({ b: '{{ first-one.a }}' }), 'pi'), []);
  assert.deepEqual(derivedActions(line({ b: '{{ file "a.md" }}', c: '{{ file "b.md" }}' }), 'pi'), ['file:read']);
  // a file read inside a filter's conditions counts too
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [node('wake', 'trigger'), node('keep', 'step', { type: 'filter', config: { list: '{{ trigger.r }}', combinator: 'or', conditions: [{ left: '{{ item.k }}', op: 'contains', right: '{{ file "k.txt" }}' }] } })],
    edges: [{ from: 'wake', to: 'keep', kind: 'main', port: 0, inputPort: 0 }],
  };
  assert.deepEqual(derivedActions(g, 'pi'), ['file:read']);
});

// ---- scope -------------------------------------------------------------

function fakeEnv(over: Partial<NodeEnv> = {}, reads: string[] = []): NodeEnv {
  const caps = {
    file: { read: async (p: string) => { reads.push(p); return `TEXT(${p})`; }, write: async () => { throw new Error('no'); }, list: async () => [] },
  } as unknown as AutomationCapabilities;
  return {
    caps,
    automationDir: 'AUTOMATIONS/demo',
    runDir: 'TASKS/demo/_output/runs/r1',
    timeZone: 'America/New_York',
    now: () => new Date('2026-06-15T12:00:00Z'),
    llmBackend: 'pi',
    onRunSuccess: () => { throw new Error('unused'); },
    updateState: async () => { throw new Error('unused'); },
    resolveDataPath: () => { throw new Error('unused'); },
    ...over,
  };
}

function fakeCtx(over: Partial<Ctx> = {}): Ctx {
  return {
    runId: 'r1',
    event: { id: 'e1', at: '2026-06-15T12:00:00Z', payload: { who: 'ann' } },
    inputs: {},
    key: (s) => `k|${s}`,
    config: {},
    signal: new AbortController().signal,
    upstream: { prev: { v: 1 } },
    loop: null,
    ...over,
  };
}

test('scopeFor maps the ctx and env onto the template scope', () => {
  const env = fakeEnv({ previous: { old: 2 } });
  const s = scopeFor(fakeCtx({ loop: { id: 'each', item: 'X' } }), env, { 'a.md': 'A' });
  assert.deepEqual(s.trigger, { who: 'ann' });
  assert.deepEqual(s.nodes, { prev: { v: 1 } });
  assert.equal(s.item, 'X');
  assert.deepEqual(s.previous, { old: 2 });
  assert.equal(s.timeZone, 'America/New_York');
  assert.equal(s.now.toISOString(), '2026-06-15T12:00:00.000Z');
  assert.deepEqual(s.files, { 'a.md': 'A' });
  assert.deepEqual(s.paths, { run: 'TASKS/demo/_output/runs/r1', automation: 'AUTOMATIONS/demo' });
  const bare = scopeFor(fakeCtx(), fakeEnv(), {});
  assert.equal('item' in bare, false, 'no loop means no item');
  assert.equal('previous' in bare, false, 'no history means previous.* throws');
});

test('scopeWith pre-reads each named file once, from the automation folder', async () => {
  const reads: string[] = [];
  const s = await scopeWith(fakeCtx(), fakeEnv({}, reads), { a: '{{ file "rules/x.md" }} and {{ file "rules/x.md" }}' }, ['{{ file "t/y.md" }}']);
  assert.deepEqual(reads, ['AUTOMATIONS/demo/rules/x.md', 'AUTOMATIONS/demo/t/y.md']);
  assert.equal(s.files?.['rules/x.md'], 'TEXT(AUTOMATIONS/demo/rules/x.md)');
  await assert.rejects(scopeWith(fakeCtx(), fakeEnv(), '{{ file "../x" }}'), /must not climb/);
});
