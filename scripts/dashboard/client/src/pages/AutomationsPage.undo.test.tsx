// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import AutomationsPage from './AutomationsPage';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { FlowDocument, FlowGraph } from '../lib/types';

/**
 * The page half of undo/redo (canvas slice 7, fix round 1): WHERE Ctrl+Z acts and
 * what a Tidy does to the history. The canvas is a stand-in whose buttons report a
 * drag and a Tidy exactly as `FlowCanvas` does, and which shows the last move request.
 */

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }, { id: 'body', kind: 'step', label: 'body' }],
  edges: [{ from: 'wake', to: 'body', kind: 'main', port: 0, inputPort: 0 }],
};
const DOC: FlowDocument = {
  name: 'demo', form: 'split', editable: true, file: 'graph.json', bodiesFile: null,
  mtimeMs: 7, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null,
};

const layoutMutate = vi.fn();

vi.mock('../components/flow/FlowCanvas', () => ({
  default: ({ onNodesMoved, onTidied, moveRequest, positionsRef }: {
    onNodesMoved?: (p: Record<string, { x: number; y: number }>, before: Record<string, { x: number; y: number }>) => void;
    onTidied?: (p: Record<string, { x: number; y: number }>, d: 'DOWN' | 'RIGHT') => void;
    moveRequest?: { positions: Record<string, { x: number; y: number }>; seq: number } | null;
    positionsRef?: { current: Record<string, { x: number; y: number }> };
  }) => {
    if (positionsRef) positionsRef.current = { wake: { x: 0, y: 0 }, body: { x: 500, y: 0 } };
    return (
      <div data-testid="canvas">
        <button onClick={() => onNodesMoved?.({ wake: { x: 0, y: 0 }, body: { x: 500, y: 0 } }, { body: { x: 200, y: 0 } })}>drag body</button>
        <button onClick={() => onTidied?.({ wake: { x: 0, y: 0 }, body: { x: 300, y: 0 } }, 'RIGHT')}>tidy</button>
        <span>{`move-request ${moveRequest ? JSON.stringify(moveRequest.positions) : 'none'}`}</span>
      </div>
    );
  },
}));
vi.mock('../components/flow/AddNodeMenu', () => ({ default: () => null }));
vi.mock('../components/flow/PreviewForm', () => ({ default: () => null }));
vi.mock('../components/flow/DescribeIt', () => ({ default: () => null }));
vi.mock('../components/flow/AutomationList', () => ({ default: () => null }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));

const idle = { data: undefined, error: null, isLoading: false, isFetching: false, refetch: vi.fn() };
vi.mock('../hooks/useReferences', () => ({
  useReferences: () => ({ data: { references: [], problems: [], partial: false }, isError: false }),
}));
vi.mock('../hooks/useRunFollow', () => ({
  useRunFollow: () => ({ mode: 'none', snapshot: null, overlay: { nodes: {}, edges: {} }, follow: () => {}, dismiss: () => {} }),
}));
vi.mock('../hooks/useAutomations', () => ({
  useArming: () => ({ isLoading: false, error: null, data: undefined }),
  useAutomations: () => ({ ...idle, data: [] }),
  useAutomationGraph: (name: string | null) => ({ ...idle, data: name ? DOC : undefined }),
  useWorkflowGraph: () => idle,
  useAutomationBodies: () => idle,
  useAutomationRuns: () => idle,
  useAutomationRun: () => idle,
  useAgentHarnesses: () => idle,
  useNodeCatalog: () => idle,
  useSaveAutomationGraph: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useSaveLayout: () => ({ mutate: layoutMutate }),
}));
vi.mock('../hooks/useAutomationPins', () => ({ useAutomationPins: () => ({ data: {} }) }));
vi.mock('../hooks/useWorkflows', () => ({ useWorkflows: () => ({ data: [] }) }));

beforeEach(() => {
  installMatchMedia(false);
  layoutMutate.mockReset();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function open() {
  render(
    <MemoryRouter initialEntries={['/automations/automation:demo']}>
      <Routes><Route path="/automations/:name" element={<AutomationsPage />} /></Routes>
    </MemoryRouter>,
  );
}
const ctrlZ = (target: Element = document.body) => fireEvent.keyDown(target, { key: 'z', ctrlKey: true });
const moveShown = () => screen.queryByText(/^move-request /)?.textContent ?? null;

describe('Ctrl+Z acts only where the canvas is', () => {
  it('undoes a drag while the Canvas tab is shown (the control case)', () => {
    open();
    fireEvent.click(screen.getByText('drag body'));
    ctrlZ();
    expect(moveShown()).toBe('move-request {"body":{"x":200,"y":0}}');
  });

  it('does nothing on another tab: no hidden undo, no layout.json write', async () => {
    open();
    fireEvent.click(screen.getByText('drag body'));
    await act(async () => { vi.advanceTimersByTime(2000); });
    layoutMutate.mockReset();
    fireEvent.click(screen.getByRole('tab', { name: /Runs/ }));
    ctrlZ();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(layoutMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: /Canvas/ }));
    expect(moveShown()).toBe('move-request none');
  });

  it('does nothing when the key is pressed inside a dialog over the canvas', () => {
    open();
    fireEvent.click(screen.getByText('drag body'));
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inside = document.createElement('button');
    dialog.appendChild(inside);
    document.body.appendChild(dialog);
    ctrlZ(inside);
    expect(moveShown()).toBe('move-request none');
    dialog.remove();
  });
});

describe('what a drag saves (finding 4)', () => {
  it('sends the direction on screen, so positions are never saved without the direction they were laid out in', async () => {
    open();
    fireEvent.click(screen.getByText('drag body'));
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(layoutMutate).toHaveBeenCalledWith(expect.objectContaining({ name: 'demo', direction: 'RIGHT' }));
  });
});

describe('a Tidy and the undo history', () => {
  it('Ctrl+Z after drag-then-Tidy does not put the dragged node back on top of the tidied layout', async () => {
    open();
    fireEvent.click(screen.getByText('drag body'));
    fireEvent.click(screen.getByText('tidy'));
    await act(async () => { vi.advanceTimersByTime(2000); });
    layoutMutate.mockReset();
    ctrlZ();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(moveShown()).toBe('move-request none');
    expect(layoutMutate).not.toHaveBeenCalled();
  });
});
