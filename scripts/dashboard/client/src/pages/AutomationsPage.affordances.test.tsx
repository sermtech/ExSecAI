// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import AutomationsPage from './AutomationsPage';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import { NODE_TILE } from '../lib/flow-graph';
import type { FlowDocument, FlowGraph } from '../lib/types';

/**
 * Canvas affordances, PAGE side (n8n pass slice E + F1): what the page does with a
 * Duplicate, a "+" and a "Run up to here" from the canvas. The canvas, the Add-node
 * menu and the preview form are stand-ins that expose the page's own callbacks and
 * props; what is under test is the wiring into the ONE draft, the placement hints,
 * the refusals, and the stale set the page computes.
 */

const GRAPH: FlowGraph = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'one', kind: 'step', label: 'one', config: { n: 1 } },
    { id: 'two', kind: 'step', label: 'two' },
  ],
  edges: [{ from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 }],
};
const DOC: FlowDocument = {
  name: 'demo', form: 'split', editable: true, file: 'graph.json', bodiesFile: null,
  mtimeMs: 7, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null,
};
const RUN = { runId: 'r1', record: { nodes: {} }, outputs: null };

type Pt = { x: number; y: number };
interface CanvasProps {
  doc: { graph: FlowGraph };
  staleIds?: ReadonlySet<string>;
  pinnedIds?: ReadonlySet<string>;
  placeAt?: Record<string, Pt>;
  positionsRef?: { current: Record<string, Pt> };
  onDuplicateNode?: (id: string) => void;
  onRunUpTo?: (id: string) => void;
  onAddFrom?: (from: { nodeId: string; sourceHandle: string }, screen: Pt, flow?: Pt) => void;
  onInsertOnEdge?: (edge: { source: string; target: string; sourceHandle: string; targetHandle: string }, screen: Pt, flow: Pt) => void;
  onSelect?: (n: unknown) => void;
  onConnect?: (c: { source: string; sourceHandle: string; target: string; targetHandle: string }) => void;
  moveRequest?: { positions: Record<string, Pt>; seq: number } | null;
}
let currentDoc: FlowDocument = DOC;
const saveMutate = vi.fn();
const previewProps = vi.fn();

vi.mock('../components/flow/FlowCanvas', () => ({
  default: (p: CanvasProps) => {
    if (p.positionsRef) p.positionsRef.current = Object.fromEntries(p.doc.graph.nodes.map((n, i) => [n.id, { x: 100 * i, y: 7 }]));
    const g = p.doc.graph;
    return (
      <div data-testid="canvas">
        <span data-testid="nodes">{g.nodes.map((n) => n.id).join(',')}</span>
        <span data-testid="edges">{g.edges.map((e) => `${e.from}:${e.kind}:${e.port}>${e.to}`).join(',')}</span>
        <span data-testid="stale">{[...(p.staleIds ?? [])].join(',')}</span>
        <span data-testid="pinned">{[...(p.pinnedIds ?? [])].join(',')}</span>
        <span data-testid="place">{JSON.stringify(p.placeAt ?? {})}</span>
        <span data-testid="move">{JSON.stringify(p.moveRequest?.positions ?? null)}</span>
        <button onClick={() => p.onSelect?.({ id: 'two', data: {}, position: { x: 0, y: 0 } })}>select two</button>
        <button onClick={() => p.onDuplicateNode?.('one')}>dup one</button>
        <button onClick={() => p.onDuplicateNode?.('wake')}>dup trigger</button>
        <button onClick={() => p.onRunUpTo?.('one')}>run to one</button>
        <button onClick={() => p.onAddFrom?.({ nodeId: 'one', sourceHandle: 'out-main-0' }, { x: 5, y: 6 })}>plus one</button>
        <button onClick={() => p.onAddFrom?.({ nodeId: 'one', sourceHandle: 'out-main-9' }, { x: 5, y: 6 })}>plus bad port</button>
        <button onClick={() => p.onAddFrom?.({ nodeId: 'one', sourceHandle: 'out-main-0' }, { x: 5, y: 6 }, { x: 640, y: 480 })}>drop one</button>
        <button onClick={() => p.onInsertOnEdge?.({ source: 'wake', target: 'one', sourceHandle: 'out-main-0', targetHandle: 'in-0' }, { x: 5, y: 6 }, { x: 300, y: 200 })}>insert on wake-one</button>
        <button onClick={() => p.onConnect?.({ source: 'wake', sourceHandle: 'out-main-0', target: 'two', targetHandle: 'in-0' })}>wire two</button>
      </div>
    );
  },
}));
vi.mock('../components/flow/AddNodeMenu', () => ({
  default: (p: {
    attachTo?: string | null; wireFrom?: { nodeId: string; sourceHandle: string }; error?: string | null; insertBefore?: string;
    onAdd: (r: unknown, w?: unknown) => void; onDismiss?: () => void;
  }) => (p.wireFrom ? (
    <div data-testid="anchored-menu">
      <span>{`from ${p.wireFrom?.nodeId}/${p.wireFrom?.sourceHandle}`}{p.insertBefore ? ` before ${p.insertBefore}` : ''}</span>
      {p.error && <span role="alert">{p.error}</span>}
      <button onClick={() => p.onAdd({ kind: 'merge', id: 'join' }, p.wireFrom)}>anchored add join</button>
      <button onClick={() => p.onAdd({ kind: 'merge', id: 'wake' }, p.wireFrom)}>anchored add taken</button>
    </div>
  ) : (
    <>
      <span data-testid="attach">{p.attachTo === undefined ? 'absent' : p.attachTo ?? 'none'}</span>
      <button onClick={() => p.onAdd({ kind: 'merge', id: 'loose' })}>toolbar add loose</button>
      <button onClick={() => p.onAdd({ kind: 'note', id: 'memo' })}>toolbar add note</button>
    </>
  )),
}));
vi.mock('../components/flow/PreviewForm', () => ({
  default: (p: { until?: string; autoOpen?: boolean; label: string }) => {
    previewProps(p);
    return p.until ? <div data-testid="run-up-to">{`${p.label} until=${p.until} autoOpen=${String(!!p.autoOpen)}`}</div> : null;
  },
}));
vi.mock('../components/flow/RunFollowBanner', () => ({ default: () => null }));
vi.mock('../components/flow/DescribeIt', () => ({ default: () => null }));
vi.mock('../components/flow/AutomationList', () => ({ default: () => null }));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));
vi.mock('../hooks/useReferences', () => ({
  useReferences: () => ({ data: { references: [], problems: [], partial: false }, isError: false }),
}));
let followState: { mode: string; snapshot: unknown } = { mode: 'none', snapshot: null };
vi.mock('../hooks/useRunFollow', () => ({
  useRunFollow: () => ({ ...followState, overlay: { nodes: {}, edges: {} }, follow: () => {}, dismiss: () => {} }),
}));

const idle = { data: undefined, error: null, isLoading: false, isFetching: false, refetch: vi.fn() };
let withRun = true;
let runsData: unknown[] = [];
vi.mock('../hooks/useAutomations', () => ({
  // The list cards read each automation's arming (BUILD-14); nothing armed here.
  useArming: () => ({ isLoading: false, error: null, data: undefined }),
  useAutomations: () => ({ ...idle, data: [] }),
  useAutomationGraph: (name: string | null) => ({ ...idle, data: name ? currentDoc : undefined }),
  useWorkflowGraph: () => idle,
  useAutomationBodies: () => idle,
  useAutomationRuns: () => ({ ...idle, data: runsData }),
  useAutomationRun: () => ({ ...idle, data: withRun ? RUN : undefined }),
  useAgentHarnesses: () => idle,
  useNodeCatalog: () => idle,
  useSaveAutomationGraph: () => ({ mutate: saveMutate, isPending: false, error: null }),
  useSaveLayout: () => ({ mutate: vi.fn() }),
}));
let pinnedData: Record<string, unknown> = {};
vi.mock('../hooks/useAutomationPins', () => ({ useAutomationPins: () => ({ data: pinnedData }) }));
vi.mock('../hooks/useWorkflows', () => ({ useWorkflows: () => ({ data: [] }) }));
vi.mock('../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));
vi.mock('../hooks/useAutomationTemplates', () => ({
  useAutomationTemplates: () => ({ data: [], isLoading: false, error: null }),
}));

beforeEach(() => {
  installMatchMedia(false);
  currentDoc = DOC;
  saveMutate.mockReset();
  previewProps.mockReset();
  withRun = true;
  pinnedData = {};
  runsData = [];
  followState = { mode: 'none', snapshot: null };
});
afterEach(cleanup);

function open() {
  render(
    <MemoryRouter initialEntries={['/automations/automation:demo']}>
      <Routes><Route path="/automations/:name" element={<AutomationsPage />} /></Routes>
    </MemoryRouter>,
  );
}
const text = (id: string) => screen.getByTestId(id).textContent;

describe('the run picker while following', () => {
  it('shows the followed run at once, before the polled runs list has it', () => {
    // An OLDER run is already listed (and is what the picker would default to).
    runsData = [{ runId: 'r0', source: 'live', task: 't.md', status: 'complete', startedAt: '2026-09-28T10:00:00.000Z', updatedAt: '2026-09-28T10:01:00.000Z', account: null }];
    followState = {
      mode: 'following',
      snapshot: { name: 'demo', runId: 'p9', source: 'preview', status: 'running', startedAt: '2026-09-29T10:00:00.000Z', updatedAt: '2026-09-29T10:00:01.000Z', nodes: {}, edges: {} },
    };
    open();
    const picker = screen.getByLabelText('run') as HTMLSelectElement;
    expect(picker.value).toBe('p9');
    expect(picker.selectedOptions[0].textContent).toContain('Preview');
    expect(picker.selectedOptions[0].textContent).toContain('Running');
    expect(picker.disabled).toBe(false);
  });

  it('is unchanged when nothing is followed', () => {
    open();
    expect((screen.getByLabelText('run') as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText('no recorded runs')).toBeTruthy();
  });
});

describe('pinned outputs', () => {
  it('hands the canvas the ids from the pins query, so a card can say PINNED', () => {
    pinnedData = { one: { value: 1, source: null, pinnedAt: 'x' } };
    open();
    expect(text('pinned')).toBe('one');
  });
});

describe('Duplicate', () => {
  it('adds a loose copy to the ONE draft, placed beside the original, with no edge', () => {
    open();
    fireEvent.click(screen.getByText('dup one'));
    expect(text('nodes')).toBe('wake,one,two,one-copy');
    expect(text('edges')).toBe('wake:main:0>one');
    const place = JSON.parse(text('place') ?? '{}') as Record<string, Pt>;
    expect(place['one-copy'].y).toBe(7);
    expect(place['one-copy'].x).toBeGreaterThan(100 + NODE_TILE.width);
    expect(screen.getByRole('button', { name: /save/i })).toBeTruthy();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('refuses the trigger and says why', () => {
    open();
    fireEvent.click(screen.getByText('dup trigger'));
    expect(text('nodes')).toBe('wake,one,two');
    expect(screen.getByText(/one trigger/)).toBeTruthy();
  });
});

describe('the "+" palette', () => {
  it('opens anchored from the port, and adding wires THAT port to the new node in one edit', () => {
    open();
    fireEvent.click(screen.getByText('plus one'));
    expect(screen.getByTestId('anchored-menu').textContent).toContain('from one/out-main-0');
    fireEvent.click(screen.getByText('anchored add join'));
    expect(text('nodes')).toBe('wake,one,two,join');
    expect(text('edges')).toBe('wake:main:0>one,one:main:0>join');
    // The flow runs left to right (nothing saved): right of its source (one is at x=100, y=7), on its row.
    const place = JSON.parse(text('place') ?? '{}') as Record<string, Pt>;
    expect(place['join'].y).toBe(7);
    expect(place['join'].x).toBeGreaterThan(100 + NODE_TILE.width);
    expect(screen.queryByTestId('anchored-menu')).toBeNull();
  });

  it('a layout saved top to bottom puts the "+" node below its source instead (finding 5)', () => {
    currentDoc = { ...DOC, positions: { wake: { x: 0, y: 7 } }, direction: 'DOWN' };
    open();
    fireEvent.click(screen.getByText('plus one'));
    fireEvent.click(screen.getByText('anchored add join'));
    const place = JSON.parse(text('place') ?? '{}') as Record<string, Pt>;
    expect(place['join'].x).toBe(100);
    expect(place['join'].y).toBeGreaterThan(7 + NODE_TILE.height);
  });

  it('a drop on empty canvas places the node at the drop point', () => {
    open();
    fireEvent.click(screen.getByText('drop one'));
    fireEvent.click(screen.getByText('anchored add join'));
    const place = JSON.parse(text('place') ?? '{}') as Record<string, Pt>;
    // Centred on the drop point: the tile, since the flow runs left to right.
    expect(place['join']).toEqual({ x: 640 - NODE_TILE.width / 2, y: 480 - NODE_TILE.tile / 2 });
  });

  it('a refusal keeps the menu open, shows the reason there, and changes nothing', () => {
    open();
    fireEvent.click(screen.getByText('plus bad port'));
    fireEvent.click(screen.getByText('anchored add join'));
    expect(text('nodes')).toBe('wake,one,two');
    expect(screen.getByTestId('anchored-menu')).toBeTruthy();
    expect(screen.getAllByRole('alert')[0].textContent).toContain('not an output');
  });

  it('a taken id is refused with no half-added node and no edge', () => {
    open();
    fireEvent.click(screen.getByText('plus one'));
    fireEvent.click(screen.getByText('anchored add taken'));
    expect(text('nodes')).toBe('wake,one,two');
    expect(text('edges')).toBe('wake:main:0>one');
  });

  it('the toolbar Add node stays unwired when two leaves make the default a guess', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    expect(text('attach')).toBe('none');
    fireEvent.click(screen.getByText('toolbar add loose'));
    expect(text('nodes')).toBe('wake,one,two,loose');
    expect(text('edges')).toBe('wake:main:0>one');
  });

  it('the toolbar Add node wires itself after the selected node, in ONE draft change, placed below it', () => {
    open();
    fireEvent.click(screen.getByText('select two'));
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    expect(text('attach')).toBe('two');
    fireEvent.click(screen.getByText('toolbar add loose'));
    expect(text('edges')).toBe('wake:main:0>one,two:main:0>loose');
    const place = JSON.parse(text('place') ?? '{}') as Record<string, Pt>;
    expect(place['loose'].y).toBe(7); // right of "two", which the canvas stand-in draws at x=200, y=7
    expect(place['loose'].x).toBeGreaterThan(200 + NODE_TILE.width);
  });

  it('the toolbar Add node wires from the single tail of a chain when nothing is selected', () => {
    currentDoc = { ...DOC, graph: { ...GRAPH, nodes: GRAPH.nodes.slice(0, 2) } }; // wake -> one
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    expect(text('attach')).toBe('one');
    fireEvent.click(screen.getByText('toolbar add loose'));
    expect(text('edges')).toBe('wake:main:0>one,one:main:0>loose');
  });

  it('a Note from the toolbar stays unwired even when a default port exists', () => {
    currentDoc = { ...DOC, graph: { ...GRAPH, nodes: GRAPH.nodes.slice(0, 2) } };
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    fireEvent.click(screen.getByText('toolbar add note'));
    expect(text('nodes')).toBe('wake,one,memo');
    expect(text('edges')).toBe('wake:main:0>one');
  });
});

describe('the "+" on an edge (canvas slice 4)', () => {
  it('opens the palette between the two ends; adding replaces the edge with source -> new -> target in ONE edit', () => {
    open();
    fireEvent.click(screen.getByText('insert on wake-one'));
    expect(screen.getByTestId('anchored-menu').textContent).toContain('from wake/out-main-0 before one');
    fireEvent.click(screen.getByText('anchored add join'));
    expect(text('nodes')).toBe('wake,one,two,join');
    expect(text('edges')).toBe('wake:main:0>join,join:main:0>one');
    expect(screen.queryByTestId('anchored-menu')).toBeNull();
  });

  it('the new node takes the place of the target and the target moves on by a tile, so nothing overlaps (finding 6)', () => {
    open();
    fireEvent.click(screen.getByText('insert on wake-one'));
    fireEvent.click(screen.getByText('anchored add join'));
    const place = JSON.parse(text('place') ?? '{}') as Record<string, Pt>;
    expect(place['join']).toEqual({ x: 100, y: 7 }); // where "one" was drawn
    const moved = JSON.parse(text('move') ?? 'null') as Record<string, Pt>;
    expect(Object.keys(moved)).toEqual(['one']); // "two" is not after "one"
    expect(moved['one'].y).toBe(7);
    expect(moved['one'].x).toBeGreaterThanOrEqual(100 + NODE_TILE.width);
  });

  it('a taken id is refused with the edge left in place', () => {
    open();
    fireEvent.click(screen.getByText('insert on wake-one'));
    fireEvent.click(screen.getByText('anchored add taken'));
    expect(text('nodes')).toBe('wake,one,two');
    expect(text('edges')).toBe('wake:main:0>one');
    expect(screen.getByTestId('anchored-menu')).toBeTruthy();
  });
});

describe('Run up to here', () => {
  it('opens the shared preview form for that node, already open', () => {
    open();
    fireEvent.click(screen.getByText('run to one'));
    expect(text('run-up-to')).toBe('Run up to one until=one autoOpen=true');
  });
});

describe('the stale set', () => {
  it('is empty until the draft changes something, then marks the re-wired node', () => {
    open();
    expect(text('stale')).toBe('');
    fireEvent.click(screen.getByText('wire two'));
    expect(text('stale')).toBe('two');
  });

  it('is empty with no run on screen', () => {
    withRun = false;
    open();
    fireEvent.click(screen.getByText('wire two'));
    expect(text('stale')).toBe('');
  });
});
