// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import AutomationsPage from './AutomationsPage';
import type { AutomationDraft } from '../lib/api/automations.around';
import type { NewAutomationOutcome } from '../lib/automation-draft';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { FlowDocument, FlowGraph } from '../lib/types';

/**
 * The agent co-builder, page side: a model's draft loads into the canvas's
 * EXISTING unsaved topology draft, and nothing here ever saves.
 *
 * The canvas, the Add-node menu, the Describe-it panel and the list rail are
 * replaced by buttons that drive the page's own callbacks: what is under test is
 * what the PAGE does with a draft (load it, ask before replacing edits, show the
 * banner and the problems, never call save), not React Flow or the panel's form.
 */

const GRAPH: FlowGraph = {
  id: 'demo',
  label: 'Demo',
  nodes: [{ id: 'wake', kind: 'trigger', label: 'wake' }],
  edges: [],
};
const DOC: FlowDocument = {
  name: 'demo', form: 'split', editable: true, file: 'graph.json', bodiesFile: null,
  mtimeMs: 7, label: 'Demo', uses: [], effectiveUses: [], graph: GRAPH, problem: null,
};

const drafted = (over: Partial<AutomationDraft> = {}): AutomationDraft => ({
  graph: {
    nodes: [
      { id: 'wake', kind: 'trigger', label: 'wake' },
      { id: 'drafted-step', kind: 'step', label: 'Drafted step' },
    ],
    edges: [{ from: 'wake', to: 'drafted-step', kind: 'main', port: 0, inputPort: 0 }],
  },
  problems: [], costUsd: 0.0421, valid: true, ...over,
});

const saveMutate = vi.fn();
const layoutMutate = vi.fn();
const confirmFn = vi.fn();
let nextDraft: AutomationDraft;
let nextOutcome: NewAutomationOutcome;

vi.mock('../components/flow/FlowCanvas', () => ({
  default: ({ doc, positionsRef, showReferences }: {
    doc: { graph: FlowGraph };
    showReferences?: boolean;
    positionsRef?: { current: Record<string, { x: number; y: number }> };
  }) => {
    // What the real canvas mirrors: where every rendered node sits on screen.
    if (positionsRef) positionsRef.current = Object.fromEntries(doc.graph.nodes.map((n, i) => [n.id, { x: 100 * i, y: 7 }]));
    return (
    <div data-testid="canvas" data-show-references={String(!!showReferences)}>
      {doc.graph.nodes.map((n) => <span key={n.id}>{`canvas-node ${n.id}`}</span>)}
    </div>
    );
  },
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
// DraftReview has its own tests; what the PAGE owes it is the right props.
vi.mock('../components/flow/DraftReview', () => ({
  default: ({ name, draft, saved }: { name: string; draft: AutomationDraft; saved: boolean }) => (
    <div data-testid="draft-review">{`review name=${name} saved=${saved} uses=${JSON.stringify(draft.effectiveUses ?? null)}`}</div>
  ),
}));
vi.mock('../components/flow/DescribeIt', () => ({
  default: ({ unsavedEdits, onDrafted }: { unsavedEdits: boolean; onDrafted: (d: AutomationDraft) => void }) => (
    <div>
      <span>{`describe-unsaved=${unsavedEdits}`}</span>
      <button onClick={() => onDrafted(nextDraft)}>deliver draft</button>
    </div>
  ),
}));
vi.mock('../components/flow/AutomationList', () => ({
  default: ({ onDraftedNew, onSelect }: {
    onDraftedNew?: (name: string, o: NewAutomationOutcome) => void;
    onSelect: (s: { kind: 'automation'; name: string }) => void;
  }) => (
    <button onClick={() => { onDraftedNew?.('demo', nextOutcome); onSelect({ kind: 'automation', name: 'demo' }); }}>
      created with description
    </button>
  ),
}));
vi.mock('../contexts/confirm-context-value', () => ({ useConfirm: () => confirmFn }));

const idle = { data: undefined, error: null, isLoading: false, isFetching: false, refetch: vi.fn() };
const referencesSpy = vi.fn();
vi.mock('../hooks/useReferences', () => ({
  useReferences: (...args: unknown[]) => { referencesSpy(...args); return { data: { references: [], problems: [], partial: false }, isError: false }; },
}));
vi.mock('../hooks/useRunFollow', () => ({
  useRunFollow: () => ({ mode: 'none', snapshot: null, overlay: { nodes: {}, edges: {} }, follow: () => {}, dismiss: () => {} }),
}));
vi.mock('../hooks/useAutomations', () => ({
  // The list cards read each automation's arming (BUILD-14); nothing armed here.
  useArming: () => ({ isLoading: false, error: null, data: undefined }),
  useAutomations: () => ({ ...idle, data: [] }),
  useAutomationGraph: (name: string | null) => ({ ...idle, data: name ? DOC : undefined }),
  useWorkflowGraph: () => idle,
  useAutomationBodies: () => idle,
  useAutomationRuns: () => idle,
  useAutomationRun: () => idle,
  useAgentHarnesses: () => idle,
  useNodeCatalog: () => idle,
  useSaveAutomationGraph: () => ({ mutate: saveMutate, isPending: false, error: null }),
  useSaveLayout: () => ({ mutate: layoutMutate }),
}));
vi.mock('../hooks/useAutomationPins', () => ({ useAutomationPins: () => ({ data: {} }) }));
vi.mock('../hooks/useWorkflows', () => ({ useWorkflows: () => ({ data: [] }) }));

beforeEach(() => {
  installMatchMedia(false); // desktop width: useIsMobile reads matchMedia, which jsdom lacks
  saveMutate.mockReset();
  referencesSpy.mockReset();
  layoutMutate.mockReset();
  confirmFn.mockReset();
  confirmFn.mockResolvedValue(true);
  nextDraft = drafted();
  nextOutcome = { draft: drafted() };
});
afterEach(cleanup);

function open() {
  render(
    <MemoryRouter initialEntries={['/automations/automation:demo']}>
      <Routes><Route path="/automations/:name" element={<AutomationsPage />} /></Routes>
    </MemoryRouter>,
  );
}
const deliver = async () => { await act(async () => { fireEvent.click(screen.getByText('deliver draft')); }); };

describe('loading a model draft into the canvas', () => {
  it('shows the drafted nodes on the canvas as an UNSAVED draft, with the banner and the cost', async () => {
    open();
    expect(screen.queryByText('canvas-node drafted-step')).toBeNull();
    await deliver();

    expect(screen.getByText('canvas-node drafted-step')).toBeTruthy();
    expect(screen.getByText(/Drafted by the model -- review, then Save/)).toBeTruthy();
    expect(screen.getByText(/\$0\.0421/)).toBeTruthy();
    // the existing draft machinery: Save and Discard are offered, exactly as after a hand edit
    expect(screen.getByText('Save')).toBeTruthy();
    expect(screen.getByText('Discard')).toBeTruthy();
  });

  it('NEVER saves: loading a draft does not call the save mutation', async () => {
    open();
    await deliver();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('Discard puts the saved graph back and clears the banner (after asking)', async () => {
    open();
    await deliver();
    await act(async () => { fireEvent.click(screen.getByText('Discard')); });
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('canvas-node drafted-step')).toBeNull();
    expect(screen.queryByText(/Drafted by the model/)).toBeNull();
  });

  it('does not ask when there are no unsaved edits', async () => {
    open();
    await deliver();
    expect(confirmFn).not.toHaveBeenCalled();
  });

  it('ASKS before replacing unsaved edits, and replaces them when told to', async () => {
    open();
    addFreshNode();
    expect(screen.getByText('describe-unsaved=true')).toBeTruthy();
    expect(screen.getByText('canvas-node fresh')).toBeTruthy();

    await deliver();
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('canvas-node fresh')).toBeNull();
    expect(screen.getByText('canvas-node drafted-step')).toBeTruthy();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('keeps the unsaved edits, and shows no banner, when the owner says no', async () => {
    confirmFn.mockResolvedValue(false);
    open();
    addFreshNode();
    await deliver();

    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('canvas-node fresh')).toBeTruthy();
    expect(screen.queryByText('canvas-node drafted-step')).toBeNull();
    expect(screen.queryByText(/Drafted by the model/)).toBeNull();
  });

  it('an INVALID draft still loads, and its problems are listed with the reason Save may refuse', async () => {
    nextDraft = drafted({ valid: false, problems: ['line 4: unknown type "zap"', 'node "x" reads a secret'] });
    open();
    await deliver();

    expect(screen.getByText('canvas-node drafted-step')).toBeTruthy();
    expect(screen.getByText(/unknown type "zap"/)).toBeTruthy();
    expect(screen.getByText(/reads a secret/)).toBeTruthy();
    expect(screen.getByText(/Save will be refused by the server's load check/)).toBeTruthy();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('a draft with NO graph loads nothing but still lists what went wrong', async () => {
    nextDraft = { graph: null, valid: false, problems: ['the model did not answer with JSON'], costUsd: 0.03 };
    open();
    await deliver();

    expect(screen.queryByText('canvas-node drafted-step')).toBeNull();
    expect(screen.getByText(/did not answer with JSON/)).toBeTruthy();
    expect(screen.getByText(/no usable graph/i)).toBeTruthy();
    expect(screen.queryByText('Save')).toBeNull();
  });

  it('a draft identical to the saved graph says nothing changed instead of offering a Save', async () => {
    nextDraft = drafted({ graph: { nodes: GRAPH.nodes, edges: GRAPH.edges } });
    open();
    await deliver();
    expect(screen.getByText(/nothing changed/i)).toBeTruthy();
    expect(screen.queryByText('Save')).toBeNull();
  });
});

describe('a draft made by the New automation dialog', () => {
  it('is loaded as the unsaved draft of the automation it opens, with no question and no save', async () => {
    open();
    await act(async () => { fireEvent.click(screen.getByText('created with description')); });

    await waitFor(() => expect(screen.getByText('canvas-node drafted-step')).toBeTruthy());
    expect(screen.getByText(/Drafted by the model -- review, then Save/)).toBeTruthy();
    expect(confirmFn).not.toHaveBeenCalled();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('says so when the automation was created but the draft failed', async () => {
    nextOutcome = { draftError: 'the draft could not be produced: boom' };
    open();
    await act(async () => { fireEvent.click(screen.getByText('created with description')); });

    await waitFor(() => expect(screen.getByText(/created, but drafting failed: the draft could not be produced: boom/)).toBeTruthy());
    expect(screen.queryByText('canvas-node drafted-step')).toBeNull();
  });
});

describe('saving the topology never loses a position', () => {
  it('persists the on-screen position of every node in the SAVED graph, and only those', async () => {
    open();
    addFreshNode();
    fireEvent.click(screen.getByText('Save'));
    expect(saveMutate).toHaveBeenCalledTimes(1);

    const saved: FlowDocument = {
      ...DOC,
      graph: { ...GRAPH, nodes: [...GRAPH.nodes, { id: 'fresh', kind: 'step', label: 'fresh' }] },
    };
    await act(async () => { saveMutate.mock.calls[0][1].onSuccess(saved); });

    expect(layoutMutate).toHaveBeenCalledTimes(1);
    expect(layoutMutate.mock.calls[0][0]).toEqual({
      name: 'demo',
      positions: { wake: { x: 0, y: 7 }, fresh: { x: 100, y: 7 } },
      direction: 'RIGHT',
    });
  });
});

describe('the draft review under the banner (permissions and the suggested start)', () => {
  const review = () => screen.queryByTestId('draft-review');

  it('hands DraftReview the WHOLE answer of the draft call, and saved=false while it is only loaded', async () => {
    nextDraft = drafted({ effectiveUses: ['notify', 'file:read'] });
    open();
    await deliver();
    expect(review()?.textContent).toBe('review name=demo saved=false uses=["notify","file:read"]');
  });

  it('saved turns true only after a SUCCESSFUL SAVE while the draft is loaded', async () => {
    open();
    await deliver();
    fireEvent.click(screen.getByText('Save'));
    expect(saveMutate).toHaveBeenCalledTimes(1);
    // the request is in flight: not saved yet
    expect(review()?.textContent).toContain('saved=false');

    const saved: FlowDocument = { ...DOC, mtimeMs: 8, graph: { ...GRAPH, nodes: drafted().graph!.nodes, edges: drafted().graph!.edges } };
    await act(async () => { saveMutate.mock.calls[0][1].onSuccess(saved); });
    expect(review()?.textContent).toContain('saved=true');
    expect(screen.getByText(/Saved: the model's draft is now the automation/)).toBeTruthy();
  });

  it('a REFUSED save does not make it saved', async () => {
    open();
    await deliver();
    fireEvent.click(screen.getByText('Save'));
    await act(async () => { saveMutate.mock.calls[0][1].onError(new Error('refused')); });
    expect(review()?.textContent).toContain('saved=false');
  });

  it('a DISCARDED draft is gone: no banner, no review, so "Add this trigger" can never be enabled by it', async () => {
    open();
    await deliver();
    await act(async () => { fireEvent.click(screen.getByText('Discard')); });
    expect(review()).toBeNull();
    expect(screen.queryByText(/Drafted by the model/)).toBeNull();
  });

  it('"no unsaved edits" is NOT "saved": a draft identical to the saved graph never saved anything', async () => {
    nextDraft = drafted({ graph: { nodes: GRAPH.nodes, edges: GRAPH.edges } });
    open();
    await deliver();
    expect(screen.getByText(/nothing changed/i)).toBeTruthy();
    expect(review()?.textContent).toContain('saved=false');
  });

  it('a new draft after a discard starts unsaved again', async () => {
    open();
    await deliver();
    fireEvent.click(screen.getByText('Save'));
    await act(async () => { saveMutate.mock.calls[0][1].onSuccess({ ...DOC, mtimeMs: 8 }); });
    expect(review()?.textContent).toContain('saved=true');
    await deliver();
    expect(review()?.textContent).toContain('saved=false');
  });

  it('has no review when the model returned no graph', async () => {
    nextDraft = { graph: null, valid: false, problems: ['no json'], costUsd: 0.01 };
    open();
    await deliver();
    expect(review()).toBeNull();
  });
});

describe('reference lines', () => {
  const lastAsk = () => referencesSpy.mock.calls[referencesSpy.mock.calls.length - 1] as [string | null, FlowGraph | null, boolean, number | null];

  it('are OFF by default, and the toggle turns them on and off', () => {
    open();
    const canvas = () => screen.getByTestId('canvas').getAttribute('data-show-references');
    const toggle = screen.getByRole('button', { name: /References/ });
    expect(canvas()).toBe('false');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(canvas()).toBe('true');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(canvas()).toBe('false');
  });

  it('are asked about the SAVED graph when clean, and about the DRAFT graph once it is dirty', async () => {
    open();
    expect(lastAsk()[0]).toBe('demo');
    expect(lastAsk()[2]).toBe(false);
    await deliver();
    const [, graph, dirty] = lastAsk();
    expect(dirty).toBe(true);
    expect(graph?.nodes.map((n) => n.id)).toEqual(nextDraft.graph?.nodes.map((n) => n.id));
  });
});
