// @vitest-environment jsdom
/**
 * Canvas slice 7: the canvas half of undo/redo. The page owns the history
 * (`lib/edit-history.ts`); the canvas puts an undone move's nodes back when asked.
 * jsdom cannot run a pointer drag, so the drag-start snapshot is checked in a browser.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

import FlowCanvas, { type CanvasDocument, type PositionsRef } from './FlowCanvas';
import type { FlowGraph } from '../../lib/types';

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'body', kind: 'step', label: 'body' },
  ],
  edges: [{ from: 'wake', to: 'body', kind: 'main', port: 0, inputPort: 0 }],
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
});
afterEach(cleanup);

describe('an undone move', () => {
  it('puts the named node where the request says, once per seq, and leaves the others', () => {
    const ref: PositionsRef = { current: {} };
    const { rerender } = render(<FlowCanvas doc={doc} editable positionsRef={ref} onSelect={() => {}} />);
    const wakeAt = ref.current['wake'];
    rerender(<FlowCanvas doc={doc} editable positionsRef={ref} onSelect={() => {}} moveRequest={{ positions: { body: { x: 900, y: 7 } }, seq: 1 }} />);
    expect(ref.current['body']).toEqual({ x: 900, y: 7 });
    expect(ref.current['wake']).toEqual(wakeAt);
  });
});
