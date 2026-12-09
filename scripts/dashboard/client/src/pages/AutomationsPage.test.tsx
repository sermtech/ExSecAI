// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import AutomationsPage from './AutomationsPage';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { FlowDocument, FlowGraph } from '../lib/types';

/**
 * A node that exists only in the canvas's unsaved DRAFT must open in the
 * inspector like any other node.
 *
 * The inspector reads the live node BY ID out of the graph it is handed. The
 * page handed it `doc.graph` (the saved file) while the canvas drew the draft,
 * so a freshly added node was "no longer in this graph -- someone edited the
 * file", which is the opposite of true: it is new. The canvas, the node view
 * and the inspector must all resolve against the SAME graph.
 *
 * The canvas and the Add-node menu are replaced by buttons: jsdom has no layout,
 * and React Flow's own behaviour is not what is under test. Everything between
 * them and the inspector is the real page.
 */

const GRAPH: FlowGraph = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'a', kind: 'step', label: 'Alpha', config: { limit: 5 } },
    { id: 'b', kind: 'step', label: 'Bravo', config: { note: 'x' } },
  ],
  edges: [
    { from: 'wake', to: 'a', kind: 'main', port: 0, inputPort: 0 },
    { from: 'a', to: 'b', kind: 'main', port: 0, inputPort: 0 },
  ],
};
const DOC: FlowDocument = {
  name: 'demo', form: 'split', editable: true, file: 'graph.json', bodiesFile: null,
  mtimeMs: 1, label: 'Demo', uses: ['notify'], effectiveUses: ['notify'], graph: GRAPH, problem: null,
};
// What the server currently has. A test moves it (a foreign edit, or our own save landing) and re-renders.
let serverDoc: FlowDocument = DOC;
const saveMutate = vi.fn();
const confirmFn = vi.fn();

vi.mock('../components/flow/FlowCanvas', () => ({
  default: ({ doc, onSelect, onOpen }: { doc: { graph: FlowGraph }; onSelect: (n: unknown) => void; onOpen?: (n: unknown) => void }) => (
    <div>
      {doc.graph.nodes.map((n) => (
        // A click only selects; a double-click opens the node view, whose Settings pane
        // is where a node is edited since the side drawer was folded in (canvas slice 6).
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
vi.mock('../components/flow/PreviewForm', () => ({ default: () => null }));

const idle = { data: undefined, error: null, isLoading: false, isFetching: false, refetch: vi.fn() };
vi.mock('../hooks/useReferences', () => ({ useReferences: () => ({ data: undefined, isError: false }) }));
vi.mock('../hooks/useRunFollow', () => ({
  useRunFollow: () => ({ mode: 'none', snapshot: null, overlay: { nodes: {}, edges: {} }, follow: () => {}, dismiss: () => {} }),
}));
vi.mock('../hooks/useAutomations', () => ({
  // The list cards read each automation's arming (BUILD-14); nothing armed here.
  useArming: () => ({ isLoading: false, error: null, data: undefined }),
  useAutomations: () => ({ ...idle, data: [
    { name: 'demo', form: 'split', file: 'graph.json', label: 'Demo', uses: [], effectiveUses: [], nodeCount: 3, mtimeMs: 1, problem: null },
    { name: 'other', form: 'split', file: 'graph.json', label: 'Other thing', uses: [], effectiveUses: [], nodeCount: 1, mtimeMs: 1, problem: null },
  ] }),
  useAutomationGraph: (name: string | null) => ({ ...idle, data: name ? serverDoc : undefined }),
  useWorkflowGraph: () => idle,
  useAutomationBodies: () => idle,
  useAutomationRuns: () => idle,
  useAutomationRun: () => idle,
  useAgentHarnesses: () => idle,
  useNodeCatalog: () => idle,
  useSaveAutomationGraph: () => ({ mutate: saveMutate, isPending: false, error: null }),
  useSaveAutomationBodies: () => ({ mutate: vi.fn(), isPending: false }),
  useSaveLayout: () => ({ mutate: vi.fn() }),
  useCreateAutomation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useDraftAutomation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => confirmFn }));
vi.mock('../hooks/useAutomationPins', () => ({
  useAutomationPins: () => ({ data: {} }),
  usePinNode: () => ({ mutate: vi.fn(), isPending: false }),
  useUnpinNode: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/useWorkflows', () => ({ useWorkflows: () => ({ data: [] }) }));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));

beforeEach(() => {
  installMatchMedia(false); // desktop width: useIsMobile reads matchMedia, which jsdom lacks
  serverDoc = DOC;
  saveMutate.mockReset();
  confirmFn.mockReset();
  confirmFn.mockResolvedValue(true);
});
afterEach(cleanup);

const tree = () => (
  <MemoryRouter initialEntries={['/automations/automation:demo']}>
    <Routes><Route path="/automations/:name" element={<AutomationsPage />} /></Routes>
  </MemoryRouter>
);
function open() {
  return render(tree());
}

describe('a node that exists only in the unsaved draft', () => {
  it('opens in the inspector with its settings, not "no longer in this graph"', () => {
    open();
    addFreshNode();
    fireEvent.doubleClick(screen.getByText('canvas-node fresh'));

    expect(screen.queryByText(/no longer in this graph/)).toBeNull();
    expect((screen.getByLabelText('node label') as HTMLInputElement).value).toBe('fresh');
  });

  it('is marked unsaved in the inspector and saved by the toolbar Save, which is the only Save', () => {
    open();
    addFreshNode();
    fireEvent.doubleClick(screen.getByText('canvas-node fresh'));
    expect(screen.getByText('Unsaved')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Save$/ })).toHaveLength(1);
  });

  it('closes the node view for a node in NEITHER graph, rather than editing a ghost', async () => {
    open();
    addFreshNode();
    fireEvent.doubleClick(screen.getByText('canvas-node fresh'));
    expect(screen.getByRole('dialog', { name: 'node fresh' })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByText('Discard')); }); // the draft goes; the selection stays
    expect(screen.queryByRole('dialog', { name: 'node fresh' })).toBeNull();
  });

  it('tells the inspector and the list that the permissions shown are the SAVED file\'s', () => {
    open();
    addFreshNode();
    expect(screen.getAllByText(/saved version/i).length).toBeGreaterThan(0);
  });
});

/**
 * ONE DRAFT, ONE SAVE (2026-09-29, journey items 2 and 4).
 *
 * The inspector used to keep a per-node draft with its own Save that wrote the
 * whole document, while the toolbar Save wrote the canvas draft. Selecting another
 * node dropped the node edit; a toolbar Save left it pending. Everything below
 * drives the REAL page, inspector and lib -- only the canvas is a set of buttons.
 */
const pickNode = (id: string) => fireEvent.doubleClick(screen.getByText(`canvas-node ${id}`));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const toolbarSave = () => screen.getByRole('button', { name: /^Save$/ }) as HTMLButtonElement;
const sentNodes = () => (saveMutate.mock.calls[0][0] as { nodes: Array<{ id: string; label: string; config?: Record<string, unknown> }> }).nodes;

describe('a node edit and a canvas edit are ONE draft with ONE Save', () => {
  it('the toolbar Save writes both, against the mtime the first edit started from', () => {
    open();
    pickNode('a');
    type('config limit', '9');
    addFreshNode();
    fireEvent.click(toolbarSave());

    expect(saveMutate).toHaveBeenCalledTimes(1);
    const sent = saveMutate.mock.calls[0][0] as { name: string; uses: string[]; expectedMtimeMs: number; nodes: Array<{ id: string; config?: Record<string, unknown> }> };
    expect(sent.name).toBe('demo');
    expect(sent.expectedMtimeMs).toBe(1);
    expect(sent.uses).toBe(DOC.uses); // verbatim, by reference
    expect(sent.nodes.find((n) => n.id === 'a')!.config).toEqual({ limit: 9 });
    expect(sent.nodes.some((n) => n.id === 'fresh')).toBe(true);
  });

  it('selecting another node NEVER drops the edit, and each edited node carries its marker', () => {
    open();
    pickNode('a');
    type('config limit', '9');
    pickNode('b');
    expect(screen.queryByText('Unsaved')).toBeNull(); // b itself is untouched
    type('config note', 'y');
    expect(screen.getByText('Unsaved')).toBeTruthy();
    pickNode('a');
    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('9');
    expect(screen.getByText('Unsaved')).toBeTruthy();

    fireEvent.click(toolbarSave());
    expect(sentNodes().find((n) => n.id === 'a')!.config).toEqual({ limit: 9 });
    expect(sentNodes().find((n) => n.id === 'b')!.config).toEqual({ note: 'y' });
  });

  it('a label typed in the inspector reaches the canvas graph and the Save', () => {
    open();
    pickNode('a');
    type('node label', 'Alpha 2');
    expect(screen.getByText('canvas-node a')).toBeTruthy(); // the canvas got the same graph
    fireEvent.click(toolbarSave());
    expect(sentNodes().find((n) => n.id === 'a')!.label).toBe('Alpha 2');
  });

  it('shows no Save until something is touched, and typing back to the saved value clears it', () => {
    open();
    pickNode('a');
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    type('config limit', '6');
    expect(toolbarSave()).toBeTruthy();
    type('config limit', '5');
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
  });
});

describe('a field the owner has not finished typing blocks the toolbar Save and is listed with its node', () => {
  it('names the node and the reason, disables Save, and sends nothing', () => {
    open();
    pickNode('a');
    type('config limit', 'soon');

    const alert = screen.getByRole('alert', { name: '' });
    expect(within(alert).getByText('Alpha')).toBeTruthy();
    expect(within(alert).getByText(/"limit" holds a number \(5\) and "soon" is not one/)).toBeTruthy();
    expect(toolbarSave().disabled).toBe(true);
    fireEvent.click(toolbarSave());
    expect(saveMutate).not.toHaveBeenCalled();

    type('config limit', '7');
    expect(toolbarSave().disabled).toBe(false);
  });
});

describe('Discard reverts everything, and asks first', () => {
  it('keeps every edit when the owner says no', async () => {
    confirmFn.mockResolvedValue(false);
    open();
    pickNode('a');
    type('config limit', '9');
    addFreshNode();
    await act(async () => { fireEvent.click(screen.getByText('Discard')); });

    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('9');
    expect(screen.getByText('canvas-node fresh')).toBeTruthy();
  });

  it('reverts the node edits AND the canvas edits when told to', async () => {
    open();
    pickNode('a');
    type('config limit', '9');
    addFreshNode();
    await act(async () => { fireEvent.click(screen.getByText('Discard')); });

    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('5');
    expect(screen.queryByText('canvas-node fresh')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
  });
});

describe('the file changing under a draft (journey item 4)', () => {
  const saved = (over: Partial<FlowDocument> = {}): FlowDocument => ({
    ...DOC,
    mtimeMs: 2,
    graph: { ...GRAPH, nodes: GRAPH.nodes.map((n) => (n.id === 'a' ? { ...n, config: { limit: 9 } } : n)) },
    ...over,
  });

  it('after the app\'s OWN save there is no "changed on disk" banner', async () => {
    const view = open();
    pickNode('a');
    type('config limit', '9');
    fireEvent.click(toolbarSave());

    serverDoc = saved(); // the PUT response lands in the cache, then the refetch
    await act(async () => { saveMutate.mock.calls[0][1].onSuccess(serverDoc); });
    view.rerender(tree());

    expect(screen.queryByText(/changed on disk/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    // and the inspector shows the saved value, with nothing pending
    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('9');
    expect(screen.queryByText('Unsaved')).toBeNull();
  });

  it('when SOMEONE ELSE changes the file, says so as one sentence, and Save is still the owner\'s call', () => {
    const view = open();
    pickNode('a');
    type('config limit', '9');
    serverDoc = { ...DOC, mtimeMs: 5 };
    view.rerender(tree());

    const sentence = screen.getByText(/graph\.json changed on disk since you started editing\. Saving will be refused; discard yours to load the file as it is now\./);
    // one element holds the whole sentence (it rendered one word per line before)
    expect(sentence.textContent!.split(' ').length).toBeGreaterThan(10);
    expect(screen.getByRole('button', { name: 'Discard mine, load theirs' })).toBeTruthy();
    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('9');
  });

  it('"Discard mine, load theirs" asks first: no keeps the draft, yes drops it', async () => {
    const view = open();
    pickNode('a');
    type('config limit', '9');
    serverDoc = { ...DOC, mtimeMs: 5 };
    view.rerender(tree());

    confirmFn.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard mine, load theirs' })); });
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('9');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard mine, load theirs' })); });
    expect(confirmFn).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('config limit') as HTMLInputElement).value).toBe('5');
    expect(screen.queryByText(/changed on disk/)).toBeNull();
  });

  it('a draft that only touched SETTINGS is stale too, and its save is sent against the file it started from', () => {
    const view = open();
    pickNode('a');
    type('config limit', '9');
    serverDoc = { ...DOC, mtimeMs: 5 };
    view.rerender(tree());
    fireEvent.click(toolbarSave());
    expect((saveMutate.mock.calls[0][0] as { expectedMtimeMs: number }).expectedMtimeMs).toBe(1);
  });
});

describe('leaving an automation with unsaved changes', () => {
  it('asks first: no stays with the draft, yes drops it', async () => {
    open();
    pickNode('a');
    type('config limit', '9');

    confirmFn.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(screen.getByText('Other thing')); });
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Unsaved')).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByText('Other thing')); });
    expect(confirmFn).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Unsaved')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
  });

  it('does not ask when nothing is unsaved', async () => {
    open();
    await act(async () => { fireEvent.click(screen.getByText('Other thing')); });
    expect(confirmFn).not.toHaveBeenCalled();
  });
});
