// @vitest-environment jsdom
/**
 * The catalog-generated settings form, driven the way a person drives it. The
 * form is controlled, so the tests mount it under a small STATEFUL host that
 * also computes `problems` with the real `configFromForm` -- the same wiring the
 * inspector has -- and read the form back out, rather than asserting on internals.
 *
 * Fixture shapes are varied on purpose (a trigger-first chain, a loop body, a
 * node with no ancestors, a graph with a filter's item setting) because the
 * reference groups depend on WHERE the node sits, not on which type it is.
 */
import { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

import TypedSettings, { ChoicesEditor } from './TypedSettings';
import { choiceItems, type ChoiceItem } from '../../lib/graph-edit';
import { CATALOG, FILTER, PROBE } from '../../lib/node-catalog.fixture';
import { configFromForm, formFromConfig, type TypedForm } from '../../lib/typed-settings';
import type { AutomationRun, CatalogType, FlowDocument, FlowGraph } from '../../lib/types';

const FILES: Record<string, { path: string }[]> = {
  rules: [{ path: 'rules/important.md' }, { path: 'rules/voice.md' }],
  templates: [{ path: 'templates/reply.md' }],
};

vi.mock('../../hooks/useAutomations', () => ({
  useAutomationFiles: (_name: string, dir: string) => ({ data: FILES[dir] ?? [], error: null }),
  useAutomationRuns: () => ({ data: RUNS.current }),
}));
const RUNS: { current: Array<{ source: string; status: string; legacy?: boolean }> } = { current: [] };

afterEach(() => { cleanup(); RUNS.current = []; });

const CHAIN: FlowGraph = {
  id: 'g', label: 'g',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'inbox', kind: 'step', type: 'google', label: 'Inbox', config: { command: 'gmail-search' } },
    { id: 'probe', kind: 'step', type: 'probe', label: 'probe', config: { body: 'x', mode: 'fast' } },
  ],
  edges: [
    { from: 'wake', to: 'inbox', kind: 'main', port: 0, inputPort: 0 },
    { from: 'inbox', to: 'probe', kind: 'main', port: 0, inputPort: 0 },
  ],
};

/** wake -> each(loop); each port 1 -> probe -> back to each. */
const LOOPED: FlowGraph = {
  id: 'g', label: 'g',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'each', kind: 'loop', type: 'for-each', label: 'each', outputs: ['done', 'each'], config: { list: '{{ trigger }}' } },
    { id: 'probe', kind: 'step', type: 'probe', label: 'probe', config: { body: 'x', mode: 'fast' } },
  ],
  edges: [
    { from: 'wake', to: 'each', kind: 'main', port: 0, inputPort: 0 },
    { from: 'each', to: 'probe', kind: 'main', port: 1, inputPort: 0 },
    { from: 'probe', to: 'each', kind: 'main', port: 0, inputPort: 0 },
  ],
};

const docOf = (graph: FlowGraph): FlowDocument => ({
  name: 'canary', form: 'split', editable: true, file: 'f', bodiesFile: null, mtimeMs: 1, label: 'c', uses: [], effectiveUses: [], graph, problem: null,
});

const RUN: AutomationRun = {
  runId: 'p1', source: 'preview', task: null,
  record: { status: 'complete', startedAt: null, updatedAt: '', nodes: {} },
  outputs: {
    runId: 'p1',
    nodes: {
      wake: { outcome: 'ok', at: '', output: { mails: [{ from: 'a@x.com' }] } },
      inbox: { outcome: 'ok', at: '', output: { count: 2 } },
    },
  },
};

interface HostProps {
  type?: CatalogType;
  initial: Record<string, unknown>;
  graph?: FlowGraph;
  nodeId?: string;
  editing?: boolean;
  run?: AutomationRun | null;
  onForm?: (form: TypedForm) => void;
}

function Host({ type = PROBE, initial, graph = CHAIN, nodeId = 'probe', editing = true, run = null, onForm }: HostProps) {
  const [form, setForm] = useState<TypedForm>(() => formFromConfig(type, initial));
  const problems = configFromForm(type, form, CATALOG.conditionOps).problems;
  const node = graph.nodes.find((n) => n.id === nodeId)!;
  return (
    <TypedSettings
      doc={docOf(graph)}
      node={node}
      type={type}
      catalog={CATALOG}
      run={run}
      form={form}
      onChange={(next) => { setForm(next); onForm?.(next); }}
      problems={problems}
      editing={editing}
    />
  );
}

const ALL = {
  body: 'hello', mode: 'slow', tag: 't', retries: 2, dry: true, rules: 'rules/voice.md',
  values: { a: '{{ inbox.count }}' }, when: [{ left: '{{ a }}', op: 'equals', right: 'x' }], shape: { type: 'object' },
};

describe('one control per setting kind', () => {
  it('renders each kind with its own control and current value', () => {
    render(<Host initial={ALL} />);
    expect((screen.getByLabelText('setting body') as HTMLTextAreaElement).tagName).toBe('TEXTAREA');
    expect((screen.getByLabelText('setting body') as HTMLTextAreaElement).value).toBe('hello');
    expect((screen.getByLabelText('setting tag') as HTMLInputElement).value).toBe('t');
    expect((screen.getByLabelText('setting retries') as HTMLInputElement).value).toBe('2');
    expect(screen.getByLabelText('setting dry').getAttribute('aria-checked')).toBe('true');
    const mode = screen.getByLabelText('setting mode') as HTMLSelectElement;
    expect([...mode.options].map((o) => o.value)).toEqual(['fast', 'slow']);
    expect(mode.value).toBe('slow');
    const file = screen.getByLabelText('setting rules') as HTMLSelectElement;
    expect([...file.options].map((o) => o.value)).toEqual(['', 'rules/important.md', 'rules/voice.md', 'templates/reply.md']);
    expect(file.value).toBe('rules/voice.md');
    expect((screen.getByLabelText('values 1 name') as HTMLInputElement).value).toBe('a');
    expect((screen.getByLabelText('values 1 value') as HTMLInputElement).value).toBe('{{ inbox.count }}');
    expect((screen.getByLabelText('when 1 left') as HTMLInputElement).value).toBe('{{ a }}');
    expect((screen.getByLabelText('when 1 operator') as HTMLSelectElement).value).toBe('equals');
    expect((screen.getByLabelText('when 1 right') as HTMLInputElement).value).toBe('x');
    expect((screen.getByLabelText('setting shape') as HTMLTextAreaElement).value).toContain('"type": "object"');
  });

  it('a file that is no longer in rules/ or templates/ stays selected and says it was not found', () => {
    render(<Host initial={{ ...ALL, rules: 'rules/gone.md' }} />);
    const file = screen.getByLabelText('setting rules') as HTMLSelectElement;
    expect(file.value).toBe('rules/gone.md');
    expect([...file.options].some((o) => o.textContent === 'rules/gone.md (not found)')).toBe(true);
  });

  it('typing into each control updates the form it hands back', () => {
    const seen: TypedForm[] = [];
    render(<Host initial={ALL} onForm={(f) => seen.push(f)} />);
    fireEvent.change(screen.getByLabelText('setting retries'), { target: { value: '9' } });
    fireEvent.click(screen.getByLabelText('setting dry'));
    fireEvent.change(screen.getByLabelText('setting mode'), { target: { value: 'fast' } });
    const last = seen[seen.length - 1];
    expect(last['retries']).toBe('9');
    expect(last['dry']).toBe(false);
    expect(last['mode']).toBe('fast');
  });
});

describe('optional and required settings', () => {
  it('an optional setting can be added and removed; the key set is the type\'s, so nothing else is offered', () => {
    render(<Host initial={{ body: 'b', mode: 'fast' }} />);
    expect(screen.queryByLabelText('setting tag')).toBeNull();
    const offered = screen.getAllByRole('button', { name: /^add / }).map((b) => b.getAttribute('aria-label'));
    expect(offered).toEqual(['add tag', 'add retries', 'add dry', 'add rules', 'add values', 'add when', 'add shape']);

    fireEvent.click(screen.getByRole('button', { name: 'add tag' }));
    expect(screen.getByLabelText('setting tag')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'add tag' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'remove tag' }));
    expect(screen.queryByLabelText('setting tag')).toBeNull();
    expect(screen.getByRole('button', { name: 'add tag' })).toBeTruthy();
  });

  it('a required setting has no Remove, and is marked', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', tag: 't' }} />);
    expect(screen.queryByRole('button', { name: 'remove body' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'remove mode' })).toBeNull();
    expect(screen.getByRole('button', { name: 'remove tag' })).toBeTruthy();
    expect(screen.getAllByTitle('required')).toHaveLength(2);
  });

  it('a required setting missing from the file is drawn so it can be filled in, and named as a problem', () => {
    render(<Host initial={{ mode: 'fast' }} />);
    expect(screen.getByText('Body is required.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Set Body/ }));
    fireEvent.change(screen.getByLabelText('setting body'), { target: { value: 'now set' } });
    expect(screen.queryByText('Body is required.')).toBeNull();
  });
});

describe('problems sit beside their field', () => {
  it('a word in a number box, and an empty required template, are each shown at their own field', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', retries: 2 }} />);
    fireEvent.change(screen.getByLabelText('setting retries'), { target: { value: 'three' } });
    fireEvent.change(screen.getByLabelText('setting body'), { target: { value: '  ' } });
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent);
    expect(alerts).toEqual(['Body is required.', '"three" is not a number.']);
    // fixing one clears exactly that one
    fireEvent.change(screen.getByLabelText('setting retries'), { target: { value: '3' } });
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['Body is required.']);
  });

  it('bad JSON in a json-schema box shows the parse error, and valid JSON clears it', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', shape: { type: 'object' } }} />);
    fireEvent.change(screen.getByLabelText('setting shape'), { target: { value: '{"type": ' } });
    expect(screen.getByRole('alert').textContent).toMatch(/^Not valid JSON: /);
    fireEvent.change(screen.getByLabelText('setting shape'), { target: { value: '{"type": "array"}' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('conditions rows', () => {
  const opSelect = () => screen.getByLabelText('when 1 operator') as HTMLSelectElement;

  it('offers the catalog operators, and shapes the right side by the operator\'s operand', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', when: [{ left: '{{ a }}', op: 'exists' }] }} />);
    expect([...opSelect().options].map((o) => o.textContent)).toEqual([
      '-- operator --', 'exists', 'equals', 'is greater than', 'is the Nth weekday of its month', 'is today',
    ]);
    // none: no right box at all
    expect(screen.queryByLabelText('when 1 right')).toBeNull();

    fireEvent.change(opSelect(), { target: { value: 'equals' } });
    expect((screen.getByLabelText('when 1 right') as HTMLInputElement).placeholder).toBe('value');

    fireEvent.change(opSelect(), { target: { value: 'gt' } });
    expect((screen.getByLabelText('when 1 right') as HTMLInputElement).placeholder).toBe('a number');

    fireEvent.change(opSelect(), { target: { value: 'nthWeekdayOfMonth' } });
    expect((screen.getByLabelText('when 1 right') as HTMLInputElement).placeholder).toBe('numbers 1-5, comma separated');

    fireEvent.change(opSelect(), { target: { value: 'isToday' } });
    expect(screen.queryByLabelText('when 1 right')).toBeNull();
  });

  it('changing the operator drops the old operand instead of carrying it into a shape it was not written for', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', when: [{ left: '{{ a }}', op: 'equals', right: 'hello' }] }} />);
    fireEvent.change(opSelect(), { target: { value: 'gt' } });
    expect((screen.getByLabelText('when 1 right') as HTMLInputElement).value).toBe('');
  });

  it('adds and removes rows, and a row with no operator is a problem', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', when: [{ left: '{{ a }}', op: 'exists' }] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    expect(screen.getByLabelText('when 2 left')).toBeTruthy();
    expect(screen.getByText(/Condition 2: say what to test/)).toBeTruthy();
    expect(screen.getByText(/Condition 2: pick an operator/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'remove when 2' }));
    expect(screen.queryByLabelText('when 2 left')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    // removing the last row is a problem, never a silent empty list
    fireEvent.click(screen.getByRole('button', { name: 'remove when 1' }));
    expect(screen.getByText('Add at least one condition.')).toBeTruthy();
  });
});

describe('fields rows', () => {
  it('adds a row, refuses an unusable or repeated name, and removes a row', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', values: { a: '1' } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    expect(screen.getByText(/Field 2: "" is not a usable name/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('values 2 name'), { target: { value: 'a' } });
    expect(screen.getByText(/Field 2: "a" is used twice/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('values 2 name'), { target: { value: 'b-2' } });
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'remove values 1' }));
    expect((screen.getByLabelText('values 1 name') as HTMLInputElement).value).toBe('b-2');
  });
});

describe('fields row layout (jsdom has no layout; a browser is needed to see the pixels)', () => {
  it('the name input carries no width of its own: a fixed wrapper does, so w-full cannot fight w-28', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', values: { a: '1' } }} />);
    const name = screen.getByLabelText('values 1 name');
    expect(name.className).not.toMatch(/(^|\s)w-28(\s|$)/);
    expect(name.parentElement!.className).toMatch(/(^|\s)w-28(\s|$)/);
    expect(name.parentElement!.className).toContain('shrink-0');
  });

  it('the value column is flexible and cannot collapse below a usable width', () => {
    render(<Host initial={{ body: 'b', mode: 'fast', values: { a: '1' } }} />);
    const col = screen.getByLabelText('values 1 value').closest('div.flex-1')!;
    expect(col.className).toMatch(/min-w-\[\d+rem\]/);
    expect(col.parentElement!.className).toContain('flex-wrap');
  });
});

describe('read-only rendering (the server said the document is not editable)', () => {
  it('shows values and offers no control at all', () => {
    render(<Host initial={ALL} editing={false} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('hello')).toBeTruthy();
    expect(screen.getByText('Rules file')).toBeTruthy();
  });
});

describe('Insert reference', () => {
  const openPicker = (field: string) => fireEvent.click(screen.getByRole('button', { name: `insert reference into ${field}` }));
  const pick = (label: string) => fireEvent.click(within(screen.getByRole('dialog', { name: 'insert reference' })).getByRole('button', { name: label }));

  /** A person puts the caret somewhere, then clicks the "@" button: the box loses focus but keeps the caret. */
  const placeCaret = (box: HTMLTextAreaElement | HTMLInputElement, start: number, end = start) => {
    box.focus();
    box.setSelectionRange(start, end);
    fireEvent.blur(box);
  };

  it('inserts {{ path }} at the cursor, not at the end, and leaves the cursor after it', () => {
    render(<Host initial={{ body: 'x', mode: 'fast' }} run={RUN} />);
    const box = screen.getByLabelText('setting body') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Count:  mails' } });
    placeCaret(box, 7);

    openPicker('setting body');
    pick('count');

    expect(box.value).toBe('Count: {{ inbox.count }} mails');
    expect(box.selectionStart).toBe(7 + '{{ inbox.count }}'.length);
    expect(box.selectionEnd).toBe(box.selectionStart);
    // the picker closes after a pick, and the box has its focus back
    expect(screen.queryByRole('dialog', { name: 'insert reference' })).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it('replaces the selected text', () => {
    render(<Host initial={{ body: 'x', mode: 'fast' }} run={RUN} />);
    const box = screen.getByLabelText('setting body') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Hi NAME!' } });
    placeCaret(box, 3, 7);
    openPicker('setting body');
    pick('mails[0].from');
    expect(box.value).toBe('Hi {{ trigger.mails[0].from }}!');
  });

  it('uses the caret the person LEFT, even when the browser reports 0 for a box that lost focus', () => {
    // The journey run found references landing at position 0. A blurred box is not
    // guaranteed to keep reporting its caret, so the field remembers it itself.
    render(<Host initial={{ body: 'hello world', mode: 'fast' }} run={RUN} />);
    const box = screen.getByLabelText('setting body') as HTMLTextAreaElement;
    placeCaret(box, 5);
    Object.defineProperty(box, 'selectionStart', { configurable: true, get: () => 0 });
    Object.defineProperty(box, 'selectionEnd', { configurable: true, get: () => 0 });
    openPicker('setting body');
    pick('count');
    expect(box.value).toBe('hello{{ inbox.count }} world');
  });

  it('appends when the box was never touched, instead of trusting a caret of 0', () => {
    render(<Host initial={{ body: 'hello world', mode: 'fast' }} run={RUN} />);
    const box = screen.getByLabelText('setting body') as HTMLTextAreaElement;
    Object.defineProperty(box, 'selectionStart', { configurable: true, get: () => 0 });
    Object.defineProperty(box, 'selectionEnd', { configurable: true, get: () => 0 });
    openPicker('setting body');
    pick('count');
    expect(box.value).toBe('hello world{{ inbox.count }}');
  });

  describe('previous.<node>', () => {
    const previousShown = () => screen.queryByText('Last successful run') !== null;

    it('is not offered before any run finished ok -- the reference would fail the first time it ran', () => {
      RUNS.current = [{ source: 'preview', status: 'complete' }, { source: 'live', status: 'failed' }, { source: 'live', status: 'complete', legacy: true }];
      render(<Host initial={{ body: 'x', mode: 'fast' }} run={RUN} />);
      openPicker('setting body');
      expect(previousShown()).toBe(false);
    });

    it('is offered once a live run in the run folder finished ok', () => {
      RUNS.current = [{ source: 'live', status: 'complete' }];
      render(<Host initial={{ body: 'x', mode: 'fast' }} run={RUN} />);
      openPicker('setting body');
      expect(previousShown()).toBe(true);
    });
  });

  it('works in a single-line row too (a condition\'s left side)', () => {
    render(<Host initial={{ body: 'x', mode: 'fast', when: [{ left: '', op: 'exists' }] }} run={RUN} />);
    openPicker('when 1 left');
    pick('inbox');
    expect((screen.getByLabelText('when 1 left') as HTMLInputElement).value).toBe('{{ inbox }}');
  });

  it('lists ONLY ancestors: a node upstream of nothing sees the trigger and dates, not its descendants', () => {
    render(<Host initial={{ body: 'x', mode: 'fast' }} graph={CHAIN} nodeId="inbox" type={PROBE} run={RUN} />);
    openPicker('setting body');
    const dialog = screen.getByRole('dialog', { name: 'insert reference' });
    expect(within(dialog).getByRole('button', { name: 'trigger' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'probe' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'count' })).toBeNull();
  });

  it('offers item ONLY inside a loop body', () => {
    const { unmount } = render(<Host initial={{ body: 'x', mode: 'fast' }} graph={LOOPED} nodeId="probe" />);
    openPicker('setting body');
    expect(within(screen.getByRole('dialog', { name: 'insert reference' })).getByRole('button', { name: 'item' })).toBeTruthy();
    unmount();

    render(<Host initial={{ body: 'x', mode: 'fast' }} graph={CHAIN} nodeId="probe" />);
    openPicker('setting body');
    expect(within(screen.getByRole('dialog', { name: 'insert reference' })).queryByRole('button', { name: 'item' })).toBeNull();
  });

  it('offers item for the setting a type binds an item to, and not for its other settings', () => {
    const filterGraph: FlowGraph = {
      ...CHAIN,
      nodes: CHAIN.nodes.map((n) => (n.id === 'probe'
        ? { id: 'probe', kind: 'step' as const, type: 'filter', label: 'probe', config: { list: '{{ inbox }}', combinator: 'and', conditions: [{ left: '{{ item }}', op: 'exists' }] } }
        : n)),
    };
    render(<Host type={FILTER} initial={{ list: '{{ inbox }}', combinator: 'and', conditions: [{ left: '{{ item }}', op: 'exists' }] }} graph={filterGraph} />);

    openPicker('conditions 1 left');
    expect(within(screen.getByRole('dialog', { name: 'insert reference' })).getByRole('button', { name: 'item' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'close references' }));

    openPicker('setting list');
    expect(within(screen.getByRole('dialog', { name: 'insert reference' })).queryByRole('button', { name: 'item' })).toBeNull();
  });

  it('lists file "<path>" for rules/ and templates/ files', () => {
    render(<Host initial={{ body: 'x', mode: 'fast' }} />);
    openPicker('setting body');
    const dialog = screen.getByRole('dialog', { name: 'insert reference' });
    for (const p of ['rules/important.md', 'rules/voice.md', 'templates/reply.md']) {
      expect(within(dialog).getByRole('button', { name: p })).toBeTruthy();
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'rules/voice.md' }));
    expect((screen.getByLabelText('setting body') as HTMLTextAreaElement).value).toContain('{{ file "rules/voice.md" }}');
  });

  it('the filter box narrows the list', () => {
    render(<Host initial={{ body: 'x', mode: 'fast' }} run={RUN} />);
    openPicker('setting body');
    fireEvent.change(screen.getByLabelText('filter references'), { target: { value: 'inbox.count' } });
    const dialog = screen.getByRole('dialog', { name: 'insert reference' });
    expect(within(dialog).getByRole('button', { name: 'count' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'today' })).toBeNull();
  });
});

function ChoicesHost({ outputs, refusal = null }: { outputs: string[]; refusal?: string | null }) {
  const [rows, setRows] = useState<ChoiceItem[]>(choiceItems(outputs));
  return (
    <>
      <ChoicesEditor choices={rows} onChange={setRows} refusal={refusal} />
      <output aria-label="rows">{JSON.stringify(rows)}</output>
    </>
  );
}

describe('ChoicesEditor', () => {
  const rowsOut = () => JSON.parse(screen.getByLabelText('rows').textContent ?? '[]') as ChoiceItem[];

  it('edits, adds, moves and removes rows, keeping each row\'s ORIGINAL index so a removal cannot pass for a rename', () => {
    render(<ChoicesHost outputs={['a', 'b', 'c']} />);
    fireEvent.change(screen.getByLabelText('choice 2'), { target: { value: 'bee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add choice' }));
    fireEvent.click(screen.getByRole('button', { name: 'move choice 3 up' }));
    fireEvent.click(screen.getByRole('button', { name: 'remove choice 1' }));
    expect(rowsOut()).toEqual([
      { text: 'c', from: 2 },
      { text: 'bee', from: 1 },
      { text: '', from: null },
    ]);
  });

  it('cannot move the first row up or the last row down', () => {
    render(<ChoicesHost outputs={['a', 'b']} />);
    expect((screen.getByRole('button', { name: 'move choice 1 up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'move choice 2 down' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the refusal it is handed beside the list', () => {
    render(<ChoicesHost outputs={['a', 'b']} refusal={'"a" cannot be removed: it leads to "x".'} />);
    expect(screen.getByRole('alert').textContent).toContain('cannot be removed');
  });
});
