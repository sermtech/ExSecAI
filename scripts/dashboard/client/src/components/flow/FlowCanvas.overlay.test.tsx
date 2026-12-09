// @vitest-environment jsdom
/**
 * The run overlay on the real canvas.
 *
 * Two contracts: (1) a run's status arriving (or changing) must NOT re-lay-out the
 * canvas or move a node -- it reaches the cards through the overlay store, not
 * through `graphToFlow`; (2) the cards draw what the store says: spinner while
 * running, a check when ok, the error on failure, an item chip only when the count
 * is not 1. jsdom paints no edges, so edge visuals are checked in a browser.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('../../lib/flow-graph', async (orig) => {
  const actual = await orig<typeof import('../../lib/flow-graph')>();
  return { ...actual, graphToFlow: vi.fn(actual.graphToFlow) };
});

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import { graphToFlow } from '../../lib/flow-graph';
import type { NodeRunView, RunOverlay } from '../../lib/run-overlay';
import type { FlowGraph } from '../../lib/types';

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'list', kind: 'step', label: 'list' },
    { id: 'done', kind: 'step', label: 'done' },
  ],
  edges: [
    { from: 'wake', to: 'list', kind: 'main', port: 0, inputPort: 0 },
    { from: 'list', to: 'done', kind: 'main', port: 0, inputPort: 0 },
  ],
};

const doc = (): CanvasDocument => ({
  name: 'demo', form: 'split', editable: true, file: 'x/graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null,
});

const view = (over: Partial<NodeRunView>): NodeRunView => ({
  status: 'ok', items: null, error: null, startedAt: null, completedAt: null, ...over,
});
const overlay = (nodes: Record<string, NodeRunView>): RunOverlay => ({ nodes, edges: {} });

beforeEach(() => {
  vi.mocked(graphToFlow).mockClear();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const card = (container: HTMLElement, id: string) => container.querySelector(`[data-id="${id}"]`) as HTMLElement;
const inner = (container: HTMLElement, id: string) => card(container, id).querySelector('[data-run-status]') as HTMLElement | null;
const transforms = (container: HTMLElement) =>
  ['wake', 'list', 'done'].map((id) => card(container, id).style.transform);

describe('a run status change does not move anything', () => {
  it('does not re-run the layout and leaves every node where it was', () => {
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({})} />);
    const calls = vi.mocked(graphToFlow).mock.calls.length;
    const before = transforms(container);
    expect(before.every((t) => t.startsWith('translate('))).toBe(true);

    rerender(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ wake: view({ status: 'ok' }), list: view({ status: 'running' }) })} />);
    rerender(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ wake: view({ status: 'ok' }), list: view({ status: 'ok', items: 3 }), done: view({ status: 'running' }) })} />);

    expect(vi.mocked(graphToFlow).mock.calls.length).toBe(calls);
    expect(transforms(container)).toEqual(before);
  });
});

describe('the card draws what the store says', () => {
  it('a running node says Running and pulses; a finished one says Done', () => {
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ list: view({ status: 'running' }) })} />);
    expect(inner(container, 'list')?.getAttribute('data-run-status')).toBe('running');
    expect(card(container, 'list').querySelector('[data-run-badge="running"]')).not.toBeNull();
    expect(card(container, 'list').querySelector('span.motion-safe\\:animate-pulse')).not.toBeNull();

    rerender(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ list: view({ status: 'ok' }) })} />);
    expect(card(container, 'list').querySelector('[data-run-badge="running"]')).toBeNull();
    expect(card(container, 'list').querySelector('[data-run-badge="ok"]')).not.toBeNull();
  });

  it('a failed node says Failed (icon + word) and carries its error as the tooltip', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} overlay={overlay({ list: view({ status: 'failed', error: 'quota exceeded' }) })} />);
    const badge = card(container, 'list').querySelector('[data-run-badge="failed"]');
    expect(badge?.getAttribute('title')).toBe('quota exceeded');
    expect(card(container, 'list').textContent).toContain('Failed');
  });

  it('a skipped node is dimmed', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} overlay={overlay({ done: view({ status: 'skipped' }) })} />);
    expect(inner(container, 'done')?.className).toContain('opacity-60');
  });

  it('the item chip shows for an array and is HIDDEN when the count is 1 or unknown', () => {
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ list: view({ items: 3 }) })} />);
    expect(card(container, 'list').textContent).toContain('3 items');

    rerender(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ list: view({ items: 1 }) })} />);
    expect(card(container, 'list').textContent).not.toMatch(/\bitems?\b/);

    rerender(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ list: view({ items: null }) })} />);
    expect(card(container, 'list').textContent).not.toMatch(/\bitems?\b/);
  });

  it('shows the duration of a finished node', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} overlay={overlay({
      list: view({ startedAt: '2026-09-29T10:00:00.000Z', completedAt: '2026-09-29T10:00:03.200Z' }),
    })} />);
    expect(card(container, 'list').textContent).toContain('3.2 s');
  });

  it('with no overlay a node claims nothing: no status, no badge', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(inner(container, 'list')).toBeNull();
    expect(card(container, 'list').querySelector('[data-run-badge]')).toBeNull();
  });

  it('a push replaces the overlay in place (no remount): the same card element updates', () => {
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({})} />);
    const el = card(container, 'list');
    act(() => {
      rerender(<FlowCanvas doc={d} onSelect={() => {}} overlay={overlay({ list: view({ status: 'ok' }) })} />);
    });
    expect(card(container, 'list')).toBe(el);
  });
});

describe('the PINNED marker', () => {
  const marker = (container: HTMLElement, id: string) =>
    card(container, id).querySelector('[data-pinned-marker]')?.getAttribute('data-pinned-marker') ?? null;

  it('marks a node that has a pin, and only that node, without re-laying-out', () => {
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={() => {}} />);
    expect(marker(container, 'list')).toBeNull();
    const calls = vi.mocked(graphToFlow).mock.calls.length;
    const before = transforms(container);

    rerender(<FlowCanvas doc={d} onSelect={() => {}} pinnedIds={new Set(['list'])} />);
    expect(marker(container, 'list')).toBe('pinned');
    expect(marker(container, 'done')).toBeNull();
    expect(vi.mocked(graphToFlow).mock.calls.length).toBe(calls);
    expect(transforms(container)).toEqual(before);
  });

  it('says the run USED the pin when the overlay carries pinned, even without a pins entry', () => {
    const { container } = render(
      <FlowCanvas doc={doc()} onSelect={() => {}} overlay={overlay({ list: view({ pinned: true }) })} />,
    );
    expect(marker(container, 'list')).toBe('used');
  });

  it('tolerates an overlay entry with no pinned field', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} overlay={overlay({ list: view({}) })} />);
    expect(marker(container, 'list')).toBeNull();
  });
});
