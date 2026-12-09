import { describe, it, expect } from 'vitest';

import { createStaleStore, NO_STALE, staleNodeIds } from './stale-nodes';
import type { FlowGraph } from './types';

const SERVER: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'a', kind: 'step', label: 'a', config: { x: 1 } },
    { id: 'b', kind: 'step', label: 'b' },
    { id: 'c', kind: 'step', label: 'c' },
    { id: 'side', kind: 'step', label: 'side' },
  ],
  edges: [
    { from: 'wake', to: 'a', kind: 'main', port: 0, inputPort: 0 },
    { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
    { from: 'b', to: 'c', kind: 'main', port: 0, inputPort: 0 },
    { from: 'wake', to: 'side', kind: 'main', port: 0, inputPort: 0 },
  ],
};

describe('staleNodeIds', () => {
  it('nothing is stale without a draft', () => {
    expect(staleNodeIds(SERVER, SERVER, new Set())).toBe(NO_STALE);
  });

  it('an edited node and every descendant are stale; siblings and ancestors are not', () => {
    const stale = staleNodeIds(SERVER, SERVER, new Set(['b']));
    expect([...stale].sort()).toEqual(['b', 'c']);
  });

  it('re-wiring marks the node whose inputs changed, and what is downstream of it', () => {
    const draft: FlowGraph = { ...SERVER, edges: SERVER.edges.map((e) => (e.to === 'b' ? { ...e, from: 'wake' } : e)) };
    expect([...staleNodeIds(SERVER, draft, new Set())].sort()).toEqual(['b', 'c']);
  });

  it('a removed input edge counts as a change to its target', () => {
    const draft: FlowGraph = { ...SERVER, edges: SERVER.edges.filter((e) => e.to !== 'c') };
    expect([...staleNodeIds(SERVER, draft, new Set())]).toEqual(['c']);
  });

  it('a brand-new node was never in the run, so it is not marked', () => {
    const draft: FlowGraph = { ...SERVER, nodes: [...SERVER.nodes, { id: 'fresh', kind: 'step', label: 'fresh' }] };
    expect(staleNodeIds(SERVER, draft, new Set(['fresh']))).toBe(NO_STALE);
  });

  it('changing a model attachment marks the step it feeds and the descendants of that step', () => {
    const server: FlowGraph = {
      ...SERVER,
      nodes: [...SERVER.nodes, { id: 'a-model', kind: 'attachment', label: 'm', config: { harness: 'pi' } }],
      edges: [...SERVER.edges, { from: 'a-model', to: 'a', kind: 'model', port: 0, inputPort: 0 }],
    };
    expect([...staleNodeIds(server, server, new Set(['a-model']))].sort()).toEqual(['a', 'a-model', 'b', 'c']);
  });
});

describe('createStaleStore', () => {
  it('notifies only when the set actually changes', () => {
    const store = createStaleStore();
    let calls = 0;
    store.subscribe(() => { calls += 1; });
    store.set(new Set(['a']));
    store.set(new Set(['a']));
    store.set(new Set(['a', 'b']));
    expect(calls).toBe(2);
    expect(store.has('b')).toBe(true);
  });
});
