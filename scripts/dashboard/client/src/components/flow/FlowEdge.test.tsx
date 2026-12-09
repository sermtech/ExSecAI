// @vitest-environment jsdom
/**
 * The edge reads its run state from the overlay store. jsdom cannot paint a
 * real edge inside React Flow (no measured nodes), so the component is mounted
 * directly under the store; the pill and the animation are checked in a browser.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { Position, ReactFlowProvider, type EdgeProps } from '@xyflow/react';

import FlowEdge from './FlowEdge';
import { createRunOverlayStore, RunOverlayContext, type RunOverlay } from '../../lib/run-overlay';
import { IDLE_ACTIONS, NodeActionsContext, type NodeActions } from '../../lib/node-actions';

afterEach(cleanup);

// The label layer is a portal into React Flow's pane, which jsdom never mounts; render it in place.
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<typeof import('@xyflow/react')>()),
  EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const KEY = 'a>b#main:0:0';
const props = {
  id: 'e1', source: 'a', target: 'b', sourceX: 0, sourceY: 0, targetX: 100, targetY: 100,
  sourcePosition: Position.Bottom, targetPosition: Position.Top, data: { runKey: KEY },
} as unknown as EdgeProps;

const path = (overlay: RunOverlay) => {
  const { container } = render(
    <ReactFlowProvider>
      <RunOverlayContext.Provider value={createRunOverlayStore(overlay)}>
        <svg><FlowEdge {...props} /></svg>
      </RunOverlayContext.Provider>
    </ReactFlowProvider>,
  );
  return container.querySelector('path.react-flow__edge-path') as SVGPathElement;
};

const node = (status: 'ok' | 'running') => ({ status, items: null, error: null, startedAt: null, completedAt: null });

describe('FlowEdge', () => {
  it('a pending edge (no entry) carries no run class', () => {
    const el = path({ nodes: {}, edges: {} });
    expect(el.getAttribute('class')).not.toMatch(/flow-edge-(fired|dead|running)/);
  });

  it('a fired edge is marked fired; a dead one is marked dead', () => {
    expect(path({ nodes: { a: node('ok'), b: node('ok') }, edges: { [KEY]: 'fired' } }).getAttribute('class')).toContain('flow-edge-fired');
    cleanup();
    expect(path({ nodes: {}, edges: { [KEY]: 'dead' } }).getAttribute('class')).toContain('flow-edge-dead');
  });

  it('marches only into a running node', () => {
    expect(path({ nodes: { b: node('running') }, edges: { [KEY]: 'fired' } }).getAttribute('class')).toContain('flow-edge-running');
    cleanup();
    expect(path({ nodes: { b: node('ok') }, edges: { [KEY]: 'fired' } }).getAttribute('class')).not.toContain('flow-edge-running');
  });

  it('fails fast outside a canvas', () => {
    expect(() => render(<ReactFlowProvider><svg><FlowEdge {...props} /></svg></ReactFlowProvider>)).toThrow(/FlowCanvas/);
  });
});

describe('the edge is an n8n bezier, not a smoothstep (canvas slice 1)', () => {
  const dFor = (over: Partial<EdgeProps>) => {
    const { container } = render(
      <ReactFlowProvider>
        <RunOverlayContext.Provider value={createRunOverlayStore({ nodes: {}, edges: {} })}>
          <svg><FlowEdge {...props} {...over} /></svg>
        </RunOverlayContext.Provider>
      </ReactFlowProvider>,
    );
    const d = (container.querySelector('path.react-flow__edge-path') as SVGPathElement).getAttribute('d') ?? '';
    cleanup();
    return d;
  };

  it('a short left-to-right span is one cubic curve with no straight segment to S-kink on', () => {
    const d = dFor({ sourceX: 0, sourceY: 0, targetX: 40, targetY: 30, sourcePosition: Position.Right, targetPosition: Position.Left });
    expect(d).toMatch(/^M[^A-Za-z]+C[^A-Za-z]+$/);
  });

  it('two ports of one node leave from their own handles, so their curves differ (BUILD-24 without lanes)', () => {
    const p0 = dFor({ sourceHandleId: 'out-main-0', sourceX: 0, sourceY: 0 });
    const p1 = dFor({ sourceHandleId: 'out-main-1', sourceX: 0, sourceY: 20 });
    expect(p0).not.toBe(p1);
  });
});

describe('hovering an edge offers "+" and delete, like n8n (canvas slice 4)', () => {
  const mount = (actions: Partial<NodeActions>, over: Partial<EdgeProps> = {}) => render(
    <ReactFlowProvider>
      <RunOverlayContext.Provider value={createRunOverlayStore({ nodes: {}, edges: {} })}>
        <NodeActionsContext.Provider value={{ ...IDLE_ACTIONS, ...actions }}>
          <svg>
            <FlowEdge {...props} sourceHandleId="out-main-0" targetHandleId="in-0" {...over} />
          </svg>
        </NodeActionsContext.Provider>
      </RunOverlayContext.Provider>
    </ReactFlowProvider>,
  );
  const bar = () => document.querySelector('[data-edge-toolbar="e1"]');
  const labels = () => [...(bar()?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-label'));
  const edgeGroup = (c: HTMLElement) => c.querySelector('[data-edge-hover="e1"]') as Element;

  it('shows nothing until the pointer is over the edge, then a "+" and a trash button', () => {
    const { container } = mount({ editable: true });
    expect(bar()).toBeNull();
    fireEvent.mouseEnter(edgeGroup(container));
    expect(labels()).toEqual(['insert node on connection', 'delete connection']);
    fireEvent.mouseLeave(edgeGroup(container));
    expect(bar()).toBeNull();
  });

  it('stays while the pointer moves from the edge onto its own buttons', () => {
    const { container } = mount({ editable: true });
    fireEvent.mouseEnter(edgeGroup(container));
    fireEvent.mouseEnter(bar()!);
    fireEvent.mouseLeave(edgeGroup(container));
    expect(bar()).not.toBeNull();
  });

  it('a SELECTED edge shows them without hover (a tap on a touch screen)', () => {
    mount({ editable: true }, { selected: true });
    expect(labels()).toEqual(['insert node on connection', 'delete connection']);
  });

  it('a read-only document never offers them', () => {
    const { container } = mount({ editable: false }, { selected: true });
    fireEvent.mouseEnter(edgeGroup(container));
    expect(bar()).toBeNull();
  });

  it('"+" reports the edge by endpoints and ports; trash reports its id', () => {
    const onInsertOnEdge = vi.fn();
    const onDeleteEdge = vi.fn();
    mount({ editable: true, onInsertOnEdge, onDeleteEdge }, { selected: true });
    fireEvent.click(bar()!.querySelector('[aria-label="insert node on connection"]')!);
    expect(onInsertOnEdge).toHaveBeenCalledWith(
      { source: 'a', target: 'b', sourceHandle: 'out-main-0', targetHandle: 'in-0' },
      expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
    );
    fireEvent.click(bar()!.querySelector('[aria-label="delete connection"]')!);
    expect(onDeleteEdge).toHaveBeenCalledWith('e1');
  });
});
