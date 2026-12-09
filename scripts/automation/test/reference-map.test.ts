/**
 * `graphReferences` / `formatReference`: the dashboard's reference map. It must
 * agree with the loader (`graphProblems`) about what is upstream, what `item`
 * may reach and where a template can sit, and it must locate each reference by
 * the setting that holds it. Every fixture is a different shape.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Graph, GraphNode } from '../src/graph/schema.ts';
import { formatReference, graphReferences, graphProblems } from '../src/nodes/registry.ts';
import { referencesIn } from '../src/nodes/template.ts';

const node = (id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, label: id, ...extra });
const edge = (from: string, to: string, port = 0) => ({ from, to, kind: 'main' as const, port, inputPort: 0 });

test('formatReference re-prints paths, indexes, previous and file from the parser output', () => {
  const one = (t: string) => formatReference(referencesIn(t)[0]!);
  assert.equal(one('{{ mail-box.items[2].subject | upper }}'), 'mail-box.items[2].subject');
  assert.equal(one('{{ trigger }}'), 'trigger');
  assert.equal(one('{{ previous.tally.count }}'), 'previous.tally.count');
  assert.equal(one('{{ file "/MEMORY/a b.md" }}'), 'file "/MEMORY/a b.md"');
  assert.equal(one('{{ run.folder }}'), 'run.folder');
});

test('graphReferences locates nested settings, ancestors, non-ancestors and missing nodes', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('a', 'step', { type: 'set', config: { fields: { x: '{{ trigger.n }}', y: 'hi {{ wake.n }} {{ ghost.z }}' } } }),
      node('b', 'step', { type: 'set', config: { fields: { z: '{{ a.x }}', w: '{{ later.q }}' } } }),
      node('later', 'step', { type: 'set', config: { fields: { q: '1' } } }),
      node('keep', 'step', { type: 'filter', config: { list: '{{ b.z }}', combinator: 'and', conditions: [{ left: '{{ item.age }}', op: 'gt', right: '{{ a.x }}' }] } }),
    ],
    edges: [edge('wake', 'a'), edge('a', 'b'), edge('b', 'later'), edge('later', 'keep')],
  };
  const { references, problems } = graphReferences('g', g);
  assert.deepEqual(problems, []);
  const row = (to: string, setting: string) => references.filter((r) => r.to === to && r.setting === setting);
  assert.deepEqual(row('a', 'fields.x').map((r) => [r.root, r.from, r.upstream]), [['trigger', 'wake', true]]);
  assert.deepEqual(row('a', 'fields.y').map((r) => [r.from, r.expr, r.upstream]), [['wake', 'wake.n', true], ['ghost', 'ghost.z', false]]);
  assert.match(row('a', 'fields.y')[1]!.problem ?? '', /"ghost" does not exist/);
  assert.equal(row('b', 'fields.z')[0]!.upstream, true);
  // `later` is DOWNSTREAM of b: a reference the loader refuses.
  assert.equal(row('b', 'fields.w')[0]!.upstream, false);
  assert.match(row('b', 'fields.w')[0]!.problem ?? '', /not upstream of "b"/);
  // conditions: the array index is part of the setting path; a filter supplies its own item.
  assert.deepEqual(row('keep', 'conditions[0].left').map((r) => [r.root, r.from, r.upstream]), [['item', null, true]]);
  assert.equal(row('keep', 'conditions[0].right')[0]!.expr, 'a.x');
  // The map and the loader agree that b -> later is a refusal.
  assert.match(graphProblems('g', g, 'pi').join('|'), /references node "later", which is not an ancestor of "b"/);
});

test('graphReferences: loop item points at the loop; item outside one is a problem link', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('each', 'loop', { type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ trigger.xs }}' } }),
      node('inner', 'step', { type: 'set', config: { fields: { v: '{{ item.name }}' } } }),
      node('after', 'step', { type: 'set', config: { fields: { v: '{{ item.name }}' } } }),
    ],
    edges: [edge('wake', 'each'), edge('each', 'inner', 1), edge('inner', 'each'), edge('each', 'after', 0)],
  };
  const { references } = graphReferences('g', g);
  const inner = references.find((r) => r.to === 'inner')!;
  assert.deepEqual([inner.root, inner.from, inner.upstream, inner.problem], ['item', 'each', true, null]);
  const after = references.find((r) => r.to === 'after')!;
  assert.equal(after.upstream, false);
  assert.match(after.problem ?? '', /only available inside a loop body/);
});

test('graphReferences reads an agent step prompt as agent.prompt, and leaves file/now/account out', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('m', 'step', { type: 'set', config: { fields: { s: 'x' } } }),
      node('ask', 'step', { config: { agent: { access: 'read-only', prompt: 'Use {{ m.s }} and {{ file "rules.md" }} on {{ today }} for {{ account }}' } } }),
    ],
    edges: [edge('wake', 'm'), edge('m', 'ask')],
  };
  const { references } = graphReferences('g', g);
  assert.deepEqual(references.map((r) => [r.to, r.setting, r.expr, r.upstream]), [['ask', 'agent.prompt', 'm.s', true]]);
});

test('graphReferences: a syntax error is a problem, and the references that parsed still come back', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('a', 'step', { type: 'set', config: { fields: { bad: '{{ wake..n }}', good: '{{ wake.n }}' } } }),
    ],
    edges: [edge('wake', 'a')],
  };
  const { references, problems } = graphReferences('g', g);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /node "a" setting "fields\.bad"/);
  assert.deepEqual(references.map((r) => r.setting), ['fields.good']);
});

test('graphReferences: previous is judged by existence, not ancestry', () => {
  const g: Graph = {
    id: 'g', label: 'g',
    nodes: [
      node('wake', 'trigger'),
      node('a', 'step', { type: 'set', config: { fields: { p: '{{ previous.b.n }}', q: '{{ previous.nope.n }}' } } }),
      node('b', 'step', { type: 'set', config: { fields: { n: '1' } } }),
    ],
    edges: [edge('wake', 'a'), edge('a', 'b')],
  };
  const { references } = graphReferences('g', g);
  assert.deepEqual(references.map((r) => [r.expr, r.upstream]), [['previous.b.n', true], ['previous.nope.n', false]]);
});
