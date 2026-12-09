// @vitest-environment jsdom
/**
 * Reference lines on the real canvas. jsdom paints no edges, so what is checked
 * here is the contract around them: fetching or toggling references never
 * re-lays-out or moves a node, the card carries the invisible ports the lines
 * attach to, and a highlight dims the other cards. The lines' look and hover are
 * checked in a browser.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('../../lib/flow-graph', async (orig) => {
  const actual = await orig<typeof import('../../lib/flow-graph')>();
  return { ...actual, graphToFlow: vi.fn(actual.graphToFlow) };
});

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import { graphToFlow } from '../../lib/flow-graph';
import type { ReferenceLink } from '../../lib/api/automations.references';
import { referenceHighlight } from '../../lib/reference-highlight';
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

const REFS: ReferenceLink[] = [
  { from: 'list', to: 'done', setting: 'prompt', expr: 'list.body', root: 'node', upstream: true, problem: null },
];

beforeEach(() => {
  vi.mocked(graphToFlow).mockClear();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => { cleanup(); referenceHighlight.clear(); });

const card = (container: HTMLElement, id: string) => container.querySelector(`[data-id="${id}"]`) as HTMLElement;
const transforms = (container: HTMLElement) => ['wake', 'list', 'done'].map((id) => card(container, id).style.transform);
const mark = (container: HTMLElement, id: string) =>
  card(container, id).querySelector('[data-reference-highlight]')?.getAttribute('data-reference-highlight') ?? null;

describe('references do not move nodes', () => {
  it('arriving, toggling and changing references neither re-lays-out nor moves a card', () => {
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={() => {}} />);
    const calls = vi.mocked(graphToFlow).mock.calls.length;
    const before = transforms(container);
    expect(before.every((t) => t.startsWith('translate('))).toBe(true);

    rerender(<FlowCanvas doc={d} onSelect={() => {}} references={REFS} showReferences={false} />);
    rerender(<FlowCanvas doc={d} onSelect={() => {}} references={REFS} showReferences />);
    rerender(<FlowCanvas doc={d} onSelect={() => {}} references={[]} showReferences />);

    expect(vi.mocked(graphToFlow).mock.calls.length).toBe(calls);
    expect(transforms(container)).toEqual(before);
  });

  it('a highlight changes card classes only, not positions or the layout', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} references={REFS} showReferences />);
    const calls = vi.mocked(graphToFlow).mock.calls.length;
    const before = transforms(container);
    act(() => referenceHighlight.highlight(['list', 'done']));
    expect(vi.mocked(graphToFlow).mock.calls.length).toBe(calls);
    expect(transforms(container)).toEqual(before);
  });
});

describe('cards and highlight', () => {
  it('every card has invisible, unconnectable reference ports on its right edge', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    const out = card(container, 'list').querySelector('[data-handleid="ref-out"]');
    const into = card(container, 'list').querySelector('[data-handleid="ref-in"]');
    expect(out?.getAttribute('data-handlepos')).toBe('right');
    expect(into?.getAttribute('data-handlepos')).toBe('right');
    expect(out?.className).toContain('pointer-events-none');
  });

  it('a highlight lights the named cards and dims the rest; clear restores', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(mark(container, 'list')).toBeNull();
    act(() => referenceHighlight.highlight(['list']));
    expect(mark(container, 'list')).toBe('on');
    expect(mark(container, 'done')).toBe('dim');
    expect(card(container, 'done').querySelector('[data-reference-highlight]')?.className).toContain('opacity-40');
    act(() => referenceHighlight.clear());
    expect(mark(container, 'done')).toBeNull();
  });

  it('unmounting the canvas clears a highlight it left behind', () => {
    const { unmount } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    act(() => referenceHighlight.highlight(['list']));
    unmount();
    expect(referenceHighlight.stateOf('done')).toBeNull();
  });
});
