// @vitest-environment jsdom
/**
 * BUILD-31 and BUILD-13 on the real canvas: a node the page just added becomes the
 * selection (the inspector used to keep the previous node), and a phone hides the
 * Tidy panel while keeping it mounted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/react';

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import type { FlowGraph } from '../../lib/types';

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'one', kind: 'step', label: 'one' },
  ],
  edges: [{ from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 }],
};
const WITH_NEW: FlowGraph = {
  ...GRAPH,
  nodes: [...GRAPH.nodes, { id: 'fresh', kind: 'step', label: 'fresh' }],
  edges: [...GRAPH.edges, { from: 'one', to: 'fresh', kind: 'main', port: 0, inputPort: 0 }],
};

const doc = (graph: FlowGraph): CanvasDocument => ({
  name: 'demo', form: 'split', editable: true, file: 'x/graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: [], effectiveUses: [], graph, problem: null,
});

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class { m22 = 1; };
});
afterEach(cleanup);

describe('a node the page just added', () => {
  it('becomes the selection once it is drawn, so the inspector follows it', async () => {
    const onSelect = vi.fn();
    const { rerender } = render(<FlowCanvas doc={doc(GRAPH)} editable onSelect={onSelect} />);
    rerender(<FlowCanvas doc={doc(WITH_NEW)} editable onSelect={onSelect} selectRequest={{ id: 'fresh', seq: 1 }} />);
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'fresh' })));
  });

  it('is selected once per request: a later render with the same request changes nothing', async () => {
    const onSelect = vi.fn();
    const { rerender } = render(<FlowCanvas doc={doc(WITH_NEW)} editable onSelect={onSelect} selectRequest={{ id: 'fresh', seq: 1 }} />);
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'fresh' })));
    const calls = onSelect.mock.calls.length;
    rerender(<FlowCanvas doc={doc(WITH_NEW)} editable onSelect={onSelect} selectRequest={{ id: 'fresh', seq: 1 }} />);
    expect(onSelect.mock.calls.length).toBe(calls);
  });
});

describe('hideTidy (a phone)', () => {
  it('leaves Tidy off the control rail but keeps the zoom row', () => {
    const { container } = render(<FlowCanvas doc={doc(GRAPH)} editable onSelect={() => {}} hideTidy />);
    const rail = container.querySelector('.react-flow__controls') as HTMLElement | null;
    expect(rail).toBeTruthy();
    expect(rail!.querySelector('[aria-label="fit whole graph"]')).toBeTruthy();
    expect(rail!.querySelector('[aria-label="Tidy up"]')).toBeNull();
    expect(rail!.querySelector('[aria-label="Layout options"]')).toBeNull();
  });
});

describe('Enter opens the selected node (canvas slice 6: a single click only selects)', () => {
  async function selectFresh(onOpen = vi.fn()) {
    const onSelect = vi.fn();
    const utils = render(<FlowCanvas doc={doc(WITH_NEW)} editable onSelect={onSelect} onOpen={onOpen} selectRequest={{ id: 'fresh', seq: 1 }} />);
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'fresh' })));
    return { ...utils, onOpen };
  }

  it('Enter on the canvas opens the one selected node', async () => {
    const { container, onOpen } = await selectFresh();
    fireEvent.keyDown(container.querySelector('.react-flow__pane')!, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'fresh' }));
  });

  it('Enter with nothing selected opens nothing', () => {
    const onOpen = vi.fn();
    const { container } = render(<FlowCanvas doc={doc(GRAPH)} editable onSelect={() => {}} onOpen={onOpen} />);
    fireEvent.keyDown(container.querySelector('.react-flow__pane')!, { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('Enter typed in a text field is the field\'s, not the canvas\'s', async () => {
    const { onOpen } = await selectFresh();
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    input.remove();
    expect(onOpen).not.toHaveBeenCalled();
  });
});
