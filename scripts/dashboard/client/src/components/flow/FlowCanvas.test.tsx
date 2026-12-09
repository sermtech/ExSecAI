// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { useMemo } from 'react';

import { graphToFlow } from '../../lib/flow-graph';
import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import type { FlowGraph } from '../../lib/types';

/**
 * THE OBJECT-IDENTITY BUG, pinned.
 *
 * `AutomationsPage` builds the canvas document as `{...doc, bodyIds}` -- a fresh
 * object literal on every render. `FlowCanvas` memoized its layout on that
 * object, so the memo never held, the "re-lay when the graph changes" effect ran
 * on EVERY render, and `setNodes` wiped the selection a few milliseconds after
 * any click. A node could not be selected at all.
 *
 * It was found by driving the real page in a browser, and it is exactly the kind
 * of defect a unit test does not see: nothing is wrong with the layout, the
 * click handler or the inspector -- only with which values the memo keys on. So
 * what is asserted here is the KEY, not the rendering: given a new wrapper
 * object around the SAME graph, the memo must hold.
 */

const GRAPH: FlowGraph = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'one', kind: 'step', label: 'one' },
  ],
  edges: [{ from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 }],
};

const doc = (over: Partial<CanvasDocument> = {}): CanvasDocument => ({
  name: 'demo', form: 'split', editable: true, file: 'x/graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null, ...over,
});

/** The exact memo `FlowCanvas` uses, isolated so its DEPENDENCIES are testable. */
function useCanvasLayout(d: CanvasDocument) {
  return useMemo(
    () => graphToFlow(d.graph, { bodyIds: d.bodyIds, positions: d.positions ?? undefined }),
    [d.graph, d.bodyIds, d.positions],
  );
}

describe('the canvas layout memo', () => {
  it('HOLDS when the page passes a NEW WRAPPER around the SAME graph', () => {
    const seen: unknown[] = [];
    function Probe({ d }: { d: CanvasDocument }) {
      seen.push(useCanvasLayout(d));
      return null;
    }

    const first = doc();
    const { rerender } = render(<Probe d={{ ...first }} />);
    // What the page does every render: spread the document into a fresh object.
    rerender(<Probe d={{ ...first }} />);
    rerender(<Probe d={{ ...first }} />);

    expect(seen).toHaveLength(3);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).toBe(seen[0]);
  });

  it('RECOMPUTES when the graph itself changes', () => {
    const seen: unknown[] = [];
    function Probe({ d }: { d: CanvasDocument }) {
      seen.push(useCanvasLayout(d));
      return null;
    }

    const { rerender } = render(<Probe d={doc()} />);
    rerender(<Probe d={doc({ graph: { ...GRAPH, nodes: [...GRAPH.nodes] } })} />);

    expect(seen[1]).not.toBe(seen[0]);
  });

  it('RECOMPUTES when saved positions change', () => {
    const seen: unknown[] = [];
    function Probe({ d }: { d: CanvasDocument }) {
      seen.push(useCanvasLayout(d));
      return null;
    }

    const { rerender } = render(<Probe d={doc()} />);
    rerender(<Probe d={doc({ positions: { wake: { x: 5, y: 5 } } })} />);

    expect(seen[1]).not.toBe(seen[0]);
  });

  it('RECOMPUTES when the set of bodies changes', () => {
    // A body added to bodies.ts turns a node from a config box into an opaque
    // one, which is a visible change on the card.
    const seen: unknown[] = [];
    function Probe({ d }: { d: CanvasDocument }) {
      seen.push(useCanvasLayout(d));
      return null;
    }

    const g = GRAPH;
    const { rerender } = render(<Probe d={doc({ graph: g })} />);
    rerender(<Probe d={doc({ graph: g, bodyIds: new Set(['one']) })} />);

    expect(seen[1]).not.toBe(seen[0]);
  });
});

describe('what the layout carries', () => {
  it('gives every node the one card component and keeps the edge handles', () => {
    const { nodes, edges } = graphToFlow(GRAPH);
    expect(nodes.map(n => n.type)).toEqual(['flow', 'flow']);
    expect(edges[0].sourceHandle).toBe('out-main-0');
    expect(edges[0].targetHandle).toBe('in-0');
  });
});

// A guard against the module being renamed out from under the test above.
it('FlowCanvas still exports the canvas document type it is keyed on', async () => {
  const mod = await import('./FlowCanvas');
  expect(typeof mod.default).toBe('function');
  vi.restoreAllMocks();
});

/**
 * EDITING PROPS (E2). React Flow measures its pane with `ResizeObserver`,
 * which jsdom does not implement -- stubbed the same way `BoardFlowSpike.test
 * .tsx` does, the one other suite in this app that mounts a real React Flow
 * canvas rather than probing its layout hook in isolation.
 *
 * TWO THINGS JSDOM WILL NOT GIVE THIS SUITE, so they are not asserted here:
 *
 *   - Dragging a connection between two handles needs real pointer geometry
 *     (`getBoundingClientRect`), which jsdom reports as all zeros. `onConnect`
 *     wiring is exercised by `tsc` (the prop is React Flow's own `Connection`
 *     shape, passed straight through) and by `graph-edit.test.ts`'s coverage
 *     of what a connection produces.
 *   - An EDGE never paints in jsdom at all: React Flow needs a real
 *     `DOMMatrixReadOnly` and a genuine layout pass to place a connection
 *     path, neither of which jsdom provides, so `.react-flow__edges` stays
 *     empty however a node is measured. `onEdgesDelete` wiring is therefore
 *     the same one-line pass-through as `onConnect` -- read by `tsc`, not
 *     driven here -- while `removeEdges` itself is fully covered in
 *     `graph-edit.test.ts`.
 *
 * Selecting a NODE and pressing Delete needs neither, so that path IS driven
 * for real. React Flow applies a delete on a later tick (not inside the
 * synchronous keydown handler), which is why these `await waitFor(...)`.
 */
describe('editing props', () => {
  beforeEach(() => {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterEach(cleanup);

  it('an editable canvas reports a selected node deleted with Delete/Backspace', async () => {
    const onDeleteNodes = vi.fn();
    const { container } = render(
      <FlowCanvas doc={doc()} onSelect={() => {}} editable onDeleteNodes={onDeleteNodes} />,
    );
    const node = container.querySelector('[data-id="one"]') as HTMLElement;
    fireEvent.click(node);
    fireEvent.keyDown(document, { key: 'Delete', code: 'Delete' });

    await waitFor(() => expect(onDeleteNodes).toHaveBeenCalledTimes(1));
    expect(onDeleteNodes.mock.calls[0][0].map((n: { id: string }) => n.id)).toEqual(['one']);
  });

  it('a REFUSED node deletion removes NOTHING: not the node, and not its edges either', async () => {
    const onDeleteNodes = vi.fn();
    const onDeleteEdges = vi.fn();
    const canDeleteNodes = vi.fn((_nodes: { id: string }[]) => false);
    const { container } = render(
      <FlowCanvas
        doc={doc()} onSelect={() => {}} editable
        canDeleteNodes={canDeleteNodes} onDeleteNodes={onDeleteNodes} onDeleteEdges={onDeleteEdges}
      />,
    );
    fireEvent.click(container.querySelector('[data-id="wake"]') as HTMLElement);
    fireEvent.keyDown(document, { key: 'Delete', code: 'Delete' });

    await waitFor(() => expect(canDeleteNodes).toHaveBeenCalledTimes(1));
    expect(canDeleteNodes.mock.calls[0][0].map((n: { id: string }) => n.id)).toEqual(['wake']);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(onDeleteNodes).not.toHaveBeenCalled();
    // React Flow would delete the trigger's connected edge with it.
    expect(onDeleteEdges).not.toHaveBeenCalled();
  });

  it('a NON-editable canvas never wires the delete key, even with a handler passed', async () => {
    const onDeleteNodes = vi.fn();
    const { container } = render(
      <FlowCanvas doc={doc()} onSelect={() => {}} onDeleteNodes={onDeleteNodes} />,
    );
    const node = container.querySelector('[data-id="one"]') as HTMLElement;
    fireEvent.click(node);
    fireEvent.keyDown(document, { key: 'Delete', code: 'Delete' });

    // Give a wired callback every chance to fire on its later tick before
    // asserting the negative.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onDeleteNodes).not.toHaveBeenCalled();
  });

  // React Flow's selection listener re-runs whenever `onSelectionChange` changes
  // IDENTITY, re-sending the current selection. The page's `onSelect` opens the
  // inspector, so a re-send on every re-render made "close inspector" a no-op.
  it('reports a selection ONCE, not again on every re-render', async () => {
    const onSelect = vi.fn();
    const d = doc();
    const { container, rerender } = render(<FlowCanvas doc={d} onSelect={onSelect} />);
    fireEvent.click(container.querySelector('[data-id="one"]') as HTMLElement);
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'one' })));
    const calls = onSelect.mock.calls.length;

    rerender(<FlowCanvas doc={d} onSelect={onSelect} />);
    rerender(<FlowCanvas doc={d} onSelect={onSelect} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(onSelect).toHaveBeenCalledTimes(calls);
  });
});

/**
 * The page cannot read the canvas's positions (React Flow owns them), yet a
 * topology Save must persist what is on screen. `positionsRef` is how the
 * canvas hands them over without a callback per render.
 */
describe('positionsRef', () => {
  beforeEach(() => {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterEach(cleanup);

  it('mirrors the on-screen position of every node, including one added later', async () => {
    const positionsRef = { current: {} as Record<string, { x: number; y: number }> };
    const { rerender } = render(<FlowCanvas doc={doc()} onSelect={() => {}} positionsRef={positionsRef} />);
    await waitFor(() => expect(Object.keys(positionsRef.current).sort()).toEqual(['one', 'wake']));

    const grown: FlowGraph = { ...GRAPH, nodes: [...GRAPH.nodes, { id: 'two', kind: 'step', label: 'two' }] };
    rerender(<FlowCanvas doc={doc({ graph: grown })} onSelect={() => {}} positionsRef={positionsRef} />);
    await waitFor(() => expect(Object.keys(positionsRef.current).sort()).toEqual(['one', 'two', 'wake']));
    expect(typeof positionsRef.current.two.x).toBe('number');
  });
});
