// @vitest-environment jsdom
/**
 * The canvas context-menu hook (C1/C9): right-click on a node or the background, and
 * Shift+F10 / the Menu key on the canvas surface, all report ONE target to the page.
 * The menu itself is the page's (ui/ContextMenu). jsdom has no layout, so the keyboard
 * path's point is only checked for being finite.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';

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
const doc: CanvasDocument = {
  name: 'demo', form: 'split', editable: true, file: 'x/graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null,
};

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class { m22 = 1; };
});
afterEach(cleanup);

const card = (c: HTMLElement, id: string) => c.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement;

describe('FlowCanvas onContextMenu', () => {
  it('right-click on a node reports that node and the pointer point, and selects it', async () => {
    const onContextMenu = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(<FlowCanvas doc={doc} onSelect={onSelect} onContextMenu={onContextMenu} />);
    const notPrevented = fireEvent.contextMenu(card(container, 'one'), { clientX: 120, clientY: 80 });
    expect(notPrevented).toBe(false);
    expect(onContextMenu).toHaveBeenCalledWith({ nodeId: 'one', point: { x: 120, y: 80 }, opener: card(container, 'one') });
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'one' })));
  });

  it('right-click on the background reports a null node', () => {
    const onContextMenu = vi.fn();
    const { container } = render(<FlowCanvas doc={doc} onSelect={() => {}} onContextMenu={onContextMenu} />);
    fireEvent.contextMenu(container.querySelector('.react-flow__pane')!, { clientX: 5, clientY: 6 });
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    const arg = onContextMenu.mock.calls[0][0];
    expect(arg.nodeId).toBeNull();
    expect(arg.point).toEqual({ x: 5, y: 6 });
    expect(arg.opener).toBe(container.querySelector('.react-flow'));
  });

  it('Shift+F10 with a selected node reports that node', async () => {
    const onContextMenu = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(<FlowCanvas doc={doc} onSelect={onSelect} onContextMenu={onContextMenu} />);
    fireEvent.click(card(container, 'one'));
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'one' })));
    const notPrevented = fireEvent.keyDown(document.body, { key: 'F10', shiftKey: true });
    expect(notPrevented).toBe(false);
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    const arg = onContextMenu.mock.calls[0][0];
    expect(arg.nodeId).toBe('one');
    expect(arg.opener).toBe(card(container, 'one'));
    expect(Number.isFinite(arg.point.x) && Number.isFinite(arg.point.y)).toBe(true);
  });

  it('the Menu key on the background with nothing selected reports null', () => {
    const onContextMenu = vi.fn();
    const { container } = render(<FlowCanvas doc={doc} onSelect={() => {}} onContextMenu={onContextMenu} />);
    fireEvent.keyDown(container.querySelector('.react-flow__pane')!, { key: 'ContextMenu' });
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenu.mock.calls[0][0].nodeId).toBeNull();
  });

  it('Shift+F10 while focus is in a text input does nothing', () => {
    const onContextMenu = vi.fn();
    render(<FlowCanvas doc={doc} onSelect={() => {}} onContextMenu={onContextMenu} />);
    const input = document.createElement('input');
    document.body.appendChild(input);
    const notPrevented = fireEvent.keyDown(input, { key: 'F10', shiftKey: true });
    expect(notPrevented).toBe(true);
    expect(onContextMenu).not.toHaveBeenCalled();
    input.remove();
  });

  it('without the prop the browser keeps its own menu', () => {
    const { container } = render(<FlowCanvas doc={doc} onSelect={() => {}} />);
    expect(fireEvent.contextMenu(card(container, 'one'))).toBe(true);
    expect(fireEvent.contextMenu(container.querySelector('.react-flow__pane')!)).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: 'F10', shiftKey: true })).toBe(true);
  });
});
