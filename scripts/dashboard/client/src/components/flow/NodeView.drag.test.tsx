// @vitest-environment jsdom
/**
 * Slice C (2026-09-29): the node view's three panels and DRAG A FIELD onto a
 * template setting.
 *
 * jsdom has no drag geometry, so these drive the same DOM events a browser fires
 * (dragstart on the handle, dragover and drop on the box) with a fake
 * DataTransfer. That proves the wiring and the rules; that a real pointer drag
 * lands where the mouse is needs a real browser (see the report).
 */
import { useMemo, useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import NodeView from './NodeView';
import { REF_MIME } from '../../lib/reference-drag';
import { graphToFlow } from '../../lib/flow-graph';
import { CATALOG } from '../../lib/node-catalog.fixture';
import {
  commitDraft, materialize, patchNode, unsavedNodeIds, type GraphDraft, type NodeEditing,
} from '../../lib/draft-config';
import type { AutomationRun, FlowDocument, FlowGraph } from '../../lib/types';

vi.mock('../../hooks/useAutomations', () => ({
  useSaveAutomationBodies: () => ({ mutate: vi.fn(), isPending: false }),
  useStartPreview: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  usePreviewJob: () => ({ data: undefined, refetch: vi.fn() }),
  useAutomationFiles: () => ({ data: [], error: null }),
  useAutomationRuns: () => ({ data: [] }),
}));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));

afterEach(cleanup);

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

const GRAPH: FlowGraph = {
  id: 'triage', label: 'Triage',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'inbox', kind: 'step', type: 'google', label: 'Inbox', config: { command: 'gmail-search' } },
    { id: 'aside', kind: 'step', label: 'Aside' },
    { id: 'draft', kind: 'step', type: 'write', label: 'Draft', config: { prompt: 'Hello  world', output: 'text' } },
    { id: 'each', kind: 'loop', type: 'for-each', label: 'each', outputs: ['done', 'each'], config: { list: '{{ inbox.mails }}' } },
    { id: 'body', kind: 'step', type: 'write', label: 'Body', config: { prompt: 'x' } },
  ],
  edges: [
    { from: 'wake', to: 'inbox', kind: 'main', port: 0, inputPort: 0 },
    { from: 'wake', to: 'aside', kind: 'main', port: 0, inputPort: 0 },
    { from: 'inbox', to: 'draft', kind: 'main', port: 0, inputPort: 0 },
    { from: 'draft', to: 'each', kind: 'main', port: 0, inputPort: 0 },
    { from: 'each', to: 'body', kind: 'main', port: 1, inputPort: 0 },
    { from: 'body', to: 'each', kind: 'main', port: 0, inputPort: 0 },
  ],
};

const MAILS = Array.from({ length: 13 }, (_, i) => ({ id: i, from: `p${i}@x.com`, subject: `s${i}` }));

const RUN: AutomationRun = {
  runId: 'p1', source: 'preview', task: null,
  record: { status: 'complete', startedAt: null, updatedAt: '', nodes: {} },
  outputs: {
    runId: 'p1',
    nodes: {
      wake: { outcome: 'ok', at: '', output: { kind: 'ping' } },
      inbox: { outcome: 'ok', at: '', output: { mails: MAILS, count: 13 } },
      aside: { outcome: 'ok', at: '', output: { secret: 1 } },
      draft: { outcome: 'ok', at: '', output: { text: 'hi' } },
      body: { outcome: 'ok', at: '', output: { done: true } },
    },
  },
};

const docOf = (graph: FlowGraph): FlowDocument => ({
  name: 'triage', form: 'split', editable: true, file: 'g', bodiesFile: null, mtimeMs: 1, label: 'Triage',
  uses: [], effectiveUses: [], graph, problem: null,
});

/** The page's one draft, as `draft-harness.fixture` holds it, around the node view. */
function Host({ nodeId, run = RUN }: { nodeId: string; run?: AutomationRun | null }) {
  const doc = docOf(GRAPH);
  const [draft, setDraft] = useState<GraphDraft | null>(null);
  const patches = useMemo(() => draft?.patches ?? {}, [draft]);
  const m = useMemo(() => materialize(draft?.graph ?? doc.graph, patches, CATALOG), [draft, patches, doc.graph]);
  const edits: NodeEditing = {
    base: draft?.graph ?? doc.graph,
    patches,
    onPatch: (id, change) => setDraft((cur) => commitDraft(cur, { patches: patchNode(cur?.patches ?? {}, id, change) }, doc, CATALOG)),
    problems: m.problems,
    unsaved: unsavedNodeIds(doc.graph, draft),
  };
  const view = { ...doc, graph: m.graph };
  const selected = graphToFlow(view.graph).nodes.find((n) => n.id === nodeId)!;
  return (
    <NodeView
      doc={view} selected={selected} node={view.graph.nodes.find((n) => n.id === nodeId)!}
      run={run} runLoading={false} bodies={undefined} bodyProblem={null} harnesses={[]}
      onClose={vi.fn()} onReloadBodies={vi.fn()} edits={edits} catalog={CATALOG}
    />
  );
}

/** A DataTransfer that keeps what was set, like the browser's for one drag. */
function fakeDT() {
  const data: Record<string, string> = {};
  return {
    data,
    setData: (t: string, v: string) => { data[t] = v; },
    getData: (t: string) => data[t] ?? '',
    get types() { return Object.keys(data); },
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
  };
}

const pane = (name: string) => screen.getByRole('heading', { name }).closest('section') as HTMLElement;

/** Switch a pane's DataView to a mode. */
const mode = (p: HTMLElement, m: string) => fireEvent.click(within(p).getAllByRole('button', { name: m })[0]!);

/** The draggable handle for a field label inside a pane. */
const handle = (p: HTMLElement, text: string) => within(p).getAllByText(text).find((el) => el.getAttribute('draggable') === 'true');

/** Drag `el` (from a data pane) and drop on `box`; returns whether the drop was accepted. */
function dragOnto(el: Element, box: Element): boolean {
  const dt = fakeDT();
  fireEvent.dragStart(el, { dataTransfer: dt });
  const over = fireEvent.dragOver(box, { dataTransfer: dt });
  fireEvent.drop(box, { dataTransfer: dt });
  fireEvent.dragEnd(el, { dataTransfer: dt });
  return !over; // dragOver is cancelled (returns false) when the box accepts
}

describe('drag a field onto a template setting', () => {
  it('inserts the ancestry-correct {{ path }} at the remembered caret', () => {
    render(<Host nodeId="draft" />);
    const input = pane('Input');
    mode(input, 'schema');
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    box.focus();
    box.setSelectionRange(6, 6); // between the two spaces
    fireEvent.select(box);

    const accepted = dragOnto(handle(input, 'count')!, box);

    expect(accepted).toBe(true);
    expect(box.value).toBe('Hello {{ inbox.count }} world');
  });

  it('names a nested field with dots and [n], as the picker does', () => {
    render(<Host nodeId="draft" />);
    const input = pane('Input');
    mode(input, 'schema');
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    dragOnto(handle(input, 'from')!, box);
    expect(box.value).toContain('{{ inbox.mails[0].from }}');
  });

  it('drags from the tree view too', () => {
    render(<Host nodeId="draft" />);
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    dragOnto(handle(pane('Input'), 'count:')!, box);
    expect(box.value).toContain('{{ inbox.count }}');
  });

  it('a field of an EARLIER node (a grandparent) is offered, named by the trigger root', () => {
    render(<Host nodeId="draft" />);
    const input = pane('Input');
    fireEvent.click(within(input).getByText(/Earlier nodes \(1\)/));
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    dragOnto(handle(input, 'kind:')!, box);
    expect(box.value).toContain('{{ trigger.kind }}');
  });

  it('a node that is NOT upstream is not listed, so none of its fields can be dragged', () => {
    render(<Host nodeId="draft" />);
    expect(within(pane('Input')).queryByText('secret:')).toBeNull();
    expect(within(pane('Input')).queryByText('aside')).toBeNull();
  });

  it('a FORGED payload naming a non-ancestor is refused at the box', () => {
    render(<Host nodeId="draft" />);
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    const dt = fakeDT();
    dt.setData(REF_MIME, 'aside.secret');
    fireEvent.dragOver(box, { dataTransfer: dt });
    fireEvent.drop(box, { dataTransfer: dt });
    expect(box.value).toBe('Hello  world');
  });

  it('a loop back edge feeds the loop from its own body: those fields are NOT draggable, and it says why', () => {
    render(<Host nodeId="each" />);
    const input = pane('Input');
    expect(within(input).getByText(/Fields here cannot be dragged: body does not run before each/)).toBeTruthy();
    expect(within(input).queryAllByText('done:').every((el) => el.getAttribute('draggable') !== 'true')).toBe(true);
    // ...while the ordinary parent of the same node stays draggable.
    expect(handle(input, 'text:')).toBeTruthy();
  });

  it('the Output pane says a node cannot read its own output and offers no handles', () => {
    render(<Host nodeId="draft" />);
    const out = pane('Output');
    expect(within(out).getByText(/a node cannot reference its own output/)).toBeTruthy();
    expect(out.querySelector('[draggable="true"]')).toBeNull();
  });

  it('a non-text setting does not accept the drop (the cursor stays "not allowed")', () => {
    render(<Host nodeId="draft" />);
    const select = screen.getByLabelText('setting output');
    const dt = fakeDT();
    dt.setData(REF_MIME, 'inbox.count');
    // dragOver returns true when NOT cancelled, i.e. the browser will refuse the drop.
    expect(fireEvent.dragOver(select, { dataTransfer: dt })).toBe(true);
    expect((select as HTMLSelectElement).value).toBe('text');
  });

  it('inside a loop body the current item is offered as `item`, and only there', () => {
    const first = render(<Host nodeId="body" />);
    const chip = within(pane('Input')).getByText('item');
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    expect(dragOnto(chip, box)).toBe(true);
    expect(box.value).toContain('{{ item }}');
    first.unmount();

    render(<Host nodeId="draft" />);
    expect(within(pane('Input')).queryByText('item')).toBeNull();
  });
});

describe('keyboard and touch: select a field, press Insert', () => {
  it('Insert is disabled until a template box has been focused, then inserts there', () => {
    render(<Host nodeId="draft" />);
    const input = pane('Input');
    mode(input, 'schema');
    const insert = within(input).getByRole('button', { name: 'insert inbox.count' }) as HTMLButtonElement;
    expect(insert.disabled).toBe(true);

    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    fireEvent.focus(box);
    box.setSelectionRange(0, 0);
    fireEvent.select(box);
    expect((within(input).getByRole('button', { name: 'insert inbox.count' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(within(input).getByRole('button', { name: 'insert inbox.count' }));
    expect(box.value).toBe('{{ inbox.count }}Hello  world');
  });

  it('a field that cannot be written has no Insert button', () => {
    render(<Host nodeId="each" />);
    const input = pane('Input');
    mode(input, 'schema');
    // The blocked back-edge source offers none; the draft parent does.
    expect(within(input).queryByRole('button', { name: 'insert body.done' })).toBeNull();
    expect(within(input).getAllByRole('button', { name: /^insert draft\./ }).length).toBeGreaterThan(0);
  });
});

describe('the views', () => {
  it('opens on the schema when a value has more than 12 keys, and on the tree otherwise', () => {
    const many = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`k${i}`, i]));
    const run: AutomationRun = {
      ...RUN, outputs: { runId: 'p1', nodes: { ...RUN.outputs!.nodes, inbox: { outcome: 'ok', at: '', output: many } } },
    };
    render(<Host nodeId="draft" run={run} />);
    // A schema row shows the type badge; the tree does not.
    expect(within(pane('Input')).getAllByText('number').length).toBeGreaterThan(10);
    cleanup();
    render(<Host nodeId="draft" />);
    expect(within(pane('Input')).queryAllByText('number').length).toBe(0);
  });

  it('offers a table for an array of records or one record, and copies a cell\'s reference on click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const run: AutomationRun = {
      ...RUN, outputs: { runId: 'p1', nodes: { ...RUN.outputs!.nodes, inbox: { outcome: 'ok', at: '', output: MAILS } } },
    };
    render(<Host nodeId="draft" run={run} />);
    const input = pane('Input');
    mode(input, 'table');
    const cell = within(input).getByText('p1@x.com');
    fireEvent.click(cell);
    expect(writeText).toHaveBeenCalledWith('{{ inbox[1].from }}');
    // and the same cell drags
    const box = screen.getByLabelText('setting prompt') as HTMLTextAreaElement;
    dragOnto(cell, box);
    expect(box.value).toContain('{{ inbox[1].from }}');

    // ONE RECORD is one row (n8n's Table, canvas slice 6), and its cells name the
    // field directly -- there is no row index in a value that is not an array.
    cleanup();
    writeText.mockClear();
    render(<Host nodeId="draft" />);
    mode(pane('Input'), 'table');
    fireEvent.click(within(pane('Input')).getByText('13'));
    expect(writeText).toHaveBeenCalledWith('{{ inbox.count }}');

  });
});

describe('narrow screens', () => {
  it('has Input / Settings / Output tabs (shown by CSS below md) that pick the visible panel', () => {
    render(<Host nodeId="draft" />);
    const tabs = screen.getByRole('tablist', { name: 'node panels' });
    expect(tabs.className).toContain('md:hidden');
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['input', 'settings', 'output']);

    const hidden = (p: HTMLElement) => p.className.includes('hidden md:flex');
    // It opens on INPUT, the order data flows in (BUILD-13; it used to open on Settings).
    expect(hidden(pane('Input'))).toBe(false);
    expect(hidden(pane('Output'))).toBe(true);
    fireEvent.click(within(tabs).getByRole('tab', { name: 'output' }));
    expect(hidden(pane('Output'))).toBe(false);
    expect(hidden(pane('Input'))).toBe(true);
  });
});
