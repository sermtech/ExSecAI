// @vitest-environment jsdom
/**
 * Working-node affordances on the real canvas (n8n pass, slice E + F1): the hover
 * bar, the "+" on an unwired output, and the stale marker. jsdom cannot hover, paint
 * an edge or run a pointer drag, so the drop-on-empty gesture and the hover reveal
 * are checked in a browser; what is asserted here is WHICH controls exist for which
 * node and document, and what each one calls.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import type { RunOverlay } from '../../lib/run-overlay';
import type { FlowGraph } from '../../lib/types';

const GRAPH: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'gate', kind: 'branch', label: 'gate', outputs: ['yes', 'no'], config: {} },
    { id: 'body', kind: 'step', label: 'body' },
    { id: 'memo', kind: 'note', label: 'memo', config: { text: 'hi' } },
  ],
  edges: [
    { from: 'wake', to: 'gate', kind: 'main', port: 0, inputPort: 0 },
    { from: 'gate', to: 'body', kind: 'main', port: 0, inputPort: 0 },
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
  // The "..." menu asks whether this is a touch screen (a bottom sheet there); jsdom has no matchMedia.
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const card = (c: HTMLElement, id: string) => c.querySelector(`[data-id="${id}"]`) as HTMLElement;
const bar = (c: HTMLElement, id: string) => card(c, id).querySelector(`[data-node-toolbar="${id}"]`) as HTMLElement | null;
const buttons = (c: HTMLElement, id: string) => [...(bar(c, id)?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-label'));

describe('the hover bar', () => {
  it('offers Run, Open, Duplicate and Delete on an ordinary node of an editable document', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onRunUpTo={() => {}} onSelect={() => {}} />);
    expect(buttons(container, 'body')).toEqual(['run up to here', 'open node', 'duplicate node', 'delete node', 'more node actions']);
  });

  it('never offers Delete or Duplicate on the TRIGGER', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onRunUpTo={() => {}} onSelect={() => {}} />);
    expect(buttons(container, 'wake')).toEqual(['run up to here', 'open node', 'more node actions']);
  });

  it('a read-only document gets Open (and Run where previews exist), never an edit', () => {
    const { container } = render(<FlowCanvas doc={doc()} onRunUpTo={() => {}} onSelect={() => {}} />);
    expect(buttons(container, 'body')).toEqual(['run up to here', 'open node', 'more node actions']);
    cleanup();
    const noRun = render(<FlowCanvas doc={doc()} onSelect={() => {}} />);
    expect(buttons(noRun.container, 'body')).toEqual(['open node', 'more node actions']);
  });

  it('does not offer Duplicate for a node whose body is code in bodies.ts', () => {
    const { container } = render(<FlowCanvas doc={doc({ bodyIds: new Set(['body']) })} editable onSelect={() => {}} />);
    expect(buttons(container, 'body')).toEqual(['open node', 'delete node', 'more node actions']);
  });

  it('each button calls its handler with the node', () => {
    const onRunUpTo = vi.fn();
    const onDuplicateNode = vi.fn();
    const onDeleteNodes = vi.fn();
    const onOpen = vi.fn();
    const { container } = render(
      <FlowCanvas doc={doc()} editable onRunUpTo={onRunUpTo} onDuplicateNode={onDuplicateNode} onDeleteNodes={onDeleteNodes} onOpen={onOpen} onSelect={() => {}} />,
    );
    const click = (label: string) => fireEvent.click(bar(container, 'body')!.querySelector(`[aria-label="${label}"]`)!);
    click('run up to here');
    click('duplicate node');
    click('delete node');
    click('open node');
    expect(onRunUpTo).toHaveBeenCalledWith('body');
    expect(onDuplicateNode).toHaveBeenCalledWith('body');
    expect(onDeleteNodes).toHaveBeenCalledTimes(1);
    expect(onDeleteNodes.mock.calls[0][0].map((n: { id: string }) => n.id)).toEqual(['body']);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].id).toBe('body');
  });

  it('the "..." menu offers Open, Duplicate, Delete and Run up to here, each calling its handler', () => {
    const onRunUpTo = vi.fn();
    const onDuplicateNode = vi.fn();
    const onDeleteNodes = vi.fn();
    const onOpen = vi.fn();
    const { container } = render(
      <FlowCanvas doc={doc()} editable onRunUpTo={onRunUpTo} onDuplicateNode={onDuplicateNode} onDeleteNodes={onDeleteNodes} onOpen={onOpen} onSelect={() => {}} />,
    );
    const pick = (item: string) => {
      fireEvent.click(bar(container, 'body')!.querySelector('[aria-label="more node actions"]')!);
      const menu = document.querySelector('[role="menu"]') as HTMLElement;
      const row = [...menu.querySelectorAll('button')].find((b) => b.textContent === item)!;
      fireEvent.click(row);
    };
    pick('Open');
    fireEvent.click(bar(container, 'body')!.querySelector('[aria-label="more node actions"]')!);
    expect([...document.querySelectorAll('[role="menu"] button')].map((b) => b.textContent)).toEqual(['Open', 'Duplicate', 'Run up to here', 'Delete']);
    fireEvent.click(bar(container, 'body')!.querySelector('[aria-label="more node actions"]')!);
    pick('Duplicate');
    pick('Run up to here');
    pick('Delete');
    expect(onOpen.mock.calls[0][0].id).toBe('body');
    expect(onDuplicateNode).toHaveBeenCalledWith('body');
    expect(onRunUpTo).toHaveBeenCalledWith('body');
    expect(onDeleteNodes.mock.calls[0][0].map((n: { id: string }) => n.id)).toEqual(['body']);
  });

  it('the trigger "..." menu has no Duplicate or Delete', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onRunUpTo={() => {}} onSelect={() => {}} />);
    fireEvent.click(bar(container, 'wake')!.querySelector('[aria-label="more node actions"]')!);
    expect([...document.querySelectorAll('[role="menu"] button')].map((b) => b.textContent)).toEqual(['Open', 'Run up to here']);
  });

  it('its buttons are reachable by keyboard only once the card is selected', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onSelect={() => {}} />);
    const first = bar(container, 'body')!.querySelector('button')!;
    expect(first.tabIndex).toBe(-1);
    act(() => { fireEvent.click(card(container, 'body')); });
    expect(bar(container, 'body')!.querySelector('button')!.tabIndex).toBe(0);
  });
});

// ON A TOUCH SCREEN there is no hover (DESIGN-SYSTEM.md Rule H4), and a card's controls
// live inside the zoomed canvas, so they are drawn at screen size only for the card a tap
// selected: `coarse:hidden` until then, and `flow-touch-scale` (flow-touch.css) undoes
// the zoom so each button is a real 44px box. jsdom has no media queries; the browser
// measurement is in the P5 report.
describe('touch: the selected card carries the controls', () => {
  const plusBtn = (c: HTMLElement, id: string) => card(c, id).querySelector('[data-add-from]') as HTMLElement;

  it('an unselected card hides its bar and its "+" from a finger', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onAddFrom={() => {}} onSelect={() => {}} />);
    expect(bar(container, 'body')!.className).toContain('coarse:hidden');
    expect(plusBtn(container, 'body').className).toContain('coarse:hidden');
  });

  it('selecting the card shows both, at screen scale and 44px', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onAddFrom={() => {}} onSelect={() => {}} />);
    act(() => { fireEvent.click(card(container, 'body')); });
    const b = bar(container, 'body')!;
    expect(b.className).not.toContain('coarse:hidden');
    expect(b.className).toContain('flow-touch-scale');
    for (const btn of b.querySelectorAll('button')) expect(btn.className).toContain('coarse:h-11');
    const plus = plusBtn(container, 'body');
    expect(plus.className).not.toContain('coarse:hidden');
    expect(plus.className).toContain('flow-touch-scale');
    expect(plus.className).toContain('coarse:h-11');
  });
});

describe('the "+" on an output', () => {
  const plus = (c: HTMLElement, id: string) => [...card(c, id).querySelectorAll('[data-add-from]')].map((b) => b.getAttribute('data-add-from'));

  it('appears only on outputs with NO edge, each on its own port', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onAddFrom={() => {}} onSelect={() => {}} />);
    expect(plus(container, 'body')).toEqual(['out-main-0']);
    // gate: port 0 goes to body; port 1 ("no") is dangling.
    expect(plus(container, 'gate')).toEqual(['out-main-1']);
    expect(plus(container, 'wake')).toEqual([]);
  });

  it('is absent from a read-only document', () => {
    const { container } = render(<FlowCanvas doc={doc()} onAddFrom={() => {}} onSelect={() => {}} />);
    expect(container.querySelectorAll('[data-add-from]')).toHaveLength(0);
  });

  it('reports the node and the exact port it sits on', () => {
    const onAddFrom = vi.fn();
    const { container } = render(<FlowCanvas doc={doc()} editable onAddFrom={onAddFrom} onSelect={() => {}} />);
    fireEvent.click(card(container, 'gate').querySelector('[data-add-from="out-main-1"]')!);
    expect(onAddFrom).toHaveBeenCalledTimes(1);
    expect(onAddFrom.mock.calls[0][0]).toEqual({ nodeId: 'gate', sourceHandle: 'out-main-1' });
    expect(onAddFrom.mock.calls[0][1]).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
  });

  it('a lone trigger (no edges) still offers one', () => {
    const lone: FlowGraph = { ...GRAPH, nodes: [GRAPH.nodes[0]], edges: [] };
    const { container } = render(<FlowCanvas doc={doc({ graph: lone })} editable onAddFrom={() => {}} onSelect={() => {}} />);
    expect(plus(container, 'wake')).toEqual(['out-main-0']);
  });
});

describe('the stale marker', () => {
  const overlay: RunOverlay = {
    nodes: {
      wake: { status: 'ok', items: null, error: null, startedAt: null, completedAt: null },
      body: { status: 'ok', items: null, error: null, startedAt: null, completedAt: null },
    },
    edges: {},
  };
  const badges = (c: HTMLElement, id: string) => [...card(c, id).querySelectorAll('[data-run-badge]')].map((b) => b.getAttribute('data-run-badge'));

  it('replaces the verdict badge on a stale node and leaves the others alone', () => {
    const { container } = render(<FlowCanvas doc={doc()} overlay={overlay} staleIds={new Set(['body'])} onSelect={() => {}} />);
    expect(badges(container, 'body')).toEqual(['stale']);
    expect(badges(container, 'wake')).toEqual(['ok']);
  });

  it('marks nothing when no run is shown, even for a stale id', () => {
    const { container } = render(<FlowCanvas doc={doc()} staleIds={new Set(['body'])} onSelect={() => {}} />);
    expect(badges(container, 'body')).toEqual([]);
  });

  it('changing the stale set does not move a node', () => {
    const { container, rerender } = render(<FlowCanvas doc={doc()} overlay={overlay} onSelect={() => {}} />);
    const before = ['wake', 'gate', 'body'].map((id) => card(container, id).style.transform);
    rerender(<FlowCanvas doc={doc()} overlay={overlay} staleIds={new Set(['gate', 'body'])} onSelect={() => {}} />);
    expect(['wake', 'gate', 'body'].map((id) => card(container, id).style.transform)).toEqual(before);
  });
});

/* Canvas slice 5: Tab opens the node creator (n8n's shortcut), the same door as the rail's "+". */
describe('Tab opens the node creator', () => {
  const tab = (target: Element) => fireEvent.keyDown(target, { key: 'Tab' });

  it('Tab on the canvas background opens it once and keeps focus from moving', () => {
    const onAddNode = vi.fn();
    const { container } = render(<FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={onAddNode} />);
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    container.querySelector('.react-flow')!.dispatchEvent(ev);
    expect(onAddNode).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
    tab(container.querySelector('.react-flow__pane')!);
    expect(onAddNode).toHaveBeenCalledTimes(2);
  });

  // Fix round 1, finding 1: Tab on the body or on a focusable child is a keyboard
  // user moving on; catching it there trapped them on the canvas for good.
  it('leaves Tab alone on the page body and on a node, so keyboard focus can leave the canvas', () => {
    const onAddNode = vi.fn();
    const { container } = render(<FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={onAddNode} />);
    tab(document.body);
    tab(card(container, 'body'));
    expect(onAddNode).not.toHaveBeenCalled();
  });

  it('a click on the canvas background puts focus there, so a mouse user still has Tab', () => {
    const { container } = render(<FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={vi.fn()} />);
    const root = container.querySelector<HTMLElement>('.react-flow')!;
    expect(root.tabIndex).toBe(-1); // focusable by script and click, never a Tab stop of its own
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    expect(document.activeElement).toBe(root);
  });

  // Fix round 1, finding 13: the page passes a new function every render.
  it('a new onAddNode each render does not re-subscribe the key listener, and the latest one is called', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const first = vi.fn();
    const { container, rerender } = render(<FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={first} />);
    // Ours only: React Flow's own key listeners re-subscribe when its props change.
    const tabListeners = () => add.mock.calls.filter(([type, fn]) => type === 'keydown' && String(fn).includes('Tab')).length;
    const before = tabListeners();
    expect(before).toBeGreaterThan(0);
    const last = vi.fn();
    rerender(<FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={vi.fn()} />);
    rerender(<FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={last} />);
    expect(tabListeners()).toBe(before);
    tab(container.querySelector('.react-flow')!);
    expect(last).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    add.mockRestore();
  });

  it('never steals Tab from a text field, a modified Tab, or a read-only canvas', () => {
    const onAddNode = vi.fn();
    render(<><input aria-label="elsewhere" /><FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={onAddNode} /></>);
    tab(document.querySelector('input')!);
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    expect(onAddNode).not.toHaveBeenCalled();
    cleanup();
    const readOnly = vi.fn();
    render(<FlowCanvas doc={doc({ editable: false })} onSelect={vi.fn()} onAddNode={readOnly} />);
    tab(document.body);
    expect(readOnly).not.toHaveBeenCalled();
  });

  it('leaves Tab alone when focus sits on a control outside the canvas', () => {
    const onAddNode = vi.fn();
    render(<><button type="button">outside</button><FlowCanvas doc={doc()} editable onSelect={vi.fn()} onAddNode={onAddNode} /></>);
    tab(document.querySelector('button')!);
    expect(onAddNode).not.toHaveBeenCalled();
  });
});
