// @vitest-environment jsdom
/**
 * BUILD-05 (calm redesign UI test, 2026-10-27): typed SPACES never reached
 * bodies.ts in the node view's Code editor ("// build-tester edit" became
 * "/build-testeredit"), and a window keydown for Space was default-prevented.
 *
 * ROOT CAUSE: Monaco 0.55 types through an EditContext `div`
 * (`editContext: true` by default where the browser supports it), not a
 * textarea. React Flow's `useKeyPress` listens on the whole document/window and
 * skips a key only when the target is an input, a textarea, a select, a
 * contenteditable element or inside `.nokey`. The EditContext div is none of
 * those, so the canvas mounted UNDER the node view took Space as its pan key and
 * called `preventDefault()` -- which is what ate the character. Backspace (the
 * canvas's delete key) was reachable the same way.
 *
 * The stand-in editor here is a focusable plain `div`, which is exactly the
 * shape React Flow failed to recognise.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import FlowCanvas, { type CanvasDocument } from './FlowCanvas';
import NodeView from './NodeView';
import { graphToFlow } from '../../lib/flow-graph';
import type { NodeEditing } from '../../lib/draft-config';
import type { AutomationBodies, FlowGraph } from '../../lib/types';

vi.mock('../files/SimpleMonacoEditor', () => ({
  // Like Monaco's EditContext host: a focusable div, NOT an input or textarea.
  default: () => <div role="textbox" aria-label="code editor" tabIndex={0} />,
}));
vi.mock('../../hooks/useAutomations', () => ({
  useSaveAutomationBodies: () => ({ mutate: vi.fn(), isPending: false }),
  useStartPreview: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  usePreviewJob: () => ({ data: undefined, refetch: vi.fn() }),
}));
vi.mock('../../hooks/useAutomationPins', () => ({
  useAutomationPins: () => ({ data: {} }),
  usePinNode: () => ({ mutate: vi.fn(), isPending: false }),
  useUnpinNode: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));

const GRAPH: FlowGraph = {
  id: 'inbox', label: 'Inbox',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'compose', kind: 'step', label: 'Draft a reply' },
  ],
  edges: [{ from: 'wake', to: 'compose', kind: 'main', port: 0, inputPort: 0 }],
};
const DOC: CanvasDocument = {
  name: 'inbox', form: 'split', editable: true, file: 'graph.json', bodiesFile: 'bodies.ts',
  mtimeMs: 1, label: 'Inbox', uses: [], effectiveUses: [], graph: GRAPH, problem: null,
};
const BODIES: AutomationBodies = {
  name: 'inbox', file: 'E:/data/AUTOMATIONS/inbox/bodies.ts',
  content: 'export default () => ({\n  compose: async () => 1,\n});\n', mtimeMs: 42,
  outline: { bodies: [{ id: 'compose', startLine: 2, endLine: 2 }], problem: null },
};
const editing: NodeEditing = { base: GRAPH, patches: {}, onPatch: vi.fn(), problems: {}, unsaved: new Set() };

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // React Flow measures node internals with it; jsdom has none.
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class { m22 = 1; };
});
afterEach(cleanup);

async function openCodeOverCanvas() {
  const onDeleteNodes = vi.fn();
  const selected = graphToFlow(GRAPH).nodes.find((n) => n.id === 'compose')!;
  render(
    <MemoryRouter>
      {/* The page keeps the canvas mounted under the node view. */}
      <FlowCanvas doc={DOC} editable onSelect={() => {}} onDeleteNodes={onDeleteNodes} />
      <NodeView
        doc={DOC} selected={selected} node={GRAPH.nodes[1]} run={null} runLoading={false}
        bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
        edits={editing}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Code/ }));
  const editor = await screen.findByLabelText('code editor');
  editor.focus();
  return { editor, onDeleteNodes };
}

describe('keys typed into the node view never reach the canvas under it', () => {
  it('a SPACE in the code editor is not default-prevented by the canvas pan key', async () => {
    const { editor } = await openCodeOverCanvas();
    // fireEvent returns false when a listener called preventDefault().
    const notPrevented = fireEvent.keyDown(editor, { key: ' ', code: 'Space' });
    fireEvent.keyUp(editor, { key: ' ', code: 'Space' });
    expect(notPrevented).toBe(true);
  });

  it('a BACKSPACE in the code editor is not taken as the canvas delete key', async () => {
    const { editor } = await openCodeOverCanvas();
    const notPrevented = fireEvent.keyDown(editor, { key: 'Backspace', code: 'Backspace' });
    fireEvent.keyUp(editor, { key: 'Backspace', code: 'Backspace' });
    expect(notPrevented).toBe(true);
  });
});

// Fix round 1, finding 9: `aria-modal` told a screen reader only this view
// exists while Tab still walked into the canvas and sidebar behind it.
describe('the node view keeps keyboard focus while it is open', () => {
  it('moves focus into the view on open and back to the opener on close', () => {
    const selected = graphToFlow(GRAPH).nodes.find((n) => n.id === 'compose')!;
    const view = (open: boolean) => (
      <MemoryRouter>
        <button type="button">opener</button>
        {open && (
          <NodeView
            doc={DOC} selected={selected} node={GRAPH.nodes[1]} run={null} runLoading={false}
            bodies={BODIES} bodyProblem={null} harnesses={[]} onClose={vi.fn()} onReloadBodies={vi.fn()}
            edits={editing}
          />
        )}
      </MemoryRouter>
    );
    const { rerender } = render(view(false));
    const opener = screen.getByRole('button', { name: 'opener' });
    opener.focus();
    rerender(view(true));
    expect(screen.getByRole('dialog', { name: 'node compose' }).contains(document.activeElement)).toBe(true);
    rerender(view(false));
    expect(document.activeElement).toBe(opener);
  });
});
