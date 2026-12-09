// @vitest-environment jsdom
/**
 * RICH STICKY NOTES (n8n parity round 1, section 3).
 *
 * Done when: markdown renders and raw HTML shows as text; each colour and width
 * renders; an old note carrying only `text` looks exactly as before; colour and
 * width are set in the inspector and reach the saved document.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import { Harness } from './draft-harness.fixture';
import { latest } from './draft-harness.probe.fixture';
import { graphToFlow } from '../../lib/flow-graph';
import { NOTE_COLORS, NOTE_WIDTHS } from '../../lib/note-style';
import type { FlowDocument, FlowGraph, FlowNode } from '../../lib/types';

vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));

const graphOf = (config: FlowNode['config'] | undefined): FlowGraph => ({
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'memo', kind: 'note', label: 'memo', ...(config === undefined ? {} : { config }) },
  ],
  edges: [],
});

const canvasDoc = (graph: FlowGraph): CanvasDocument => ({
  name: 'demo', form: 'split', editable: true, file: 'x/graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: [], effectiveUses: [], graph, problem: null,
});

const flowDoc = (graph: FlowGraph): FlowDocument => canvasDoc(graph) as FlowDocument;

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const noteBox = (container: HTMLElement) => container.querySelector('[data-note-color]') as HTMLElement;
const renderNote = (config: FlowNode['config'] | undefined) =>
  rtlRender(<FlowCanvas doc={canvasDoc(graphOf(config))} onSelect={() => {}} />);

describe('a note card', () => {
  it('renders markdown: bold, a list and a link that opens in a new tab safely', () => {
    const { container } = renderNote({ text: 'a **bold** word\n\n- one\n- two\n\n[site](https://example.com)' });
    const box = noteBox(container);
    expect(box.querySelector('strong')?.textContent).toBe('bold');
    expect(box.querySelectorAll('li')).toHaveLength(2);
    const a = box.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.com');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('shows raw HTML as TEXT: no script and no img element is created', () => {
    const { container } = renderNote({ text: '<script>alert(1)</script> <img src=x onerror="alert(2)">' });
    const box = noteBox(container);
    expect(box.querySelector('script')).toBeNull();
    expect(box.querySelector('img')).toBeNull();
    expect(box.textContent).toContain('<script>alert(1)</script>');
    expect(box.textContent).toContain('onerror');
  });

  it('an OLD note with only text renders with exactly the classes it had before', () => {
    const { container } = renderNote({ text: 'plain old note' });
    const box = noteBox(container);
    expect(box.className).toBe(
      'max-w-[230px] rounded-[10px] border border-dashed border-[var(--border-hover)] bg-[var(--status-warning)]/5 px-3 py-2',
    );
    expect(box.textContent).toContain('plain old note');
  });

  it('a note with no config at all falls back to its label and the same default look', () => {
    const { container } = renderNote(undefined);
    expect(noteBox(container).className).toContain('bg-[var(--status-warning)]/5');
    expect(noteBox(container).className).toContain('max-w-[230px]');
  });

  it.each(NOTE_COLORS)('colour %s renders, and only yellow is the old tint', (color) => {
    const { container } = renderNote({ text: 't', color });
    const box = noteBox(container);
    expect(box.getAttribute('data-note-color')).toBe(color);
    expect(box.className.includes('bg-[var(--status-warning)]/5')).toBe(color === 'yellow');
  });

  it('gives each colour its own distinct tint', () => {
    const seen = new Set<string>();
    for (const color of NOTE_COLORS) {
      const { container, unmount } = renderNote({ text: 't', color });
      seen.add(noteBox(container).className);
      unmount();
    }
    expect(seen.size).toBe(NOTE_COLORS.length);
  });

  it.each([['narrow', 'max-w-[230px]'], ['normal', 'w-[320px]'], ['wide', 'w-[460px]']] as const)(
    'width %s renders %s',
    (width, cls) => {
      const { container } = renderNote({ text: 't', width });
      expect(noteBox(container).className).toContain(cls);
      expect(noteBox(container).getAttribute('data-note-width')).toBe(width);
    },
  );

  it('an unknown colour or width falls back to the default rather than breaking the card', () => {
    const { container } = renderNote({ text: 't', color: 'chartreuse', width: 'huge' });
    expect(noteBox(container).getAttribute('data-note-color')).toBe('yellow');
    expect(noteBox(container).getAttribute('data-note-width')).toBe('narrow');
  });
});

describe('the note editor in the inspector', () => {
  const selectedNote = (graph: FlowGraph) => graphToFlow(graph).nodes.find((n) => n.id === 'memo')!;
  const render = (graph: FlowGraph) =>
    rtlRender(<Harness doc={flowDoc(graph)} selected={selectedNote(graph)} harnesses={[]} />, { wrapper: MemoryRouter });
  const written = () => (latest.current.write() as { nodes: FlowNode[] }).nodes.find((n) => n.id === 'memo')!;

  it('offers a swatch per colour and the three widths', () => {
    render(graphOf({ text: 'hi' }));
    for (const c of NOTE_COLORS) expect(screen.getByRole('radio', { name: `color ${c}` })).toBeTruthy();
    const options = Array.from((screen.getByLabelText('config width') as HTMLSelectElement).options).map((o) => o.value);
    expect(options).toEqual([...NOTE_WIDTHS]);
    expect(screen.getByRole('radio', { name: 'color yellow' }).getAttribute('aria-checked')).toBe('true');
  });

  it('setting colour and width ADDS the keys and keeps the text (same draft, same Save)', () => {
    render(graphOf({ text: 'hi' }));
    fireEvent.click(screen.getByRole('radio', { name: 'color blue' }));
    fireEvent.change(screen.getByLabelText('config width'), { target: { value: 'wide' } });
    expect(written().config).toEqual({ text: 'hi', color: 'blue', width: 'wide' });
  });

  it('editing only the text never writes the default colour or width', () => {
    render(graphOf({ text: 'hi' }));
    fireEvent.change(screen.getByLabelText('config text'), { target: { value: 'hello' } });
    expect(written().config).toEqual({ text: 'hello' });
  });

  it('a note that already has colour and width shows them selected', () => {
    render(graphOf({ text: 'hi', color: 'purple', width: 'normal' }));
    expect(screen.getByRole('radio', { name: 'color purple' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('config width') as HTMLSelectElement).value).toBe('normal');
  });
});
