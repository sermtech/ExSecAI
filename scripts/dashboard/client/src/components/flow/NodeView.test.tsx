// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import NodeView from './NodeView';
import { graphToFlow } from '../../lib/flow-graph';
import type { NodeEditing } from '../../lib/draft-config';
import { ApiError } from '../../lib/api/base';
import type { AutomationBodies, AutomationRun, FlowDocument, FlowGraph, FlowNode } from '../../lib/types';

/**
 * E1 -- the node view's Code tab EDITS bodies.ts (2026-09-26).
 *
 * The save itself is the server's gate (typecheck + load in a child process,
 * `test/automation-bodies-write.test.js`). What is at stake here is the editor's
 * half: that it sends the whole file with the mtime it was read at, lists every
 * refusal by line, never offers editing where the server would refuse it, and
 * never throws away unsaved code without asking.
 *
 * Monaco is replaced by a textarea: jsdom has no layout, and the editor's own
 * buffer behaviour is `SimpleMonacoEditor`'s, tested where it lives.
 */

vi.mock('../files/SimpleMonacoEditor', () => ({
  default: ({ content, onChange, readOnly, onSave }: {
    content: string; onChange: (v: string) => void; readOnly?: boolean; onSave?: () => void;
  }) => (
    <textarea
      aria-label="code editor"
      defaultValue={content}
      readOnly={readOnly}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.ctrlKey && e.key === 's') { e.preventDefault(); onSave?.(); } }}
    />
  ),
}));

const saveBodies = vi.fn();
const bodiesState = { isPending: false };
vi.mock('../../hooks/useAutomations', () => ({
  useSaveAutomationGraph: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useSaveAutomationBodies: () => ({ mutate: saveBodies, isPending: bodiesState.isPending }),
  // PreviewForm's own hooks -- only reachable here via "Run up to here",
  // exercised in the describe block below.
  useStartPreview: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  usePreviewJob: () => ({ data: undefined, refetch: vi.fn() }),
}));
vi.mock('../../hooks/useAutomationPins', () => ({
  useAutomationPins: () => ({ data: {} }),
  usePinNode: () => ({ mutate: vi.fn(), isPending: false }),
  useUnpinNode: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));
// The app's own confirm dialog (BUILD-30: never the browser's blocking confirm()).
const confirmFn = vi.fn();
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => confirmFn }));

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

/** The page's one draft as the Settings tab sees it: nothing touched unless a test says so. */
const editing = (graph: FlowGraph, unsaved: string[] = [], onPatch = vi.fn()): NodeEditing => ({
  base: graph, patches: {}, onPatch, problems: {}, unsaved: new Set(unsaved),
});

const GRAPH: FlowGraph = {
  id: 'inbox',
  label: 'Inbox',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'compose', kind: 'step', label: 'Draft a reply' },
  ],
  edges: [{ from: 'wake', to: 'compose', kind: 'main', port: 0, inputPort: 0 }],
};

const doc = (over: Partial<FlowDocument> = {}): FlowDocument => ({
  name: 'inbox', form: 'split', editable: true, file: 'graph.json', bodiesFile: 'bodies.ts',
  mtimeMs: 1, label: 'Inbox', uses: [], effectiveUses: [], graph: GRAPH, problem: null, ...over,
});

const BODIES: AutomationBodies = {
  name: 'inbox',
  file: 'E:/data/AUTOMATIONS/inbox/bodies.ts',
  content: 'export default () => ({\n  compose: async () => 1,\n});\n',
  mtimeMs: 42,
  outline: { bodies: [{ id: 'compose', startLine: 2, endLine: 2 }], problem: null },
};

function open(over: Partial<FlowDocument> = {}, onClose = vi.fn()) {
  const d = doc(over);
  const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
  render(
    <NodeView
      doc={d} selected={selected} node={d.graph.nodes[1]} run={null} runLoading={false}
      bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={onClose} onReloadBodies={vi.fn()}
      edits={editing(d.graph)}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Code/ }));
  return onClose;
}

beforeEach(() => {
  saveBodies.mockReset();
  bodiesState.isPending = false;
  confirmFn.mockReset();
  confirmFn.mockResolvedValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('the Code tab of a split automation', () => {
  it('is editable and saves the WHOLE file with the mtime it was read at', async () => {
    open();
    const editor = await screen.findByLabelText('code editor');
    expect((editor as HTMLTextAreaElement).readOnly).toBe(false);
    fireEvent.change(editor, { target: { value: `${BODIES.content}// edited\n` } });
    fireEvent.click(screen.getByRole('button', { name: /Save code/ }));

    expect(saveBodies).toHaveBeenCalledTimes(1);
    expect(saveBodies.mock.calls[0][0]).toEqual({
      name: 'inbox', content: `${BODIES.content}// edited\n`, expectedMtimeMs: 42,
    });
  });

  it('offers no save until something changed', async () => {
    open();
    await screen.findByLabelText('code editor');
    expect((screen.getByRole('button', { name: /Save code/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lists every problem a refused save carries, by line', async () => {
    const refused = new ApiError(422, JSON.stringify({
      error: 'bodies.ts was NOT saved',
      problems: [
        { kind: 'type', line: 2, column: 11, message: "Type 'number' is not assignable to type 'string'." },
        { kind: 'load', line: null, column: null, message: 'step "deliver" has no body' },
      ],
    }));
    saveBodies.mockImplementation((_vars, opts) => opts?.onError?.(refused));
    open();
    const editor = await screen.findByLabelText('code editor');
    fireEvent.change(editor, { target: { value: 'broken' } });
    fireEvent.click(screen.getByRole('button', { name: /Save code/ }));

    expect(screen.getByText(/NOT saved -- 2 problems/)).toBeTruthy();
    expect(screen.getByText(/line 2:11/)).toBeTruthy();
    expect(screen.getByText(/is not assignable to type 'string'/)).toBeTruthy();
    expect(screen.getByText(/step "deliver" has no body/)).toBeTruthy();
  });

  it('on a CONFLICT says the file changed and offers to load the current one', async () => {
    const conflict = new ApiError(409, JSON.stringify({ error: 'bodies.ts changed on disk', current: { ...BODIES, content: 'theirs', mtimeMs: 99 } }));
    saveBodies.mockImplementation((_vars, opts) => opts?.onError?.(conflict));
    open();
    const editor = await screen.findByLabelText('code editor');
    fireEvent.change(editor, { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: /Save code/ }));
    expect(screen.getByText(/changed on disk/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Discard mine/ })).toBeTruthy();
  });
});

describe('what is NOT editable says so', () => {
  it('a module automation is read-only', async () => {
    open({ form: 'module', editable: false, bodiesFile: null });
    expect(screen.queryByLabelText('code editor')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save code/ })).toBeNull();
    expect(screen.getByText(/single module/)).toBeTruthy();
  });
});

describe('unsaved code is never thrown away silently', () => {
  it('closing with an unsaved edit ASKS in the app dialog, and staying keeps the view open', async () => {
    const native = vi.spyOn(window, 'confirm');
    confirmFn.mockResolvedValue(false);
    const onClose = open();
    const editor = await screen.findByLabelText('code editor');
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    fireEvent.click(screen.getByRole('button', { name: /close node view/ }));
    await act(async () => {});
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(confirmFn.mock.calls[0][0].confirmLabel).toBe('Discard code');
    expect(native).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('confirming the discard closes the view', async () => {
    const onClose = open();
    const editor = await screen.findByLabelText('code editor');
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    fireEvent.click(screen.getByRole('button', { name: /close node view/ }));
    await act(async () => {});
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closing with nothing unsaved does not ask', async () => {
    const onClose = open();
    await screen.findByLabelText('code editor');
    fireEvent.click(screen.getByRole('button', { name: /close node view/ }));
    await act(async () => {});
    expect(confirmFn).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('a save that lands while the owner kept typing', () => {
  it('keeps what was typed during the check as a draft', async () => {
    // The check takes seconds. Clearing the draft on success unconditionally
    // would silently drop every keystroke made while it ran.
    let finish: (() => void) | undefined;
    saveBodies.mockImplementation((_vars, opts) => { finish = () => opts?.onSuccess?.(); });
    open();
    const editor = await screen.findByLabelText('code editor');
    fireEvent.change(editor, { target: { value: 'first' } });
    fireEvent.click(screen.getByRole('button', { name: /Save code/ }));
    fireEvent.change(editor, { target: { value: 'first and more' } });
    act(() => { finish?.(); });
    // Asserted AFTER the success has flushed; a `findBy` here would match the
    // label from before the update and pass whatever the handler did.
    expect(screen.getByText('unsaved')).toBeTruthy();
  });
});

describe('"Run up to here"', () => {
  it('is offered when the caller passes runs and a settle handler', () => {
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    render(
      <NodeView
        doc={d} selected={selected} node={d.graph.nodes[1]} run={null} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
        edits={editing(d.graph)} runs={[]} onPreviewSettled={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /Run up to here/ })).toBeTruthy();
  });

  it('is absent without a settle handler, e.g. a workflow document', () => {
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    render(
      <NodeView
        doc={d} selected={selected} node={d.graph.nodes[1]} run={null} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
        edits={editing(d.graph)}
      />,
    );
    expect(screen.queryByRole('button', { name: /Run up to here/ })).toBeNull();
  });
});

describe('"Run for real" on the node view of a node that costs money (Phase 3 C6)', () => {
  const openNodeWith = (node: FlowNode) => {
    const graph: FlowGraph = { ...GRAPH, nodes: [GRAPH.nodes[0], node] };
    const d = doc({ graph });
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === node.id)!;
    render(
      <NodeView
        doc={d} selected={selected} node={node} run={null} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
        edits={editing(d.graph)} runs={[]} onPreviewSettled={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Run up to here/ }));
  };
  const AGENT_LABEL = /Run this agent for real/;

  it('an agent node offers it, unchecked, with the cost said', () => {
    openNodeWith({ id: 'compose', kind: 'step', type: 'agent', label: 'Research', config: { harness: 'pi', prompt: 'x' } });
    const box = screen.getByLabelText(AGENT_LABEL);
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/costs money; a full-access agent/)).toBeTruthy();
  });

  it('a hand-built agent step (config.agent) offers it too', () => {
    openNodeWith({ id: 'compose', kind: 'step', label: 'Research', config: { agent: { harness: 'pi', access: 'read-only', prompt: 'x' } } });
    expect(screen.getByLabelText(AGENT_LABEL)).toBeTruthy();
  });

  it('a write node has the model-call option and NOT the agent one', () => {
    openNodeWith({ id: 'compose', kind: 'step', type: 'write', label: 'Draft', config: { prompt: 'x' } });
    expect(screen.getByLabelText('Real model calls (costs money)')).toBeTruthy();
    expect(screen.queryByLabelText(AGENT_LABEL)).toBeNull();
  });

  it('a plain step offers no agent option', () => {
    openNodeWith({ id: 'compose', kind: 'step', label: 'Plain' });
    expect(screen.queryByLabelText(AGENT_LABEL)).toBeNull();
  });
});

describe('the Settings tab edits the page\'s ONE draft (2026-09-29)', () => {
  const renderSettings = (edits: NodeEditing) => {
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    render(
      <NodeView
        doc={d} selected={selected} node={d.graph.nodes[1]} run={null} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
        edits={edits}
      />,
    );
  };

  it('has no Save of its own, and a label edit is a touch on the page\'s draft', () => {
    const onPatch = vi.fn();
    renderSettings(editing(GRAPH, [], onPatch));
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('node label'), { target: { value: 'Reply' } });
    expect(onPatch).toHaveBeenCalledWith('compose', { label: 'Reply' });
  });

  it('says in the header that edits are unsaved and where to save them, because this view covers the toolbar', () => {
    renderSettings(editing(GRAPH, ['compose', 'wake']));
    expect(screen.getByRole('status').textContent).toMatch(/Unsaved edits on 2 nodes -- close this view, then Save in the toolbar/);
  });

  it('says nothing when nothing is unsaved', () => {
    renderSettings(editing(GRAPH));
    expect(screen.queryByText(/Unsaved edits on/)).toBeNull();
  });
});

describe('a draft is checked against the file it STARTED from (verifier, 2026-09-26)', () => {
  it('a refetch that moves the mtime under a draft does not move the save token', async () => {
    // The page refetches bodies.ts on window focus. The draft kept the old text
    // while the save sent the NEW mtime, so a VS Code edit made meanwhile passed
    // the server's 409 check and was silently overwritten.
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    const props = {
      doc: d, selected, node: d.graph.nodes[1], run: null, runLoading: false,
      bodyProblem: null, harnesses: [], onClose: vi.fn(), onReloadBodies: vi.fn(), edits: editing(d.graph),
    };
    const { rerender } = render(<NodeView {...props} bodies={BODIES} />);
    fireEvent.click(screen.getByRole('button', { name: /Code/ }));
    const editor = await screen.findByLabelText('code editor');
    fireEvent.change(editor, { target: { value: 'mine' } });

    // The file changed elsewhere; the page refetched it.
    rerender(<NodeView {...props} bodies={{ ...BODIES, content: 'theirs', mtimeMs: 99 }} />);
    expect(screen.getByText(/changed on disk since you started editing/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Save code/ }));
    expect(saveBodies).toHaveBeenCalledTimes(1);
    expect(saveBodies.mock.calls[0][0].expectedMtimeMs).toBe(42);
  });
});

describe('"Would send" -- the RENDERED prompt of a preview run (journey item 21)', () => {
  const previewRun = (over: Partial<AutomationRun> = {}): AutomationRun => ({
    runId: 'preview-1', source: 'preview', task: null,
    record: { status: 'complete', startedAt: null, updatedAt: 't', nodes: { compose: { status: 'ok', startedAt: null, completedAt: null, attempts: 0 } } },
    outputs: { runId: 'preview-1', nodes: { compose: { outcome: 'ok', at: 't', output: 'x' } } },
    journal: {
      llmCalls: [
        { node: 'compose', kind: 'ask', prompt: 'Dear Ana, RENDERED BODY', choices: null, model: null, real: false },
        { node: 'compose', kind: 'choose', prompt: 'Which one?', choices: ['keep', 'drop'], model: null, real: false },
        { node: 'other', kind: 'ask', prompt: 'NOT MINE', choices: null, model: null, real: false },
      ],
    },
    ...over,
  });
  const show = (run: AutomationRun) => {
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    render(
      <NodeView
        doc={d} selected={selected} node={d.graph.nodes[1]} run={run} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
        edits={editing(d.graph)}
      />,
    );
  };

  it('shows this node\'s rendered prompts and choices, labelled PREVIEW', () => {
    show(previewRun());
    expect(screen.getByText('Would send')).toBeTruthy();
    expect(screen.getByText(/Dear Ana, RENDERED BODY/)).toBeTruthy();
    expect(screen.getByText(/Which one\?/)).toBeTruthy();
    expect(screen.getByText(/keep, drop/)).toBeTruthy();
    expect(screen.queryByText(/NOT MINE/)).toBeNull();
    expect(screen.getByText(/PREVIEW: nothing was sent/)).toBeTruthy();
    expect(screen.queryByText(/really sent/)).toBeNull();
    expect(screen.getAllByText(/captured, not sent/)).toHaveLength(2);
  });

  it('with real model calls ON, says which calls were made and that no mail or message left the app', () => {
    const base = previewRun();
    const llmCalls = base.journal!.llmCalls!.map((c, i) => (i === 0 ? { ...c, real: true, model: 'm-1' } : c));
    show(previewRun({ journal: { ...base.journal!, llmCalls } }));
    expect(screen.queryByText(/PREVIEW: nothing was sent/)).toBeNull();
    expect(screen.getByText(/PREVIEW: 1 real call made; no mail or message was sent/)).toBeTruthy();
    expect(screen.getByText(/really sent to the model/)).toBeTruthy();
    expect(screen.queryByText(/really sent in this preview/)).toBeNull();
    expect(screen.getAllByText(/captured, not sent/)).toHaveLength(1);
  });

  it('the header lets the title shrink and truncate instead of running under the status badge', () => {
    show(previewRun());
    const header = screen.getByRole('dialog').querySelector('header')!;
    expect(header.className).toContain('flex-wrap');
    const title = screen.getByText('Draft a reply');
    expect(title.className).toContain('truncate');
    expect(title.parentElement!.className).toMatch(/basis-|min-w-\[/);
  });

  it('shows nothing for a preview with no journal or a live run', () => {
    show(previewRun({ journal: null }));
    expect(screen.queryByText('Would send')).toBeNull();
    cleanup();
    show(previewRun({ source: 'live' }));
    expect(screen.queryByText('Would send')).toBeNull();
  });
});

describe('on a phone the node view is a sheet of its own (BUILD-13, BUILD-41)', () => {
  function openSheet() {
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    const { container } = render(
      <div data-testid="page">
        <NodeView
          doc={d} selected={selected} node={d.graph.nodes[1]} run={null} runLoading={false}
          bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
          edits={editing(d.graph)} sheet
        />
      </div>,
    );
    return container;
  }

  it('renders on document.body as a FIXED panel, not inside the scrolling page', () => {
    const container = openSheet();
    const dialog = screen.getByRole('dialog', { name: 'node compose' });
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.className).toContain('fixed');
    expect(dialog.className).not.toContain('absolute');
  });

  it('opens on the INPUT panel', () => {
    openSheet();
    expect(screen.getByRole('tab', { name: 'input' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'settings' }).getAttribute('aria-selected')).toBe('false');
  });

  it('does not repeat the tab name as a heading on a phone', () => {
    openSheet();
    const heading = screen.getByRole('heading', { name: 'Input', hidden: true });
    expect(heading.className).toMatch(/(^| )hidden( |$)/);
    expect(heading.className).toContain('md:block');
  });
});

describe('canvas slice 6: the node view is n8n\'s full-window modal', () => {
  const runWith = (output: unknown): AutomationRun => ({
    runId: 'live-1', source: 'live', task: null,
    record: { status: 'complete', startedAt: null, updatedAt: 't', nodes: { compose: { status: 'ok', startedAt: null, completedAt: null, attempts: 0 } } },
    outputs: { runId: 'live-1', nodes: { compose: { outcome: 'ok', at: 't', output } } },
    journal: null,
  });
  function openDesktop(run: AutomationRun | null = null) {
    const d = doc();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    const { container } = render(
      <div data-testid="page">
        <NodeView
          doc={d} selected={selected} node={d.graph.nodes[1]} run={run} runLoading={false}
          bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
          edits={editing(d.graph)}
        />
      </div>,
    );
    return container;
  }

  it('covers the WHOLE window (the sidebar too) on document.body, over a dim backdrop', () => {
    const container = openDesktop();
    const dialog = screen.getByRole('dialog', { name: 'node compose' });
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const backdrop = document.body.querySelector('[data-node-view-backdrop]') as HTMLElement | null;
    expect(backdrop).toBeTruthy();
    expect(backdrop!.className).toContain('fixed');
    expect(backdrop!.className).toContain('inset-0');
    expect(backdrop!.contains(dialog)).toBe(true);
    expect(dialog.className).not.toContain('absolute');
  });

  it('clicking the backdrop (not the panel) closes the view', async () => {
    const d = doc();
    const onClose = vi.fn();
    const selected = graphToFlow(d.graph).nodes.find((n) => n.id === 'compose')!;
    render(
      <NodeView
        doc={d} selected={selected} node={d.graph.nodes[1]} run={null} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={onClose} onReloadBodies={vi.fn()}
        edits={editing(d.graph)}
      />,
    );
    fireEvent.mouseDown(screen.getByRole('dialog'));
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    const backdrop = document.body.querySelector('[data-node-view-backdrop]') as HTMLElement;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    await act(async () => {});
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers a Table view for a single record, one row whose cells reference the field directly', () => {
    openDesktop(runWith({ subject: 'Hello', from: 'ana@x' }));
    fireEvent.click(screen.getByRole('button', { name: 'table' }));
    const table = screen.getByRole('table');
    const headers = Array.from(table.querySelectorAll('th')).map((t) => t.textContent);
    expect(headers).toEqual(['subject', 'from']);
    expect(table.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(screen.getByText('Hello')).toBeTruthy();
  });
});
