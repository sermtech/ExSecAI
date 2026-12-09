// @vitest-environment jsdom
/**
 * The "resolves to" line under template boxes, mounted the way the inspector mounts
 * it (TypedSettings and the agent prompt), with the endpoint mocked at the fetcher.
 * Timers are faked so the 400 ms pause is exact.
 */
import { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

import TypedSettings, { AgentPromptField } from './TypedSettings';
import { resolveTemplateText, type ResolveAnswer } from '../../lib/api/automations.around';
import { ApiError } from '../../lib/api/base';
import { referenceHighlight } from '../../lib/reference-highlight';
import { CATALOG, PROBE } from '../../lib/node-catalog.fixture';
import { formFromConfig, type TypedForm } from '../../lib/typed-settings';
import type { AutomationRun, FlowDocument, FlowGraph } from '../../lib/types';

vi.mock('../../hooks/useAutomations', () => ({
  useAutomationFiles: () => ({ data: [], error: null }),
  useAutomationRuns: () => ({ data: [] }),
}));
vi.mock('../../lib/api/automations.around', () => ({ resolveTemplateText: vi.fn() }));
const fetcher = vi.mocked(resolveTemplateText);

const GRAPH: FlowGraph = {
  id: 'g', label: 'g',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'probe', kind: 'step', type: 'probe', label: 'probe', config: { body: 'x', mode: 'fast' } },
  ],
  edges: [{ from: 'wake', to: 'probe', kind: 'main', port: 0, inputPort: 0 }],
};
const DRAFT: FlowGraph = {
  ...GRAPH,
  nodes: [...GRAPH.nodes, { id: 'fresh', kind: 'step', type: 'probe', label: 'fresh', config: {} }],
};

const docOf = (graph: FlowGraph, form: FlowDocument['form'] = 'split'): FlowDocument => ({
  name: 'canary', form, editable: true, file: 'f', bodiesFile: null, mtimeMs: 1, label: 'c', uses: [], effectiveUses: [], graph, problem: null,
});

const RUN: AutomationRun = {
  runId: 'r1', source: 'live', task: null,
  record: { status: 'complete', startedAt: '2026-09-29T07:00:00Z', updatedAt: '', nodes: {} },
  outputs: { runId: 'r1', nodes: { wake: { outcome: 'ok', at: '', output: { n: 3 } } } },
};

const okAnswer = (rendered: string, extra: Partial<Extract<ResolveAnswer, { ok: true }>> = {}): ResolveAnswer =>
  ({ ok: true, value: rendered, rendered, approximate: false, refs: [], source: 'live', runId: 'r1', ...extra });
const errAnswer = (kind: 'template' | 'no-data' | 'unavailable', message: string): ResolveAnswer =>
  ({ ok: false, error: { kind, message }, refs: [], source: 'preview', runId: 'r1' });

beforeEach(() => { vi.useFakeTimers(); fetcher.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); referenceHighlight.clear(); });

function Prompt({ initial, run = RUN, graph = GRAPH, form }: { initial: string; run?: AutomationRun | null; graph?: FlowGraph; form?: FlowDocument['form'] }) {
  const [value, setValue] = useState(initial);
  return (
    <AgentPromptField
      doc={docOf(graph, form)}
      node={graph.nodes.find((n) => n.id === 'probe')!}
      catalog={CATALOG}
      run={run}
      value={value}
      onChange={setValue}
    />
  );
}

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
const line = () => screen.queryByTestId('resolves-to');

describe('the resolves-to line', () => {
  it('shows the rendered value after the pause, with a live-run badge', async () => {
    fetcher.mockResolvedValue(okAnswer('You have 3'));
    render(<Prompt initial="You have {{ wake.n }}" />);
    expect(fetcher).not.toHaveBeenCalled();
    await settle();
    expect(line()?.textContent).toContain('resolves to: You have 3');
    expect(line()?.textContent).toContain('from live run 2026-09-29T07:00:00Z');
    expect(fetcher.mock.calls[0][0]).toBe('canary');
    expect(fetcher.mock.calls[0][1]).toMatchObject({ runId: 'r1', nodeId: 'probe', text: 'You have {{ wake.n }}' });
  });

  it('labels a preview answer "from preview"', async () => {
    fetcher.mockResolvedValue(okAnswer('v', { source: 'preview' }));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    expect(line()?.textContent).toContain('from preview');
  });

  it('marks an approximate value and says what was cut', async () => {
    fetcher.mockResolvedValue(okAnswer('body...', { approximate: true, cut: 'string cut at 4000 characters' }));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    expect(line()?.textContent).toContain('approximate (string cut at 4000 characters)');
  });

  it('cuts a long value and expands it on "show all"', async () => {
    const long = 'x'.repeat(500);
    fetcher.mockResolvedValue(okAnswer(long));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    expect(line()?.textContent).not.toContain('x'.repeat(200));
    fireEvent.click(screen.getByRole('button', { name: 'show all 500' }));
    expect(line()?.textContent).toContain(long);
    fireEvent.click(screen.getByRole('button', { name: 'hide' }));
    expect(line()?.textContent).not.toContain(long);
  });

  it.each([
    ['template', 'Your text has a mistake: {{ wake.nn }}: no key "nn" (has: n)'],
    ['no-data', 'No data in this run: probe was blocked'],
    ['unavailable', 'Not recorded in this run: item is not recorded'],
  ] as const)('says a %s error in plain words, keeping the resolver message', async (kind, expected) => {
    fetcher.mockResolvedValue(errAnswer(kind, expected.slice(expected.indexOf(': ') + 2)));
    render(<Prompt initial="{{ wake.nn }}" />);
    await settle();
    expect(line()?.textContent).toContain(expected);
  });

  it('explains an HTTP failure instead of staying blank', async () => {
    fetcher.mockRejectedValue(new ApiError(422, '{}'));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    expect(screen.getByRole('status').textContent).toContain('recorded no values');
  });

  it('asks for a run instead of asking the server when none is selected', async () => {
    render(<Prompt initial="{{ wake.n }}" run={null} />);
    await settle();
    expect(line()?.textContent).toBe('Pick a run to see values here.');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not ask about a run that recorded no values', async () => {
    render(<Prompt initial="{{ wake.n }}" run={{ ...RUN, outputs: null }} />);
    await settle();
    expect(line()?.textContent).toContain('recorded no values');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('shows nothing, and asks nothing, for text with no reference', async () => {
    render(<Prompt initial="plain words" />);
    await settle();
    expect(line()).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('shows nothing for a workflow document, which has no resolve route', async () => {
    render(<Prompt initial="{{ wake.n }}" form="workflow" />);
    await settle();
    expect(line()).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends the page draft graph, so a node that exists only in the draft resolves', async () => {
    fetcher.mockResolvedValue(okAnswer('v'));
    render(<Prompt initial="{{ fresh.x }}" graph={DRAFT} />);
    await settle();
    const sent = fetcher.mock.calls[0][1].graph;
    expect(sent?.nodes.map((n) => n.id)).toEqual(['wake', 'probe', 'fresh']);
  });

  it('typing debounces to one request for the final text and keeps typing responsive', async () => {
    fetcher.mockResolvedValue(okAnswer('v'));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    fetcher.mockClear();
    const box = screen.getByLabelText('prompt') as HTMLTextAreaElement;
    for (const t of ['{{ wake.n }}a', '{{ wake.n }}ab', '{{ wake.n }}abc']) {
      fireEvent.change(box, { target: { value: t } });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    }
    expect(box.value).toBe('{{ wake.n }}abc');
    expect(fetcher).not.toHaveBeenCalled();
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].text).toBe('{{ wake.n }}abc');
  });
});

describe('under a typed node', () => {
  function Typed() {
    const [form, setForm] = useState<TypedForm>(() => formFromConfig(PROBE, { body: 'Hi {{ wake.n }}', mode: 'fast' }));
    return (
      <TypedSettings
        doc={docOf(GRAPH)} node={GRAPH.nodes[1]} type={PROBE} catalog={CATALOG} run={RUN}
        form={form} onChange={setForm} problems={{}} editing
      />
    );
  }

  it('every template setting gets its own line, and non-template settings get none', async () => {
    fetcher.mockResolvedValue(okAnswer('Hi 3'));
    render(<Typed />);
    await settle();
    expect(screen.getAllByTestId('resolves-to')).toHaveLength(1);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ nodeId: 'probe', text: 'Hi {{ wake.n }}' });
  });
});

describe('wrapping (jsdom has no layout; a browser is needed to see the pixels)', () => {
  it('the line takes the width of its column and wraps long words, so it can never be one character per line', async () => {
    fetcher.mockResolvedValue(okAnswer('a'.repeat(300)));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    const line = screen.getByTestId('resolves-to');
    expect(line.className).toContain('min-w-0');
    expect(line.className).toContain('max-w-full');
    expect(line.className).toContain('[overflow-wrap:anywhere]');
  });
});

describe('the references list', () => {
  const REFS = [
    { expr: 'wake.n', from: 'wake', root: 'wake' },
    { expr: 'item', from: null, root: 'item' },
  ];

  it('lights the source node on hover and clears on leave; a source-less ref is not a chip target', async () => {
    fetcher.mockResolvedValue(okAnswer('v', { refs: REFS }));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    const chip = screen.getByRole('button', { name: 'highlight wake on the canvas: wake.n' });
    fireEvent.mouseEnter(chip);
    expect(referenceHighlight.stateOf('wake')).toBe('on');
    expect(referenceHighlight.stateOf('probe')).toBe('dim');
    fireEvent.mouseLeave(chip);
    expect(referenceHighlight.stateOf('wake')).toBeNull();
    expect(screen.queryByRole('button', { name: /: item$/ })).toBeNull();
  });

  it('does the same on keyboard focus and blur', async () => {
    fetcher.mockResolvedValue(okAnswer('v', { refs: REFS }));
    render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    const chip = screen.getByRole('button', { name: 'highlight wake on the canvas: wake.n' });
    fireEvent.focus(chip);
    expect(referenceHighlight.stateOf('wake')).toBe('on');
    fireEvent.blur(chip);
    expect(referenceHighlight.stateOf('wake')).toBeNull();
  });

  it('clears the highlight if the chip goes away while hovered', async () => {
    fetcher.mockResolvedValue(okAnswer('v', { refs: REFS }));
    const { unmount } = render(<Prompt initial="{{ wake.n }}" />);
    await settle();
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'highlight wake on the canvas: wake.n' }));
    unmount();
    expect(referenceHighlight.stateOf('wake')).toBeNull();
  });
});
