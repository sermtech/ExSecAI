// @vitest-environment jsdom
/**
 * The Tidy controls on the real canvas (prototype, 2026-10-18; moved onto the
 * bottom-left control rail in canvas slice 2). What a layout LOOKS like is checked
 * in a browser; asserted here is what Tidy and Undo hand the page (the positions
 * and the direction it saves), and that the cards' ports follow the APPLIED
 * direction -- the picker once kept showing an undone one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent, waitFor, screen, within } from '@testing-library/react';

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import type { FlowGraph } from '../../lib/types';

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'one', kind: 'step', label: 'one' },
    { id: 'two', kind: 'step', label: 'two' },
  ],
  edges: [
    { from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 },
    { from: 'one', to: 'two', kind: 'main', port: 0, inputPort: 0 },
  ],
};

const doc = (over: Partial<CanvasDocument> = {}): CanvasDocument => ({
  name: 'demo', form: 'split', editable: true, file: 'x/graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null, ...over,
});

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // The fit after a Tidy reads the viewport zoom through this; jsdom has none.
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class { m22 = 1; };
});
afterEach(cleanup);

/** The side React Flow drew a card's input handle on: 'top' or 'left'. */
const inputSide = (c: HTMLElement, id: string) =>
  c.querySelector(`[data-id="${id}"] .react-flow__handle.target:not([data-handleid^="ref"])`)?.classList.contains('react-flow__handle-left') ? 'left' : 'top';

const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
/** The direction, Wrap and spacing choices sit in a flyout off the rail's "Layout options" button. */
const openOptions = () => fireEvent.click(screen.getByRole('button', { name: 'Layout options' }));

describe('Tidy', () => {
  it('opens left to right when nothing chose a direction (n8n), with the ports on the sides', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(inputSide(container, 'one')).toBe('left');
    openOptions();
    expect(pressed('Right')).toBe('true');
    expect(pressed('Down')).toBe('false');
  });

  it('hands the page every position and the chosen direction, and moves the ports to the sides', async () => {
    const onTidied = vi.fn();
    const { container } = render(<FlowCanvas doc={doc({ direction: 'DOWN' })} onSelect={() => {}} onTidied={onTidied} />);
    expect(inputSide(container, 'one')).toBe('top');

    openOptions();
    fireEvent.click(screen.getByRole('button', { name: /Right/ }));
    // Unwrapped, so a three-node chain is one row and the order below is the direction's.
    fireEvent.click(screen.getByRole('switch', { name: /Wrap/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Tidy up' }));

    await waitFor(() => expect(onTidied).toHaveBeenCalledTimes(1), { timeout: 5000 }); // elkjs loads on demand; slow under a parallel run
    const [positions, direction] = onTidied.mock.calls[0];
    expect(direction).toBe('RIGHT');
    expect(Object.keys(positions).sort()).toEqual(['one', 'two', 'wake']);
    // Left to right: each step sits to the right of the one feeding it.
    expect(positions.one.x).toBeGreaterThan(positions.wake.x);
    await waitFor(() => expect(inputSide(container, 'one')).toBe('left'), { timeout: 5000 });
  });

  it('Undo puts back the positions AND the direction, and the picker follows it', async () => {
    const onTidied = vi.fn();
    const { container } = render(<FlowCanvas doc={doc({ direction: 'RIGHT' })} onSelect={() => {}} onTidied={onTidied} />);
    openOptions();
    expect(pressed('Right')).toBe('true');
    expect(inputSide(container, 'one')).toBe('left');

    fireEvent.click(screen.getByRole('button', { name: /Down/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Tidy up' }));
    await waitFor(() => expect(onTidied).toHaveBeenCalledTimes(1), { timeout: 5000 }); // elkjs loads on demand; slow under a parallel run
    const before = onTidied.mock.calls[0][0];

    fireEvent.click(await screen.findByRole('button', { name: /Undo/ }));
    expect(onTidied).toHaveBeenCalledTimes(2);
    const [undone, direction] = onTidied.mock.calls[1];
    expect(direction).toBe('RIGHT');
    expect(undone).not.toEqual(before);
    expect(pressed('Right')).toBe('true');
    expect(pressed('Down')).toBe('false');
    await waitFor(() => expect(inputSide(container, 'one')).toBe('left'), { timeout: 5000 });
  });
});

/*
 * THE CONTROL RAIL (canvas slice 2): n8n keeps its canvas controls in one rail at
 * the bottom left. Tidy and its choices live there now, not in a top-left panel
 * over the graph, and a "+" opens the add-node palette.
 */
describe('the control rail', () => {
  const rail = (c: HTMLElement) => c.querySelector('.react-flow__controls') as HTMLElement;

  it('holds Tidy up and the layout options beside zoom and fit, and nothing sits top-left', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(rail(container)).toBeTruthy();
    expect(rail(container).className).toContain('bottom');
    expect(rail(container).className).toContain('left');
    expect(within(rail(container)).getByRole('button', { name: 'Tidy up' })).toBeTruthy();
    expect(within(rail(container)).getByRole('button', { name: 'Layout options' })).toBeTruthy();
    expect(within(rail(container)).getByRole('button', { name: 'fit whole graph' })).toBeTruthy();
    expect(container.querySelector('.react-flow__panel.top.left')).toBeNull();
  });

  it('the layout options flyout carries Down, Right, Wrap and the spacing, and Escape closes it', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(screen.queryByRole('switch', { name: /Wrap/ })).toBeNull();
    openOptions();
    const flyout = within(rail(container));
    expect(flyout.getByRole('button', { name: /Down/ })).toBeTruthy();
    expect(flyout.getByRole('button', { name: /Right/ })).toBeTruthy();
    expect(flyout.getByRole('switch', { name: /Wrap/ })).toBeTruthy();
    expect(flyout.getByRole('combobox', { name: 'spacing' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('switch', { name: /Wrap/ })).toBeNull();
  });

  it('"+" on the rail asks the page to open the add-node palette at the button', () => {
    const onAddNode = vi.fn();
    const { container } = render(<FlowCanvas doc={doc()} editable onSelect={() => {}} onAddNode={onAddNode} />);
    fireEvent.click(within(rail(container)).getByRole('button', { name: 'Add a node' }));
    expect(onAddNode).toHaveBeenCalledTimes(1);
    const [point] = onAddNode.mock.calls[0];
    expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
  });

  it('no "+" when the graph cannot be edited', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} onAddNode={() => {}} />);
    expect(within(rail(container)).queryByRole('button', { name: 'Add a node' })).toBeNull();
  });

  it('a Tidy\'s Undo survives Tidy being hidden and shown again (hideTidy, a phone)', async () => {
    const onTidied = vi.fn();
    const { rerender } = render(<FlowCanvas doc={doc()} onSelect={() => {}} onTidied={onTidied} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tidy up' }));
    await waitFor(() => expect(onTidied).toHaveBeenCalledTimes(1), { timeout: 5000 });
    await screen.findByRole('button', { name: /Undo/ });
    rerender(<FlowCanvas doc={doc()} onSelect={() => {}} onTidied={onTidied} hideTidy />);
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    rerender(<FlowCanvas doc={doc()} onSelect={() => {}} onTidied={onTidied} />);
    expect(screen.getByRole('button', { name: /Undo/ })).toBeTruthy();
  });
});
