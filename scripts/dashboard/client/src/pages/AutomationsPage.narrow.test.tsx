// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import AutomationsPage from './AutomationsPage';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { FlowDocument, FlowGraph } from '../lib/types';

/**
 * NARROW SCREENS (2026-09-29, journey item 3): at ~420px the page shows one
 * pane at a time -- the list, then the selected automation, then the node
 * inspector as a bottom sheet -- and the toolbar folds its secondary actions
 * behind "More" while Save and Discard stay visible whenever the draft is dirty.
 *
 * jsdom has no layout, so this proves WHICH panes and controls are rendered and
 * reachable (the `hidden` attribute takes a control out of the accessibility
 * tree), not how they are drawn. The width is the app's own `useIsMobile`
 * reading `matchMedia`.
 *
 * The canvas and the Add-node menu are buttons, the node view a labelled stub;
 * everything else is the real page.
 *
 * INSPECT FIRST (calm redesign, 2026-10-27): on a phone an opened automation
 * shows its STEPS -- every node, in the order the canvas draws them -- with the
 * canvas one segment away. Tapping a step opens the node view.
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
let runData: unknown = undefined;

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
vi.mock('../components/flow/WhenPanel', () => ({ default: () => <div>when panel</div> }));
vi.mock('../components/flow/NodeView', () => ({
  default: ({ node, sheet }: { node: { id: string }; sheet?: boolean }) => (
    <div role="dialog" aria-label={`node ${node.id}`} data-sheet={String(!!sheet)}>node view</div>
  ),
}));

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
  useAutomationRun: () => ({ ...idle, data: runData }),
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
  runData = undefined;
  confirmFn.mockReset();
  confirmFn.mockResolvedValue(true);
});
afterEach(cleanup);

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function open(path: string, narrow: boolean) {
  installMatchMedia(narrow);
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
const SECONDARY = ['Open node', 'Preview', 'Add node', 'Describe it'];
/** The phone opens on Steps; the canvas is one segment away. */
const toCanvas = () => fireEvent.click(screen.getByRole('tab', { name: /Canvas/ }));
const stepRow = (id: string) => screen.queryByRole('button', { name: `open step ${id}` });

describe('narrow: one pane at a time, the URL is the selection', () => {
  it('with nothing selected shows only the list', () => {
    open('/automations', true);
    expect(screen.getByText('Other thing')).toBeTruthy();
    expect(screen.queryByText(/See what an automation actually does/)).toBeNull();
    expect(screen.queryByText('canvas-node a')).toBeNull();
  });

  it('choosing an automation swaps the list for its steps and puts the choice in the URL', async () => {
    open('/automations', true);
    await act(async () => { fireEvent.click(screen.getByText('Demo')); });
    expect(at()).toBe(SEL);
    expect(stepRow('a')).toBeTruthy();
    expect(screen.queryByText('Other thing')).toBeNull();
  });

  it('a selected automation shows no list, and Back returns to it through the URL', async () => {
    open(SEL, true);
    expect(stepRow('a')).toBeTruthy();
    expect(screen.queryByText('Other thing')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'back to the list' })); });
    expect(at()).toBe('/automations');
    expect(screen.getByText('Other thing')).toBeTruthy();
    expect(stepRow('a')).toBeNull();
  });

  it('Back with unsaved changes asks first, and stays put when told no', async () => {
    open(SEL, true);
    toCanvas();
    fireEvent.click(screen.getByRole('button', { name: 'more actions' }));
    addFreshNode();
    confirmFn.mockResolvedValue(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'back to the list' })); });
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(at()).toBe(SEL);
    expect(screen.getByText('canvas-node fresh')).toBeTruthy();
  });
});

describe('narrow: inspect first -- the steps, then the canvas one segment away', () => {
  it('opens on Steps: every step in canvas order, with the inspect-mode note, and no canvas', () => {
    open(SEL, true);
    expect(screen.getByRole('tab', { name: /Steps/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(/Inspect mode\. Editing the graph is better on desktop/)).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'steps' })).getAllByRole('button');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['open step wake', 'open step a']);
    expect(screen.queryByText('canvas-node a')).toBeNull();
  });

  it('keeps the canvas reachable, and the When / Plan / Runs / Files views beside it', () => {
    open(SEL, true);
    for (const t of ['Steps', 'Canvas', 'When', 'Plan', 'Runs', 'Files']) expect(screen.getByRole('tab', { name: new RegExp(t) })).toBeTruthy();
    toCanvas();
    expect(screen.getByText('canvas-node a')).toBeTruthy();
    expect(stepRow('a')).toBeNull();
  });

  it('tapping a step opens that node in the node view, as a sheet of its own (BUILD-13)', () => {
    open(SEL, true);
    fireEvent.click(stepRow('a')!);
    expect(screen.getByRole('dialog', { name: 'node a' }).getAttribute('data-sheet')).toBe('true');
  });

  it('repeats the better-on-desktop note on the Canvas tab too (BUILD-13)', () => {
    open(SEL, true);
    toCanvas();
    expect(screen.getByText('Editing the graph is better on desktop.')).toBeTruthy();
  });

  it('on Steps, More offers the run data and Preview but none of the canvas-only actions (BUILD-20)', () => {
    open(SEL, true);
    fireEvent.click(screen.getByRole('button', { name: 'more actions' }));
    expect(screen.getByRole('button', { name: /Preview/ })).toBeTruthy();
    for (const n of ['Open node', 'Add node', 'Describe it', 'References']) {
      expect(screen.queryByRole('button', { name: new RegExp(n) })).toBeNull();
    }
  });

  it('says how each step ended in the selected run, and claims nothing for a step it never recorded', () => {
    runData = {
      runId: 'r1', source: 'live', task: null, outputs: null,
      record: { status: 'failed', startedAt: null, updatedAt: '', nodes: { a: { status: 'failed', startedAt: null, completedAt: null, attempts: 1 } } },
    };
    open(SEL, true);
    expect(within(stepRow('a')!).getByText('Failed')).toBeTruthy();
    expect(within(stepRow('wake')!).queryByText(/Done|Failed|Pending|Running/)).toBeNull();
  });

  it('desktop has no Steps view: the canvas is the automation', () => {
    open(SEL, false);
    expect(screen.queryByRole('tab', { name: /Steps/ })).toBeNull();
    expect(screen.getByText('canvas-node a')).toBeTruthy();
  });
});

describe('narrow: a tap selects, and a chip opens the node view (canvas slice 6)', () => {
  it('is absent until a node is selected; the chip names the node and opens its view as a sheet', () => {
    open(SEL, true);
    toCanvas();
    expect(screen.queryByRole('button', { name: 'open node view' })).toBeNull();
    fireEvent.click(screen.getByText('canvas-node a'));
    expect(screen.queryByRole('dialog', { name: 'node inspector' })).toBeNull();
    const chip = screen.getByRole('button', { name: 'open node view' });
    expect(chip.textContent).toContain('Alpha');
    expect(chip.className).toMatch(/(^|\s)bg-bg(\s|$)/);
    fireEvent.click(chip);
    expect(screen.getByRole('dialog', { name: 'node a' }).getAttribute('data-sheet')).toBe('true');
  });

  it('is not left on the next automation', async () => {
    open(SEL, true);
    toCanvas();
    fireEvent.click(screen.getByText('canvas-node a'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'back to the list' })); });
    await act(async () => { fireEvent.click(screen.getByText('Other thing')); });
    expect(screen.queryByRole('button', { name: 'open node view' })).toBeNull();
  });
});
describe('desktop is unchanged', () => {
  it('shows list and canvas together, every toolbar action up front, and no Back or More', () => {
    open(SEL, false);
    expect(screen.getByText('Other thing')).toBeTruthy();
    expect(screen.getByText('canvas-node a')).toBeTruthy();
    for (const n of SECONDARY) expect(screen.getByRole('button', { name: new RegExp(n) })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'back to the list' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'more actions' })).toBeNull();
  });

  it('a click only selects: no drawer, no chip; a double-click opens the node view', () => {
    open(SEL, false);
    fireEvent.click(screen.getByText('canvas-node a'));
    expect(screen.queryByRole('dialog', { name: 'node inspector' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'open node view' })).toBeNull();
    fireEvent.doubleClick(screen.getByText('canvas-node a'));
    expect(screen.getByRole('dialog', { name: 'node a' }).getAttribute('data-sheet')).toBe('false');
  });

});

describe('the page has a title (BUILD-14)', () => {
  it('a phone list shows a large Automations title under a way back to More', () => {
    open('/automations', true);
    expect(screen.getByRole('heading', { level: 1, name: 'Automations' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /More/ }).getAttribute('href')).toBe('/more');
  });

  it('an open automation is the one h1, named after it', () => {
    open(SEL, true);
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s.map((h) => h.textContent)).toEqual(['Demo']);
  });

  it('desktop keeps exactly one h1 (screen-reader only: the header shows the title)', () => {
    open('/automations', false);
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0].className).toContain('sr-only');
  });
});

describe('desktop: the toolbar is scoped to the view (BUILD-20)', () => {
  it('shows the canvas-only actions on Canvas and drops them, with the run picker, on When', () => {
    open(SEL, false);
    expect(screen.getByRole('button', { name: /Open node/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /When/ }));
    for (const n of ['Open node', 'Add node', 'Describe it', 'References']) {
      expect(screen.queryByRole('button', { name: new RegExp(n) })).toBeNull();
    }
    expect(screen.queryByLabelText('run')).toBeNull();
    expect(screen.getByRole('button', { name: /Preview/ })).toBeTruthy();
  });
});
