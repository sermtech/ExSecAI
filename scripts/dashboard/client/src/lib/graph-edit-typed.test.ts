/**
 * `addTypedNode`, `setChoices` and `typedNodeAsks`: the pure half of the typed
 * palette. Every refusal is paired with the neighbouring input that succeeds, so a
 * refusal is proved to be about ITS cause.
 */
import { describe, it, expect } from 'vitest';

// The REAL generated catalog, as text (see flow-graph.test.ts for why `?raw`, not `node:fs`).
import CATALOG_SOURCE from '../../../../automation/schema/node-catalog.json?raw';

import { addTypedNode, choiceItems, choicesProblem, setChoices, typedNodeAsks, type ChoiceItem, type TypedAnswer } from './graph-edit';
import {
  AGENT, DECIDE, FILTER, FOR_EACH, GOOGLE, IF, NOTIFY, WRITE,
} from './node-catalog.fixture';
import type { CatalogType, FlowEdge, FlowGraph, NodeCatalog } from './types';

const BASE: FlowGraph = {
  id: 'g', label: 'g',
  nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }],
  edges: [],
};

const added = (g: FlowGraph, t: CatalogType, id: string, extras = {}) => {
  const out = addTypedNode(g, t, id, extras);
  if (!out.ok) throw new Error(out.reason);
  return out.graph;
};

describe('addTypedNode', () => {
  it('builds the node from the starter: kind, type, config, label = id, no outputs for a plain step', () => {
    const g = added(BASE, GOOGLE, 'inbox');
    expect(g.nodes[1]).toEqual({
      id: 'inbox', kind: 'step', type: 'google', label: 'inbox', config: { command: 'gmail-search' },
    });
    expect(g.edges).toEqual([]);
  });

  it('does not share the starter object with the graph (adding twice, then editing one, leaves the other)', () => {
    const g1 = added(BASE, IF, 'a');
    const g2 = added(g1, IF, 'b');
    (g2.nodes[1].config!['conditions'] as unknown[]).push('changed');
    expect(IF.starter.config['conditions']).toHaveLength(1);
    expect(g2.nodes[2].config!['conditions']).toHaveLength(1);
  });

  it('a fixed-outputs type gets its outputs (if, for-each)', () => {
    expect(added(BASE, IF, 'check').nodes[1].outputs).toEqual(['true', 'false']);
    const loop = added(BASE, FOR_EACH, 'each').nodes[1];
    expect(loop.kind).toBe('loop');
    expect(loop.outputs).toEqual(['done', 'each']);
  });

  it('a prompt-taking type needs the prompt the starter cannot supply, and puts it in config', () => {
    expect(addTypedNode(BASE, WRITE, 'draft', {})).toEqual({ ok: false, reason: 'A Write with AI node needs a prompt; there is no default one.' });
    expect(addTypedNode(BASE, WRITE, 'draft', { settings: { prompt: '   ' } }).ok).toBe(false);
    expect(added(BASE, WRITE, 'draft', { settings: { prompt: 'Summarise {{ inbox }}' } }).nodes[1].config).toEqual({ prompt: 'Summarise {{ inbox }}' });
  });

  it('a starter that DOES supply the prompt needs none asked', () => {
    expect(added(BASE, NOTIFY, 'ping').nodes[1].config).toEqual({ text: '{{ trigger }}' });
  });

  it('a decide needs its choices, trimmed, and they become its outputs', () => {
    expect(addTypedNode(BASE, DECIDE, 'pick', { settings: { prompt: 'q' } }).ok).toBe(false);
    expect(addTypedNode(BASE, DECIDE, 'pick', { settings: { prompt: 'q' }, choices: ['only'] }).ok).toBe(false);
    const g = added(BASE, DECIDE, 'pick', { settings: { prompt: 'q' }, choices: [' important ', 'skip'] });
    expect(g.nodes[1].outputs).toEqual(['important', 'skip']);
    expect(g.nodes[1].kind).toBe('branch');
  });

  it('refuses choices the engine would refuse: empty, or twice ignoring case', () => {
    expect(addTypedNode(BASE, DECIDE, 'pick', { settings: { prompt: 'q' }, choices: ['a', ''] })).toEqual({ ok: false, reason: 'Every choice needs text.' });
    const dup = addTypedNode(BASE, DECIDE, 'pick', { settings: { prompt: 'q' }, choices: ['Keep', ' keep '] });
    expect(dup.ok).toBe(false);
    expect(dup.ok === false && dup.reason).toMatch(/listed twice/);
  });

  it('refuses a bad or used id with the same reason as the other add operations', () => {
    expect(addTypedNode(BASE, GOOGLE, 'wake')).toEqual({ ok: false, reason: '"wake" is already used in this graph.' });
    expect(addTypedNode(BASE, GOOGLE, '  ').ok).toBe(false);
    expect(addTypedNode(BASE, GOOGLE, 'bad id').ok).toBe(false);
  });

  it('refuses a catalog whose starter is the wrong kind, or omits a required setting', () => {
    const wrongKind: CatalogType = { ...GOOGLE, starter: { kind: 'branch', config: { command: 'x' } } };
    expect(addTypedNode(BASE, wrongKind, 'a')).toMatchObject({ ok: false });
    const noCommand: CatalogType = { ...GOOGLE, starter: { kind: 'step', config: {} } };
    const out = addTypedNode(BASE, noCommand, 'a');
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.reason).toMatch(/"Command" is required/);
  });

  describe('the agent pseudo-type', () => {
    it('builds the config-declared step and its model attachment, taking the starter agent settings', () => {
      const starter: CatalogType = {
        ...AGENT,
        starter: { kind: 'step', config: { agent: { access: 'full', cwd: null, prompt: '', timeoutMinutes: 5 } } },
      };
      const g = added(BASE, starter, 'ask', { harness: 'pi', prompt: 'Read {{ inbox }}' });
      const step = g.nodes.find((n) => n.id === 'ask')!;
      expect(step.type).toBeUndefined();
      expect(step.config).toEqual({ agent: { access: 'full', cwd: null, timeoutMinutes: 5, prompt: 'Read {{ inbox }}' } });
      expect(g.nodes.find((n) => n.id === 'ask-model')?.config).toEqual({ harness: 'pi', model: null });
      expect(g.edges).toEqual<FlowEdge[]>([{ from: 'ask-model', to: 'ask', kind: 'model', port: 0, inputPort: 0 }]);
    });

    it('needs a harness and a prompt, and a starter that carries config.agent', () => {
      expect(addTypedNode(BASE, AGENT, 'ask', { prompt: 'p' })).toEqual({ ok: false, reason: 'An agent step needs a harness.' });
      expect(addTypedNode(BASE, AGENT, 'ask', { harness: 'pi' }).ok).toBe(false);
      expect(addTypedNode(BASE, AGENT, 'ask', { harness: 'pi', prompt: 'p' }).ok).toBe(true);
      const flat: CatalogType = { ...AGENT, starter: { kind: 'step', config: { prompt: '' } } };
      expect(addTypedNode(BASE, flat, 'ask', { harness: 'pi', prompt: 'p' })).toMatchObject({ ok: false });
    });
  });
});

describe('every type in the real generated catalog can be added', () => {
  const real = JSON.parse(CATALOG_SOURCE) as NodeCatalog;

  it('the catalog is not empty (the loop below would pass vacuously otherwise)', () => {
    expect(real.types.length).toBeGreaterThan(5);
  });

  it.each(real.types.map((t) => [t.type, t] as const))('%s: answering exactly what typedNodeAsks asks is enough', (_name, t) => {
    const asks = typedNodeAsks(t);
    const settings: Record<string, TypedAnswer> = {};
    for (const s of asks.settings) {
      expect(['template', 'text', 'choice', 'conditions']).toContain(s.kind);
      settings[s.key] = s.kind === 'choice' ? (s.choices?.[0] ?? '')
        : s.kind === 'conditions' ? [{ left: '{{ trigger }}', op: 'exists' }]
          : 'value';
    }
    const out = addTypedNode(BASE, t, 'n1', {
      settings,
      ...(asks.prompt ? { prompt: 'p' } : {}),
      ...(asks.choices ? { choices: ['a', 'b'] } : {}),
      ...(asks.harness ? { harness: 'pi' } : {}),
    });
    expect(out).toMatchObject({ ok: true });
  });

  it('file and notify ask for their path and text (the blockers the browser run found)', () => {
    const keys = (type: string) => typedNodeAsks(real.types.find((t) => t.type === type)!).settings.map((s) => s.key);
    expect(keys('file')).toEqual(['path']);
    expect(keys('notify')).toEqual(['text']);
  });
});

describe('typedNodeAsks: a required conditions setting the starter leaves empty is asked (generic, by kind)', () => {
  /** An `if` whose starter carries no usable test, as the server is changing it to. */
  const EMPTY_IF = (conditions: unknown): CatalogType => ({
    ...IF,
    starter: { kind: 'branch', outputs: ['true', 'false'], config: { combinator: 'and', conditions } },
  });

  it.each([
    ['no rows', []],
    ['a row with an empty left side', [{ left: '', op: 'exists' }]],
    ['a row with a blank left side', [{ left: '  ', op: 'exists' }]],
    ['a row with no left side at all', [{ op: 'exists' }]],
  ])('%s: asked, as a conditions setting', (_name, conditions) => {
    expect(typedNodeAsks(EMPTY_IF(conditions)).settings).toEqual([
      { key: 'conditions', label: 'Conditions', kind: 'conditions' },
    ]);
  });

  it('a starter that already tests something is not asked', () => {
    expect(typedNodeAsks(EMPTY_IF([{ left: '{{ trigger }}', op: 'exists' }])).settings).toEqual([]);
  });

  it('is not an if special case: any type with a required conditions setting behaves the same', () => {
    const filter: CatalogType = { ...FILTER, starter: { kind: 'step', config: { list: '{{ trigger }}', combinator: 'and', conditions: [] } } };
    expect(typedNodeAsks(filter).settings.map((s) => s.key)).toEqual(['conditions']);
  });

  it('addTypedNode refuses the node without the answer and takes the rows when given', () => {
    const t = EMPTY_IF([{ left: '', op: 'exists' }]);
    expect(addTypedNode(BASE, t, 'gate')).toMatchObject({ ok: false });
    const rows = [{ left: '{{ trigger.subject }}', op: 'exists' }];
    const out = addTypedNode(BASE, t, 'gate', { settings: { conditions: rows } });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.graph.nodes.find((n) => n.id === 'gate')?.config?.['conditions']).toEqual(rows);
  });
});

describe('typedNodeAsks', () => {
  it('asks for exactly what the starter cannot supply', () => {
    const keys = (t: CatalogType) => typedNodeAsks(t).settings.map((s) => s.key);
    expect(typedNodeAsks(GOOGLE)).toEqual({ settings: [], prompt: false, choices: false, harness: false });
    expect(keys(WRITE)).toEqual(['prompt']);
    expect(keys(DECIDE)).toEqual(['prompt']);
    expect(typedNodeAsks(DECIDE).choices).toBe(true);
    expect(typedNodeAsks(AGENT)).toEqual({ settings: [], prompt: true, choices: false, harness: true });
    expect(typedNodeAsks(NOTIFY)).toEqual({ settings: [], prompt: false, choices: false, harness: false });
    expect(typedNodeAsks(IF)).toEqual({ settings: [], prompt: false, choices: false, harness: false });
  });

  it('a starter that already carries the value is not asked for it', () => {
    expect(typedNodeAsks({ ...WRITE, starter: { kind: 'step', config: { prompt: 'Write it.' } } }).settings).toEqual([]);
  });

  it('a required text-like or choice setting the starter leaves empty is asked, with its label and choices', () => {
    const t: CatalogType = {
      ...NOTIFY,
      settings: {
        text: { kind: 'template', required: true, label: 'Message', description: '' },
        mode: { kind: 'choice', required: true, label: 'Mode', description: '', choices: ['read', 'write'] },
        note: { kind: 'text', required: false, label: 'Note', description: '' },
      },
      starter: { kind: 'step', config: { text: '  ' } },
    };
    expect(typedNodeAsks(t).settings).toEqual([
      { key: 'text', label: 'Message', kind: 'template' },
      { key: 'mode', label: 'Mode', kind: 'choice', choices: ['read', 'write'] },
    ]);
  });
});

const DECIDED: FlowGraph = {
  id: 'g', label: 'g',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'pick', kind: 'branch', type: 'decide', label: 'pick', outputs: ['important', 'later', 'skip'], config: { prompt: 'q' } },
    { id: 'reply', kind: 'step', label: 'reply' },
    { id: 'park', kind: 'step', label: 'park' },
  ],
  edges: [
    { from: 'wake', to: 'pick', kind: 'main', port: 0, inputPort: 0 },
    { from: 'pick', to: 'reply', kind: 'main', port: 0, inputPort: 0 },
    { from: 'pick', to: 'park', kind: 'main', port: 1, inputPort: 0 },
  ],
};

const choices = (g: FlowGraph) => g.nodes.find((n) => n.id === 'pick')!.outputs;
const OLD = ['important', 'later', 'skip'];
/** Rows for the current choices, then a function of them (edit the rows as the editor would). */
const rows = (f: (items: ChoiceItem[]) => ChoiceItem[]) => f(choiceItems(OLD));
const change = (items: ChoiceItem[], g = DECIDED) => setChoices(g, 'pick', items);

describe('setChoices', () => {
  it('lets a choice with NO edge be removed, and choices be added', () => {
    const removed = change(rows((r) => r.slice(0, 2)));
    expect(removed.ok && choices(removed.graph)).toEqual(['important', 'later']);
    const grown = change(rows((r) => [...r, { text: 'archive', from: null }]));
    expect(grown.ok && choices(grown.graph)).toEqual(['important', 'later', 'skip', 'archive']);
  });

  it('refuses to REMOVE a choice that has an outgoing edge, naming where it leads', () => {
    const out = change(rows((r) => [r[0], r[2]])); // "later" (index 1) leads to park, and is gone
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.reason).toMatch(/"later" cannot be removed: it leads to "park"/);
    // the same removal is fine when nothing leads out of that port.
    const free = setChoices({ ...DECIDED, edges: DECIDED.edges.filter((e) => e.to !== 'park') }, 'pick', rows((r) => [r[0], r[2]]));
    expect(free.ok).toBe(true);
    // ...but it pushes "skip" up one place, which is refused when IT has an edge.
    const pushed = setChoices(
      { ...DECIDED, edges: [...DECIDED.edges.filter((e) => e.to !== 'park'), { from: 'pick', to: 'park', kind: 'main', port: 2, inputPort: 0 }] },
      'pick', rows((r) => [r[0], r[2]]),
    );
    expect(pushed.ok === false && pushed.reason).toMatch(/"skip" cannot (be removed|move)/);
  });

  it('refuses to REORDER a choice that has an outgoing edge', () => {
    const out = change(rows((r) => [r[1], r[0], r[2]]));
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.reason).toMatch(/"important" cannot move: it leads to "reply"/);
    // moving only the edge-free tail is fine.
    const tail = setChoices(
      { ...DECIDED, nodes: DECIDED.nodes.map((n) => (n.id === 'pick' ? { ...n, outputs: [...OLD, 'x'] } : n)) },
      'pick', [...choiceItems(OLD.slice(0, 2)), { text: 'x', from: 3 }, { text: 'skip', from: 2 }],
    );
    expect(tail.ok).toBe(true);
  });

  it('allows a rename in place, because the edge stays on its port', () => {
    const out = change(rows((r) => [{ ...r[0], text: 'urgent' }, r[1], r[2]]));
    expect(out.ok && choices(out.graph)).toEqual(['urgent', 'later', 'skip']);
    expect(out.ok && out.graph.edges).toEqual(DECIDED.edges);
  });

  it('applies the engine\'s own list rules: two or more, none empty, none twice', () => {
    expect(change(rows((r) => [r[0]])).ok).toBe(false);
    expect(change(rows((r) => [r[0], { ...r[1], text: ' ' }])).ok).toBe(false);
    expect(change(rows((r) => [r[0], { ...r[1], text: 'IMPORTANT' }, r[2]])).ok).toBe(false);
    expect(choicesProblem(['a', 'b'])).toBeNull();
  });

  it('an error edge on the same port index does not count as a choice edge', () => {
    const g: FlowGraph = { ...DECIDED, edges: [{ from: 'pick', to: 'park', kind: 'error', port: 2, inputPort: 0 }, DECIDED.edges[0]] };
    expect(setChoices(g, 'pick', rows((r) => r.slice(0, 2))).ok).toBe(true);
  });

  it('refuses an unknown node', () => {
    expect(setChoices(DECIDED, 'nope', choiceItems(['a', 'b']))).toEqual({ ok: false, reason: '"nope" is not a node in this graph.' });
  });
});
