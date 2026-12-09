// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { useContext } from 'react';

import { FlowDirectionContext } from '../../lib/flow-autolayout';

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import { CATALOG } from '../../lib/node-catalog.fixture';
import type { RunOverlay } from '../../lib/run-overlay';
import type { FlowGraph } from '../../lib/types';

/**
 * The card names what a node IS. Every card used to say "step" with one icon, so
 * a Google read, an AI writer and a notifier were indistinguishable at a glance.
 * The type's label and its catalog GROUP's icon come from the node catalog -- the
 * card holds no list of node types. Rendered through the real canvas because
 * React Flow supplies the card's context; jsdom measures nothing, so the pixels
 * are only checked in a browser.
 */

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'inbox', kind: 'step', type: 'google', label: 'inbox', config: { command: 'gmail-search' } },
    { id: 'gate', kind: 'branch', type: 'if', label: 'gate', outputs: ['true', 'false'], config: {} },
    { id: 'draft', kind: 'step', type: 'write', label: 'draft', config: { prompt: 'p' } },
    { id: 'ping', kind: 'step', type: 'notify', label: 'ping', config: { text: 't' } },
    { id: 'plain', kind: 'step', label: 'plain' },
    { id: 'join', kind: 'merge', label: 'join' },
  ],
  edges: [
    { from: 'wake', to: 'inbox', kind: 'main', port: 0, inputPort: 0 },
    { from: 'inbox', to: 'gate', kind: 'main', port: 0, inputPort: 0 },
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
});
afterEach(cleanup);

const card = (container: HTMLElement, id: string) => container.querySelector(`[data-id="${id}"]`) as HTMLElement;
const tile = (container: HTMLElement, id: string) => card(container, id).querySelector('[data-group]') as HTMLElement | null;

describe('FlowNodeCard: the node type and its group icon', () => {
  it('shows the TYPE label and tags the tile with the catalog group', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} onSelect={() => {}} />);
    expect(card(container, 'inbox').textContent).toContain('Google');
    expect(tile(container, 'inbox')?.getAttribute('data-group')).toBe('read');
    expect(tile(container, 'gate')?.getAttribute('data-group')).toBe('logic');
    expect(card(container, 'gate').textContent).toContain('If');
    expect(tile(container, 'draft')?.getAttribute('data-group')).toBe('think');
    expect(tile(container, 'ping')?.getAttribute('data-group')).toBe('report');
  });

  it('two different groups do not share one icon', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} onSelect={() => {}} />);
    const svg = (id: string) => tile(container, id)!.querySelector('svg')!.getAttribute('class');
    const classes = new Set(['inbox', 'gate', 'draft', 'ping'].map(svg));
    expect(classes.size).toBe(4);
  });

  it('a node with no catalog entry keeps its kind, and a trigger or merge keeps its own icon', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} onSelect={() => {}} />);
    expect(tile(container, 'plain')).toBeNull();
    expect(card(container, 'plain').textContent).toContain('step');
    expect(tile(container, 'wake')).toBeNull();
    expect(tile(container, 'join')).toBeNull();
  });

  it('without a catalog every card falls back to the kind, never a guessed type', () => {
    const { container } = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(tile(container, 'inbox')).toBeNull();
    expect(card(container, 'inbox').textContent).not.toContain('Google');
  });
});

describe('FlowNodeCard: ports follow the direction', () => {
  it('by default the graph runs left to right: inputs on the left, outputs on the right', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} onSelect={() => {}} />);
    const inbox = card(container, 'inbox');
    expect(inbox.querySelector('.target')?.getAttribute('data-handlepos')).toBe('left');
    expect(inbox.querySelector('.source')?.getAttribute('data-handlepos')).toBe('right');
  });

  it('a graph saved top to bottom: inputs sit on top and outputs underneath', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG, direction: 'DOWN' })} onSelect={() => {}} />);
    const inbox = card(container, 'inbox');
    expect(inbox.querySelector('.target')?.getAttribute('data-handlepos')).toBe('top');
    expect(inbox.querySelector('.source')?.getAttribute('data-handlepos')).toBe('bottom');
  });

  it('saved positions with no direction (an old flat layout, or drags only) still read top to bottom (finding 4)', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG, positions: { inbox: { x: 0, y: 300 } }, direction: null })} onSelect={() => {}} />);
    const inbox = card(container, 'inbox');
    expect(inbox.querySelector('.target')?.getAttribute('data-handlepos')).toBe('top');
    expect(inbox.querySelector('.source')?.getAttribute('data-handlepos')).toBe('bottom');
  });

  it('the context default matches the canvas default, left to right (finding 12)', () => {
    function Probe() { return <span data-testid="dir">{useContext(FlowDirectionContext)}</span>; }
    const { getByTestId } = render(<Probe />);
    expect(getByTestId('dir').textContent).toBe('RIGHT');
  });
});

describe('FlowNodeCard: the label is readable at the opening fit (finding 7)', () => {
  // `lib/canvas-zoom.ts` floors the opening fit at READABLE_MIN_ZOOM on the premise that a
  // node label is 16px (`text-lead`); 12px drew at about 7.8px on screen.
  it('the label is text-lead (16px) and the subtitle text-cap (12px)', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} onSelect={() => {}} />);
    const inbox = card(container, 'inbox');
    expect(inbox.querySelector('[data-node-label]')?.className).toMatch(/\btext-lead\b/);
    expect(inbox.querySelector('[data-node-subtitle]')?.className).toMatch(/\btext-cap\b/);
  });
});

/**
 * n8n's tile (canvas slice 3): a square icon tile, the label and a muted subtitle
 * UNDER it, the details in a tooltip, the run as a ring plus a corner icon, and
 * a free output ending in a small box on a short stem.
 */
describe('FlowNodeCard: the n8n tile', () => {
  const nodeTile = (c: HTMLElement, id: string) => card(c, id).querySelector('[data-node-tile]') as HTMLElement;
  const okRun = (status: 'ok' | 'failed'): RunOverlay => ({
    nodes: { draft: { status, items: 3, error: status === 'failed' ? 'boom' : null, startedAt: null, completedAt: null } },
    edges: {},
  });

  it('draws a square tile with the label and subtitle under it, not inside it', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} onSelect={() => {}} />);
    const t = nodeTile(container, 'inbox');
    expect(t).not.toBeNull();
    expect(t.style.width).toBe('100px');
    expect(t.style.height).toBe('100px');
    const label = card(container, 'inbox').querySelector('[data-node-label]')!;
    const sub = card(container, 'inbox').querySelector('[data-node-subtitle]')!;
    expect(label.textContent).toBe('inbox');
    expect(sub.textContent).toBe('Google');
    expect(t.contains(label)).toBe(false);
    // Label after the tile, subtitle after the label, in document order.
    expect(t.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(label.compareDocumentPosition(sub) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the chip row in a tooltip, off the visible tile', () => {
    const retryGraph: FlowGraph = { ...GRAPH, nodes: GRAPH.nodes.map((n) => (n.id === 'draft' ? { ...n, retry: { max: 3, waitMs: 5000 } } : n)) };
    const { container } = render(<FlowCanvas doc={doc({ graph: retryGraph, catalog: CATALOG })} onSelect={() => {}} />);
    const tip = card(container, 'draft').querySelector('[role="tooltip"]')!;
    expect(tip.textContent).toContain('retry x3');
    expect(nodeTile(container, 'draft').textContent).not.toContain('retry');
    expect(card(container, 'draft').querySelector('[data-node-label]')!.parentElement!.textContent).not.toContain('retry');
  });

  it('shows the run as a ring on the tile plus a corner badge, and the word in the tooltip', () => {
    const { container, rerender } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} overlay={okRun('ok')} onSelect={() => {}} />);
    expect(nodeTile(container, 'draft').getAttribute('data-run-ring')).toBe('ok');
    expect(nodeTile(container, 'draft').querySelector('[data-run-badge="ok"]')).not.toBeNull();
    expect(card(container, 'draft').querySelector('[role="tooltip"]')!.textContent).toContain('Complete');
    rerender(<FlowCanvas doc={doc({ catalog: CATALOG })} overlay={okRun('failed')} onSelect={() => {}} />);
    expect(nodeTile(container, 'draft').getAttribute('data-run-ring')).toBe('failed');
    expect(nodeTile(container, 'draft').querySelector('[data-run-badge="failed"]')).not.toBeNull();
    // A node the run never recorded wears no ring.
    expect(nodeTile(container, 'ping').getAttribute('data-run-ring')).toBeNull();
  });

  it('a free output ends in a small square box on a short stem', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} editable onAddFrom={() => {}} onSelect={() => {}} />);
    const plus = card(container, 'draft').querySelector('[data-add-from]') as HTMLElement;
    expect(plus).not.toBeNull();
    expect(plus.className).not.toContain('rounded-full');
    expect(plus.parentElement!.querySelector('[data-add-stem]')).not.toBeNull();
  });
});

describe('FlowNodeCard: retry', () => {
  const retryGraph: FlowGraph = {
    ...GRAPH,
    nodes: GRAPH.nodes.map((n) => (n.id === 'draft' ? { ...n, retry: { max: 3, waitMs: 5000 } } : n)),
  };
  const run = (attempts?: number): RunOverlay => ({
    nodes: { draft: { status: 'ok', items: null, error: null, startedAt: null, completedAt: null, ...(attempts === undefined ? {} : { attempts }) } },
    edges: {},
  });
  const text = (container: HTMLElement, id: string) => card(container, id).textContent ?? '';

  it('a node with retry wears a "retry x<max>" chip; one without does not', () => {
    const { container } = render(<FlowCanvas doc={doc({ graph: retryGraph, catalog: CATALOG })} onSelect={() => {}} />);
    expect(text(container, 'draft')).toContain('retry x3');
    expect(text(container, 'ping')).not.toContain('retry');
  });

  it('a recorded run that took more than one attempt says "attempt N of max+1"', () => {
    const { container } = render(<FlowCanvas doc={doc({ graph: retryGraph, catalog: CATALOG })} overlay={run(3)} onSelect={() => {}} />);
    expect(text(container, 'draft')).toContain('attempt 3 of 4');
  });

  it('a first-try success, or a run that recorded no attempts, adds no attempt chip', () => {
    const one = render(<FlowCanvas doc={doc({ graph: retryGraph, catalog: CATALOG })} overlay={run(1)} onSelect={() => {}} />);
    expect(text(one.container, 'draft')).not.toContain('attempt');
    one.unmount();
    const none = render(<FlowCanvas doc={doc({ graph: retryGraph, catalog: CATALOG })} overlay={run()} onSelect={() => {}} />);
    expect(text(none.container, 'draft')).not.toContain('attempt');
  });

  it('when the retry was removed after the run, it still says which attempt, without an "of"', () => {
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} overlay={run(2)} onSelect={() => {}} />);
    expect(text(container, 'draft')).toContain('attempt 2');
    expect(text(container, 'draft')).not.toContain('attempt 2 of');
  });
});

describe('FlowNodeCard: done/total progress (an ICM run step)', () => {
  const view = { status: 'pending' as const, items: null, error: null, startedAt: null, completedAt: null };
  it('shows the chip under the label, always visible, only when the overlay carries progress', () => {
    const overlay: RunOverlay = { nodes: { draft: { ...view, progress: { done: 3, total: 9 } }, ping: view }, edges: {} };
    const { container } = render(<FlowCanvas doc={doc({ catalog: CATALOG })} overlay={overlay} onSelect={() => {}} />);
    expect(card(container, 'draft').querySelector('[data-node-progress]')?.textContent).toBe('3/9');
    expect(card(container, 'ping').querySelector('[data-node-progress]')).toBeNull();
  });
});
