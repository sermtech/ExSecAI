import { describe, it, expect, vi } from 'vitest';

import {
  createRunOverlayStore, edgeItemLabel, edgeVisual, formatDuration, itemChipLabel, overlayFromRun, overlayFromSnapshot, progressOf,
  EMPTY_OVERLAY, type NodeRunView, type RunOverlay,
} from './run-overlay';
import type { AutomationRun, AutomationRunSnapshot } from './types';

const node = (over: Partial<NodeRunView> = {}): NodeRunView => ({
  status: 'ok', items: null, error: null, startedAt: null, completedAt: null, ...over,
});

describe('the run overlay store', () => {
  it('keeps the identity of an entry that did not change, and does not notify for an identical set', () => {
    const store = createRunOverlayStore({ nodes: { a: node(), b: node({ status: 'running' }) }, edges: { 'a>b#main:0:0': 'fired' } });
    const a = store.node('a');
    const listener = vi.fn();
    store.subscribe(listener);

    store.set({ nodes: { a: node(), b: node({ status: 'running' }) }, edges: { 'a>b#main:0:0': 'fired' } });
    expect(listener).not.toHaveBeenCalled();
    expect(store.node('a')).toBe(a);
  });

  it("a tick on one node changes only that node's entry", () => {
    const store = createRunOverlayStore({ nodes: { a: node(), b: node({ status: 'running' }) }, edges: {} });
    const a = store.node('a');
    const listener = vi.fn();
    store.subscribe(listener);

    store.set({ nodes: { a: node(), b: node({ status: 'ok', items: 3 }) }, edges: {} });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.node('a')).toBe(a);
    expect(store.node('b')?.items).toBe(3);
  });

  it('notifies when an edge fires or a node disappears, and answers null for an unknown key', () => {
    const store = createRunOverlayStore({ nodes: { a: node() }, edges: {} });
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ nodes: { a: node() }, edges: { e: 'dead' } });
    expect(store.edge('e')).toBe('dead');
    store.set(EMPTY_OVERLAY);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.node('a')).toBeNull();
    expect(store.edge('e')).toBeNull();
  });

  it('a node that starts (or stops) reporting a pin is a change', () => {
    const store = createRunOverlayStore({ nodes: { a: node() }, edges: {} });
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ nodes: { a: node({ pinned: true }) }, edges: {} });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.node('a')?.pinned).toBe(true);
  });

  it('stops notifying after unsubscribe', () => {
    const store = createRunOverlayStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    off();
    store.set({ nodes: { a: node() }, edges: {} });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('edgeItemLabel: every fired edge carries its count, like n8n', () => {
  it('says "1 item" -- an edge shows one item where the node chip hides it', () => {
    expect(edgeItemLabel(1)).toBe('1 item');
    expect(edgeItemLabel(3)).toBe('3 items');
    expect(edgeItemLabel(0)).toBe('0 items');
  });
  it('shows nothing for an unknown count', () => {
    expect(edgeItemLabel(null)).toBeNull();
  });
});

describe('itemChipLabel: hidden when 1', () => {
  it('shows a count for an array-sized output', () => {
    expect(itemChipLabel(3)).toBe('3 items');
    expect(itemChipLabel(2)).toBe('2 items');
  });
  it('hides the chip for exactly one item and for an unknown count', () => {
    expect(itemChipLabel(1)).toBeNull();
    expect(itemChipLabel(null)).toBeNull();
  });
  it('still shows 0 -- an emptied list is the answer to why a branch went quiet', () => {
    expect(itemChipLabel(0)).toBe('0 items');
  });
});

describe('formatDuration', () => {
  it('formats ms, seconds and minutes, and is null when a stamp is missing or backwards', () => {
    expect(formatDuration('2026-09-29T10:00:00.000Z', '2026-09-29T10:00:00.850Z')).toBe('850 ms');
    expect(formatDuration('2026-09-29T10:00:00.000Z', '2026-09-29T10:00:03.200Z')).toBe('3.2 s');
    expect(formatDuration('2026-09-29T10:00:00.000Z', '2026-09-29T10:01:05.000Z')).toBe('1m 05s');
    expect(formatDuration(null, '2026-09-29T10:00:00Z')).toBeNull();
    expect(formatDuration('2026-09-29T10:00:05Z', '2026-09-29T10:00:00Z')).toBeNull();
    expect(formatDuration('nope', 'nah')).toBeNull();
  });
});

describe('edgeVisual', () => {
  it('fired is solid, dead is dimmed, pending is plain', () => {
    expect(edgeVisual('fired', 'ok').className).toBe('flow-edge-fired');
    expect(edgeVisual('dead', null).className).toBe('flow-edge-dead');
    expect(edgeVisual(null, 'pending').className).toBe('');
  });
  it('marches ONLY on a fired edge into a running node', () => {
    expect(edgeVisual('fired', 'running').className).toContain('flow-edge-running');
    expect(edgeVisual('dead', 'running').className).not.toContain('flow-edge-running');
    expect(edgeVisual(null, 'running').className).not.toContain('flow-edge-running');
  });
});

const RUN: AutomationRun = {
  runId: 'r1', source: 'live', task: null,
  record: {
    status: 'complete', startedAt: 's', updatedAt: 'u',
    nodes: {
      wake: { status: 'ok', startedAt: '2026-09-29T10:00:00.000Z', completedAt: '2026-09-29T10:00:01.000Z', attempts: 1 },
      list: { status: 'ok', startedAt: null, completedAt: null, attempts: 1 },
      'phase/inner': { status: 'failed', startedAt: null, completedAt: null, attempts: 1 },
    },
  },
  outputs: {
    runId: 'r1',
    nodes: { wake: { outcome: 'ok', at: 'x' }, list: { outcome: 'ok', at: 'x', items: 4, error: null } },
    edges: { 'wake>list#main:0:0': 'fired' },
  },
};

describe('overlayFromRun', () => {
  it('maps top-level nodes only, with counts and edges from the recorded outputs', () => {
    const o = overlayFromRun(RUN);
    expect(Object.keys(o.nodes).sort()).toEqual(['list', 'wake']);
    expect(o.nodes['list'].items).toBe(4);
    expect(o.nodes['wake'].items).toBeNull();
    expect(o.nodes['wake'].completedAt).toBe('2026-09-29T10:00:01.000Z');
    expect(o.edges).toEqual({ 'wake>list#main:0:0': 'fired' });
  });
  it('a run recorded before outputs existed still gives statuses, with no counts and no edges', () => {
    const o = overlayFromRun({ ...RUN, outputs: null });
    expect(o.nodes['list'].items).toBeNull();
    expect(o.edges).toEqual({});
  });
  it('carries a per-node pinned flag when the server says so, and omits it when it does not', () => {
    const o = overlayFromRun({
      ...RUN,
      outputs: { ...RUN.outputs!, nodes: { ...RUN.outputs!.nodes, list: { outcome: 'ok', at: 'x', pinned: true } } },
    });
    expect(o.nodes['list'].pinned).toBe(true);
    expect('pinned' in o.nodes['wake']).toBe(false);
  });
  it('carries the recorded attempts of a node that took some, and none for a node that recorded 0', () => {
    const run: AutomationRun = {
      ...RUN,
      record: { ...RUN.record, nodes: { ...RUN.record.nodes, list: { ...RUN.record.nodes['list'], attempts: 3 }, wake: { ...RUN.record.nodes['wake'], attempts: 0 } } },
    };
    const o = overlayFromRun(run);
    expect(o.nodes['list'].attempts).toBe(3);
    expect('attempts' in o.nodes['wake']).toBe(false);
  });
  it('no run is the empty overlay', () => {
    expect(overlayFromRun(null)).toBe(EMPTY_OVERLAY);
  });
});

const SNAP: AutomationRunSnapshot = {
  name: 'demo', runId: 'p1', source: 'preview', status: 'running', startedAt: 's', updatedAt: 'u',
  nodes: {
    a: { status: 'ok', startedAt: null, completedAt: null, items: 2, error: null },
    b: { status: 'running', startedAt: null, completedAt: null, items: null, error: null },
    c: { status: 'pending', startedAt: null, completedAt: null, items: null, error: null },
    'c/inner': { status: 'ok', startedAt: null, completedAt: null, items: null, error: null },
  },
  edges: { e: 'fired' },
};

describe('the live snapshot', () => {
  it('becomes an overlay; a snapshot with no run is the empty overlay', () => {
    const o: RunOverlay = overlayFromSnapshot(SNAP);
    expect(o.nodes['a'].items).toBe(2);
    expect(overlayFromSnapshot({ ...SNAP, runId: null })).toBe(EMPTY_OVERLAY);
    expect(overlayFromSnapshot(undefined)).toBe(EMPTY_OVERLAY);
  });
  it('progress counts settled top-level nodes only', () => {
    expect(progressOf(SNAP)).toEqual({ settled: 1, total: 3 });
  });
});
