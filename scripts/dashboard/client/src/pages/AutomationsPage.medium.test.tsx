// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import AutomationsPage from './AutomationsPage';
import type { FlowDocument, FlowGraph } from '../lib/types';

/**
 * DESKTOP WIDTHS (2026-09-29): the inspector is an overlay drawer at every non-narrow width,
 * and the list collapses below 1600 once an automation is open. The width-aware matchMedia stub
 * answers (max-width: Npx) as viewport <= N, because installMatchMedia returns ONE boolean
 * for every query and cannot tell 1599 from 1600. jsdom has no layout, so this proves which
 * panes render and that the drawer is absolutely positioned, not pixels.
 */

const GRAPH: FlowGraph = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'a', kind: 'step', label: 'Alpha', config: { limit: 5 } },
  ],
  edges: [{ from: 'wake', to: 'a', kind: 'main', port: 0, inputPort: 0 }],
};
const DOC: FlowDocument = {
  name: 'demo', form: 'split', editable: true, file: 'graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: ['notify'], effectiveUses: ['notify'], graph: GRAPH, problem: null,
};
const confirmFn = vi.fn();

vi.mock('../components/flow/FlowCanvas', () => ({
  default: ({ doc, onSelect, onOpen }: { doc: { graph: FlowGraph }; onSelect: (n: unknown) => void; onOpen?: (n: unknown) => void }) => (
    <div>
      {doc.graph.nodes.map((n) => (
        <button
          key={n.id}
          onClick={() => onSelect({ id: n.id, data: {}, position: { x: 0, y: 0 } })}
          onDoubleClick={() => onOpen?.({ id: n.id, data: {}, position: { x: 0, y: 0 } })}
        >{`canvas-node ${n.id}`}</button>
      ))}
    </div>
  ),
}));
// The node view is tested where it lives; here only WHETHER it opens matters.
vi.mock('../components/flow/NodeView', () => ({
  default: ({ node, sheet }: { node: { id: string }; sheet?: boolean }) => (
    <div role="dialog" aria-label={`node ${node.id}`} data-sheet={String(!!sheet)}>node view</div>
  ),
}));
vi.mock('../components/flow/AddNodeMenu', () => ({
  default: ({ onAdd }: { onAdd: (r: unknown) => void }) => (
    <button onClick={() => onAdd({ kind: 'fromCode', id: 'fresh', nodeKind: 'step' })}>add fresh node</button>
  ),
}));
// The toolbar's Add node opens the node creator (canvas slice 5); this stand-in creator adds "fresh".
function addFreshNode() {
  fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
  fireEvent.click(screen.getByText('add fresh node'));
}
vi.mock('../components/flow/PreviewForm', () => ({ default: () => <button>Preview</button> }));
vi.mock('../components/flow/DescribeIt', () => ({ default: () => <button>Describe it</button> }));

const idle = { data: undefined, error: null, isLoading: false, isFetching: false, refetch: vi.fn() };
vi.mock('../hooks/useReferences', () => ({ useReferences: () => ({ data: undefined, isError: false }) }));
vi.mock('../hooks/useRunFollow', () => ({
  useRunFollow: () => ({ mode: 'none', snapshot: null, overlay: { nodes: {}, edges: {} }, follow: () => {}, dismiss: () => {} }),
}));
vi.mock('../hooks/useAutomations', () => ({
  // The list cards read each automation's arming (BUILD-14); nothing armed here.
  useArming: () => ({ isLoading: false, error: null, data: undefined }),
  useAutomations: () => ({ ...idle, data: [
    { name: 'demo', form: 'split', file: 'graph.json', label: 'Demo', uses: [], effectiveUses: [], nodeCount: 2, mtimeMs: 1, problem: null },
    { name: 'other', form: 'split', file: 'graph.json', label: 'Other thing', uses: [], effectiveUses: [], nodeCount: 1, mtimeMs: 1, problem: null },
  ] }),
  useAutomationGraph: (name: string | null) => ({ ...idle, data: name ? DOC : undefined }),
  useWorkflowGraph: () => idle,
  useAutomationBodies: () => idle,
  useAutomationRuns: () => ({ ...idle, data: [] }),
  useAutomationRun: () => idle,
  useAgentHarnesses: () => idle,
  useNodeCatalog: () => idle,
  useSaveAutomationGraph: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useSaveLayout: () => ({ mutate: vi.fn() }),
  useCreateAutomation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useDraftAutomation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => confirmFn }));
vi.mock('../hooks/useAutomationPins', () => ({ useAutomationPins: () => ({ data: {} }) }));
vi.mock('../hooks/useWorkflows', () => ({ useWorkflows: () => ({ data: [] }) }));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));
vi.mock('../hooks/useAutomationTemplates', () => ({
  useAutomationTemplates: () => ({ data: [], isLoading: false, error: null }),
}));


beforeEach(() => {
  confirmFn.mockReset();
  confirmFn.mockResolvedValue(true);
});
afterEach(cleanup);

function setViewport(width: number) {
  window.matchMedia = ((query: string) => {
    const m = /\(max-width:\s*(\d+)px\)/.exec(query);
    return {
      matches: m ? width <= Number(m[1]) : false,
      media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    };
  }) as unknown as typeof window.matchMedia;
}
function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function open(path: string, width: number) {
  setViewport(width);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/automations" element={<AutomationsPage />} />
        <Route path="/automations/:name" element={<AutomationsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}
const at = () => screen.getByTestId('where').textContent;
const SEL = '/automations/automation:demo';
const sideColumn = () => document.querySelector('.w-\\[360px\\].shrink-0');
const drawer = () => screen.queryByRole('dialog', { name: 'node inspector' });

describe.each([1024, 1280, 1440, 1600, 1920])('at %ipx a click only selects (canvas slice 6)', (width) => {
  it('opens no inspector drawer and leaves no side column', () => {
    open(SEL, width);
    fireEvent.click(screen.getByText('canvas-node a'));
    expect(drawer()).toBeNull();
    expect(screen.queryByRole('button', { name: 'open inspector' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'node a' })).toBeNull();
    expect(sideColumn()).toBeNull();
  });

  it('a double-click opens the node view (its Settings pane is the inspector that drawer held)', () => {
    open(SEL, width);
    fireEvent.doubleClick(screen.getByText('canvas-node a'));
    expect(screen.getByRole('dialog', { name: 'node a' }).getAttribute('data-sheet')).toBe('false');
  });
});

describe('the list below 1600px', () => {
  it('shows normally with nothing selected (there is no canvas to protect)', () => {
    open('/automations', 1024);
    expect(screen.getByText('Other thing')).toBeTruthy();
  });

  it.each([1024, 1440, 1599])('collapses at %ipx once an automation is open, and the toggle brings it back as an overlay', (width) => {
    open(SEL, width);
    expect(screen.queryByText('Other thing')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'show the list' }));
    const wrapper = screen.getByText('Other thing').closest('.absolute') as HTMLElement;
    expect(wrapper).toBeTruthy();
    expect(wrapper.className).toContain('left-0');
    expect(wrapper.className).toContain('z-raised');
    expect(wrapper.className).toContain('bg-bg');
  });

  it('choosing an automation from the overlay closes it', async () => {
    open(SEL, 1024);
    fireEvent.click(screen.getByRole('button', { name: 'show the list' }));
    await act(async () => { fireEvent.click(screen.getByText('Other thing')); });
    expect(at()).toBe('/automations/automation:other');
    expect(screen.queryByText('Other thing')).toBeNull();
  });

  it('the overlay can be dismissed by clicking outside it', () => {
    open(SEL, 1024);
    fireEvent.click(screen.getByRole('button', { name: 'show the list' }));
    fireEvent.click(screen.getByRole('button', { name: 'close the list' }));
    expect(screen.queryByText('Other thing')).toBeNull();
  });

  it.each([1600, 1920])('is unchanged at %ipx: in the row, hide/show is the old rail toggle', (width) => {
    open(SEL, width);
    expect(screen.getByText('Other thing').closest('.absolute')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'hide the list' }));
    expect(screen.queryByText('Other thing')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'show the list' }));
    expect(screen.getByText('Other thing')).toBeTruthy();
  });
});

describe('the save group at 1024px', () => {
  it('stays present and non-shrinking when the draft is dirty', () => {
    open(SEL, 1024);
    addFreshNode();
    const group = screen.getByRole('button', { name: 'Save' }).closest('[data-testid="toolbar-save-group"]') as HTMLElement;
    expect(group.className).toContain('shrink-0');
    expect(within(group).getByRole('button', { name: /Discard/ })).toBeTruthy();
  });
});

describe('narrow mode', () => {
  it('at 420px a tap selects and a chip opens the node view; the list is one pane', () => {
    open(SEL, 420);
    expect(screen.queryByText('Other thing')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Canvas/ }));
    fireEvent.click(screen.getByText('canvas-node a'));
    expect(drawer()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open node view' }));
    expect(screen.getByRole('dialog', { name: 'node a' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'back to the list' })).toBeTruthy();
  });
});
