// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

import { READABLE_FIT } from '../../lib/canvas-zoom';

/**
 * THE OPENING FIT, pinned at the seam jsdom can reach.
 *
 * React Flow's own `fitView` prop fits at init, before the cards are measured and
 * before saved positions land, so a long graph opened unfitted. `FitOnFirstLoad`
 * fits once the nodes HAVE been measured (`useNodesInitialized`), with the shared
 * readable floor, and never again -- a later fit would yank the view out from
 * under someone who has panned. jsdom measures nothing, so the real
 * measure-then-fit is only checked in a browser; here the two hooks are stand-ins.
 */

const fitView = vi.fn();
const setViewport = vi.fn();
let initialized = false;
/** The measured cards the canvas would report: a short graph unless a test says otherwise. */
let cards: { id: string; kind: string; y: number }[] = [];

vi.mock('@xyflow/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@xyflow/react')>()),
  useReactFlow: () => ({
    fitView,
    setViewport,
    getNodes: () => cards.map((c) => ({
      id: c.id, position: { x: 0, y: c.y }, data: { node: { kind: c.kind } }, measured: { width: 220, height: 90 },
    })),
    getEdges: () => [],
    getInternalNode: () => undefined,
  }),
  useNodesInitialized: () => initialized,
  useStore: (select: (s: { width: number; height: number }) => unknown) => select({ width: 1100, height: 700 }),
}));

import { FitOnFirstLoad } from './FlowCanvas';

beforeEach(() => {
  fitView.mockReset();
  setViewport.mockReset();
  initialized = false;
  cards = [{ id: 'wake', kind: 'trigger', y: 0 }, { id: 'one', kind: 'step', y: 140 }];
});
afterEach(cleanup);

describe('FitOnFirstLoad', () => {
  it('does nothing while the nodes are unmeasured', () => {
    render(<FitOnFirstLoad />);
    expect(fitView).not.toHaveBeenCalled();
  });

  it('fits once, with the shared readable options, when the nodes have been measured', () => {
    const { rerender } = render(<FitOnFirstLoad />);
    initialized = true;
    rerender(<FitOnFirstLoad />);
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith(READABLE_FIT);
  });

  it('never fits again on later renders or when nodes are re-measured', () => {
    initialized = true;
    const { rerender } = render(<FitOnFirstLoad />);
    initialized = false;
    rerender(<FitOnFirstLoad />);
    initialized = true;
    rerender(<FitOnFirstLoad />);
    rerender(<FitOnFirstLoad />);
    expect(fitView).toHaveBeenCalledTimes(1);
  });

  it('a graph too long for the readable floor opens ANCHORED on its trigger, not centred (BUILD-15)', () => {
    // The trigger is deliberately NOT first in the list: the entry is found by kind.
    cards = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, kind: i === 3 ? 'trigger' : 'step', y: i * 140 }));
    initialized = true;
    render(<FitOnFirstLoad />);
    expect(fitView).not.toHaveBeenCalled();
    expect(setViewport).toHaveBeenCalledTimes(1);
    const vp = setViewport.mock.calls[0][0] as { x: number; y: number; zoom: number };
    expect(vp.zoom).toBeGreaterThanOrEqual(READABLE_FIT.minZoom);
    expect(3 * 140 * vp.zoom + vp.y).toBe(32);
  });
});
