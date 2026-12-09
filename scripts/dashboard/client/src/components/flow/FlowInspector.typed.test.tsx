// @vitest-environment jsdom
/**
 * The inspector on a TYPED node: the catalog form replaces the value-only
 * "Configuration" section, a save sends the WHOLE document with the node's
 * config rebuilt from the form, and anything wrong blocks the save and says why.
 *
 * `FlowInspector.test.tsx` keeps proving the untyped rules (values, never keys;
 * locked rendering; a push must not close the editor). The last block here proves
 * those rules are still true for an untyped node when a catalog IS supplied.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { Harness } from './draft-harness.fixture';
import { latest } from './draft-harness.probe.fixture';
import { graphToFlow } from '../../lib/flow-graph';
import { CATALOG } from '../../lib/node-catalog.fixture';
import type { FlowDocument, FlowGraph, NodeCatalog } from '../../lib/types';

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

vi.mock('../../hooks/useAutomations', () => ({
  useAutomationFiles: () => ({ data: [{ path: 'rules/important.md' }], error: null }),
  useAutomationRuns: () => ({ data: [] }),
}));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));

const GRAPH: FlowGraph = {
  id: 'triage', label: 'Triage',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'inbox', kind: 'step', type: 'google', label: 'Inbox', config: { command: 'gmail-search', args: { query: 'is:unread' } } },
    { id: 'draft', kind: 'step', type: 'write', label: 'Draft', config: { prompt: 'Summarise {{ inbox }}' } },
    { id: 'pick', kind: 'branch', type: 'decide', label: 'Pick', outputs: ['urgent', 'later', 'skip'], config: { prompt: 'Is it urgent?' } },
    { id: 'reply', kind: 'step', label: 'Reply' },
    { id: 'park', kind: 'step', label: 'Park' },
    { id: 'plain', kind: 'step', label: 'Plain', config: { limit: 5, note: 'hand written' } },
    { id: 'ask.model', kind: 'attachment', label: 'ask.model', config: { harness: 'pi', model: null } },
    { id: 'ask', kind: 'step', label: 'Ask', config: { agent: { access: 'read-only', cwd: null, prompt: 'Read {{ inbox }}' } } },
  ],
  edges: [
    { from: 'wake', to: 'inbox', kind: 'main', port: 0, inputPort: 0 },
    { from: 'inbox', to: 'draft', kind: 'main', port: 0, inputPort: 0 },
    { from: 'draft', to: 'pick', kind: 'main', port: 0, inputPort: 0 },
    { from: 'pick', to: 'reply', kind: 'main', port: 0, inputPort: 0 },
    { from: 'pick', to: 'park', kind: 'main', port: 1, inputPort: 0 },
    { from: 'park', to: 'plain', kind: 'main', port: 0, inputPort: 0 },
    { from: 'plain', to: 'ask', kind: 'main', port: 0, inputPort: 0 },
    { from: 'ask.model', to: 'ask', kind: 'model', port: 0, inputPort: 0 },
  ],
};

const doc = (over: Partial<FlowDocument> = {}): FlowDocument => ({
  name: 'triage', form: 'split', editable: true, file: 'f', bodiesFile: null, mtimeMs: 77, label: 'Triage',
  uses: ['notify'], effectiveUses: ['notify'], graph: GRAPH, problem: null, ...over,
});

const pickNode = (id: string, graph: FlowGraph = GRAPH) => graphToFlow(graph).nodes.find((n) => n.id === id)!;

const open = (id: string, extra: { catalog?: NodeCatalog | null; doc?: FlowDocument } = {}) =>
  render(
    <Harness
      doc={extra.doc ?? doc()}
      selected={pickNode(id)}
      harnesses={[{ harness: 'pi', tiers: [{ access: 'read-only', description: 'Pi read only.' }] }]}
      catalog={'catalog' in extra ? extra.catalog : CATALOG}
    />,
  );

const sent = () => latest.current.write() as {
  name: string; label: string; uses: string[]; expectedMtimeMs: number;
  nodes: { id: string; type?: string; outputs?: string[]; config?: Record<string, unknown> }[]; edges: unknown[];
};
const sentNode = (id: string) => sent().nodes.find((n) => n.id === id)!;

afterEach(cleanup);

describe('a typed node with a catalog', () => {
  it('draws the catalog form INSTEAD of the value-only Configuration section', () => {
    open('draft');
    expect(screen.getByText('Settings')).toBeTruthy();
    expect(screen.queryByText('Configuration')).toBeNull();
    expect((screen.getByLabelText('setting prompt') as HTMLTextAreaElement).value).toBe('Summarise {{ inbox }}');
  });

  it('the draft the toolbar Save sends is the whole document: the node\'s config rebuilt, its type kept, every other node and edge untouched', () => {
    open('draft');
    fireEvent.change(screen.getByLabelText('setting prompt'), { target: { value: 'Rewrite {{ inbox }} politely' } });
    fireEvent.click(screen.getByRole('button', { name: 'add output' }));

    expect(sent().name).toBe('triage');
    expect(sent().uses).toEqual(['notify']);
    expect(sent().expectedMtimeMs).toBe(77);
    expect(sent().edges).toEqual(GRAPH.edges);
    expect(sent().nodes.map((n) => n.id)).toEqual(GRAPH.nodes.map((n) => n.id));
    expect(sentNode('draft')).toMatchObject({ type: 'write', config: { prompt: 'Rewrite {{ inbox }} politely', output: 'text' } });
    // every OTHER node is byte-identical to what came in
    for (const n of GRAPH.nodes.filter((x) => x.id !== 'draft')) expect(sentNode(n.id)).toEqual(n);
  });

  it('removing an optional setting deletes its key from what is sent', () => {
    open('inbox');
    fireEvent.click(screen.getByRole('button', { name: 'remove args' }));
    expect(sentNode('inbox').config).toEqual({ command: 'gmail-search' });
  });

  it('a required setting emptied is REPORTED against its node (which blocks the toolbar Save), names the field, and keeps the old config in the graph', () => {
    open('draft');
    fireEvent.change(screen.getByLabelText('setting prompt'), { target: { value: '' } });
    expect(screen.getByRole('alert').textContent).toBe('Prompt is required.');
    expect(latest.current.problems['draft'].lines).toEqual(['Prompt: Prompt is required.']);
    expect(sentNode('draft').config).toEqual({ prompt: 'Summarise {{ inbox }}' });

    fireEvent.change(screen.getByLabelText('setting prompt'), { target: { value: 'ok' } });
    expect(latest.current.problems['draft']).toBeUndefined();
    expect(sentNode('draft').config).toEqual({ prompt: 'ok' });
  });

  it('bad JSON in an added schema blocks the save, and fixing it sends the PARSED object', () => {
    open('draft');
    fireEvent.click(screen.getByRole('button', { name: 'add schema' }));
    fireEvent.change(screen.getByLabelText('setting schema'), { target: { value: '{"type": ' } });
    expect(latest.current.problems['draft']).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/^Not valid JSON/);

    fireEvent.change(screen.getByLabelText('setting schema'), { target: { value: '{"type":"object","required":["summary"]}' } });
    expect(sentNode('draft').config).toEqual({
      prompt: 'Summarise {{ inbox }}', schema: { type: 'object', required: ['summary'] },
    });
  });

  it('is locked, with no control, when the server said the document is not editable', () => {
    open('draft', { doc: doc({ editable: false, form: 'module' }) });
    expect(screen.queryByLabelText('setting prompt')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.getByText('Summarise {{ inbox }}')).toBeTruthy();
    expect(screen.getByText(/its wiring is code/)).toBeTruthy();
  });
});

describe('a decide node\'s choices', () => {
  const rowsBox = (n: number) => screen.getByLabelText(`choice ${n}`) as HTMLInputElement;

  it('removing a choice that has an outgoing edge is REFUSED with the reason, and the save is blocked', () => {
    open('pick');
    fireEvent.click(screen.getByRole('button', { name: 'remove choice 2' })); // "later" -> park
    expect(screen.getByRole('alert').textContent).toMatch(/"later" cannot be removed: it leads to "park"/);
    expect(latest.current.problems['pick'].choices).toMatch(/"later" cannot be removed/);
  });

  it('a choice with an edge cannot be reordered either; an edge-free one can be removed and the outputs are sent', () => {
    open('pick');
    fireEvent.click(screen.getByRole('button', { name: 'move choice 1 down' })); // "urgent" -> reply
    expect(screen.getByRole('alert').textContent).toMatch(/cannot move/);
    expect(latest.current.problems['pick']).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'move choice 1 down' })); // the rows are now [later, urgent, skip]; moving row 1 down again restores the order
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'remove choice 3' })); // "skip" has no edge
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sentNode('pick').outputs).toEqual(['urgent', 'later']);
    expect(sent().edges).toEqual(GRAPH.edges);
  });

  it('renaming a choice in place keeps its edge and is sent', () => {
    open('pick');
    fireEvent.change(rowsBox(1), { target: { value: 'act now' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sentNode('pick').outputs).toEqual(['act now', 'later', 'skip']);
  });

  it('a duplicate choice (ignoring case) is refused, even by renaming in place', () => {
    open('pick');
    fireEvent.click(screen.getByRole('button', { name: 'remove choice 3' }));
    // two remain, which is fine on its own. Now rename one to a duplicate of the other:
    fireEvent.change(rowsBox(2), { target: { value: 'URGENT' } });
    expect(screen.getByRole('alert').textContent).toMatch(/listed twice/);
    expect(latest.current.problems['pick']).toBeTruthy();
  });
});

describe('typed node without its catalog entry', () => {
  it('says the catalog is loading (null) rather than guessing a form', () => {
    open('draft', { catalog: null });
    expect(screen.getByText(/Loading the node catalog/)).toBeTruthy();
    expect(screen.queryByLabelText('setting prompt')).toBeNull();
    expect(screen.queryByText('Configuration')).toBeNull();
  });

  it('says the type is unknown to the catalog, and falls back to value-only editing', () => {
    const empty: NodeCatalog = { ...CATALOG, types: CATALOG.types.filter((t) => t.type !== 'write') };
    open('draft', { catalog: empty });
    expect(screen.getByText(/has no node type/)).toBeTruthy();
    expect(screen.getByLabelText('config prompt')).toBeTruthy();
  });
});

describe('an UNTYPED node keeps today\'s rules when a catalog is supplied', () => {
  it('offers its existing scalar values and no way to add or remove a key', () => {
    open('plain');
    expect(screen.getByText('Configuration')).toBeTruthy();
    expect(screen.getByLabelText('config limit')).toBeTruthy();
    expect(screen.getByLabelText('config note')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^add / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^remove / })).toBeNull();
    expect(screen.queryByText('Settings')).toBeNull();
  });

  it('still refuses a word in a number box, and keeps the number type', () => {
    open('plain');
    fireEvent.change(screen.getByLabelText('config limit'), { target: { value: 'many' } });
    expect((sentNode('plain').config as { limit: number }).limit).toBe(5);
    expect(screen.getByText(/holds a number \(5\)/)).toBeTruthy();
  });
});

describe('an agent step\'s prompt gets the reference picker when a catalog is supplied', () => {
  it('inserts a reference at the cursor and it lands in config.agent.prompt', () => {
    open('ask');
    const box = screen.getByLabelText('prompt') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Read  now' } });
    box.focus();
    box.setSelectionRange(5, 5);
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole('button', { name: 'insert reference into prompt' }));
    fireEvent.click(screen.getByRole('button', { name: 'inbox' }));
    expect(box.value).toBe('Read {{ inbox }} now');

    expect((sentNode('ask').config as { agent: { prompt: string } }).agent.prompt).toBe('Read {{ inbox }} now');
  });

  it('has no picker (and the plain box) when no catalog is supplied', () => {
    open('ask', { catalog: undefined });
    expect(screen.queryByRole('button', { name: 'insert reference into prompt' })).toBeNull();
    expect(screen.getByLabelText('prompt')).toBeTruthy();
  });
});
