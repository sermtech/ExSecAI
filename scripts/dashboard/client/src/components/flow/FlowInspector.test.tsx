// @vitest-environment jsdom
/**
 * THE WRITE PATH, from the one end a person touches.
 *
 * `/automations` could show an automation and not change one. This suite pins
 * the smallest useful part of making it editable -- an agent step's
 * configuration -- and the four things that are easy to get wrong about it:
 *
 *   (a) a document the SERVER said is not editable offers no control at all,
 *   (b) a save sends the MODEL ATTACHMENT rewritten, not a picked field list,
 *   (c) a push that lands on a dirty draft keeps the draft and says so,
 *   (d) a push that lands on a clean one is adopted without a word.
 *
 * (b) is the one with teeth. Harness and model live on the `model` ATTACHMENT
 * joined by a `model` edge, not on the step -- so a save that rewrote the step
 * would look completely correct and change nothing the engine reads.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { Harness } from './draft-harness.fixture';
import { latest } from './draft-harness.probe.fixture';
import { graphToFlow } from '../../lib/flow-graph';
import type { AgentHarnessInfo, FlowDocument, FlowGraph, ModelInfo } from '../../lib/types';

/**
 * The panel links to the workflow editor, so every render needs a router.
 * Wrapping `render` once beats threading a wrapper through thirteen call sites.
 */
const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

const MODELS: ModelInfo[] = [
  { provider: 'openai', id: 'gpt-x', name: 'GPT X', api: 'openai-completions', reasoning: false },
];
vi.mock('../../hooks/useModels', () => ({
  useModels: () => ({ models: MODELS, isLoading: false }),
}));

const HARNESSES: AgentHarnessInfo[] = [
  {
    harness: 'pi',
    tiers: [
      { access: 'read-only', description: 'Pi runs with its write tools withheld.' },
      { access: 'full', description: 'Pi may write files and run shell commands.' },
    ],
  },
  {
    harness: 'claude-code',
    tiers: [
      { access: 'read-only', description: 'Claude Code runs in plan mode.' },
      { access: 'full', description: 'Claude Code may edit files and run commands.' },
    ],
  },
];

const graphWith = (prompt: string): FlowGraph => ({
  id: 'canary',
  label: 'Credential canary',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'review.model', kind: 'attachment', label: 'review.model', config: { harness: 'pi', model: null } },
    { id: 'review', kind: 'step', label: 'Review', config: { agent: { access: 'read-only', cwd: null, prompt } } },
  ],
  edges: [
    { from: 'wake', to: 'review', kind: 'main', port: 0, inputPort: 0 },
    { from: 'review.model', to: 'review', kind: 'model', port: 0, inputPort: 0 },
  ],
});

const GRAPH = graphWith('Read the notes.');

const doc = (over: Partial<FlowDocument> = {}): FlowDocument => ({
  name: 'canary',
  form: 'split',
  editable: true,
  file: 'E:/data/AUTOMATIONS/canary/graph.json',
  bodiesFile: null,
  mtimeMs: 42,
  label: 'Credential canary',
  uses: ['notify'],
  effectiveUses: ['notify'],
  graph: GRAPH,
  problem: null,
  ...over,
});

/** The step as the canvas hands it over: a real React Flow node. */
const selectedStep = (graph: FlowGraph = GRAPH) =>
  graphToFlow(graph).nodes.find((n) => n.id === 'review')!;

afterEach(cleanup);

describe('what the automation MAY DO reads the EFFECTIVE uses, not the declaration', () => {
  it('a typed-only automation (declared uses empty) lists what its nodes derive, not "Nothing"', () => {
    render(<Harness doc={doc({ uses: [], effectiveUses: ['notify', 'file:read'] })} selected={null} harnesses={HARNESSES} />);
    expect(screen.queryByText(/It declares no outward action/)).toBeNull();
    expect(screen.getByText('notify')).toBeTruthy();
    expect(screen.getByText('file:read')).toBeTruthy();
  });

  it('says "Nothing" only when the EFFECTIVE list is empty', () => {
    render(<Harness doc={doc({ uses: [], effectiveUses: [] })} selected={null} harnesses={HARNESSES} />);
    expect(screen.getByText(/Nothing\./)).toBeTruthy();
  });

  it('says the list is the SAVED version while the canvas holds an unsaved draft', () => {
    render(<Harness doc={doc({ uses: [], effectiveUses: [] })} selected={null} harnesses={HARNESSES} unsavedDraft />);
    expect(screen.getByText(/reflects the saved file/)).toBeTruthy();
  });

  it('says nothing about a draft when there is none', () => {
    render(<Harness doc={doc({ uses: [], effectiveUses: [] })} selected={null} harnesses={HARNESSES} />);
    expect(screen.queryByText(/reflects the saved file/)).toBeNull();
  });

  it('still SAVES the declared uses verbatim: derived entries are never written into graph.json', () => {
    render(<Harness doc={doc({ uses: [], effectiveUses: ['notify'] })} selected={selectedStep()} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('harness'), { target: { value: 'claude-code' } });
    expect((latest.current.write() as { uses: string[] }).uses).toEqual([]);
  });
});

describe('an agent step the server says is NOT editable', () => {
  it('offers no control -- the values are shown with their reason instead', () => {
    render(<Harness doc={doc({ editable: false, form: 'module' })} selected={selectedStep()} harnesses={HARNESSES} />);

    expect(screen.queryByLabelText('prompt')).toBeNull();
    expect(screen.queryByLabelText('harness')).toBeNull();
    expect(screen.queryByLabelText('working directory')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();

    // The locked rendering is unchanged: the value, and the server's own prose.
    expect(screen.getByText('pi')).toBeTruthy();
    expect(screen.getByText('Pi runs with its write tools withheld.')).toBeTruthy();
    expect(screen.getByText(/its wiring is code/)).toBeTruthy();
  });
});

describe('an agent step on an editable document', () => {
  it('sends the MODEL ATTACHMENT rewritten, the step config rewritten, and the mtime it read', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);

    fireEvent.change(screen.getByLabelText('harness'), { target: { value: 'claude-code' } });
    // The picker starts on "no pin"; open it and choose a real model.
    fireEvent.click(screen.getByText('Use global default'));
    fireEvent.click(screen.getByText('GPT X'));


    expect(latest.current.write()).toEqual({
      name: 'canary',
      label: 'Credential canary',
      uses: ['notify'],
      nodes: [
        { id: 'wake', kind: 'trigger', label: 'wake' },
        {
          id: 'review.model', kind: 'attachment', label: 'review.model',
          config: { harness: 'claude-code', model: 'openai/gpt-x' },
        },
        {
          id: 'review', kind: 'step', label: 'Review',
          config: { agent: { access: 'read-only', cwd: null, prompt: 'Read the notes.' } },
        },
      ],
      edges: GRAPH.edges,
      expectedMtimeMs: 42,
    });
  });

  it('keeps every key it does not own rather than picking a field list', () => {
    // The `flowToWorkflow` trap, in the other direction: a field absent from a
    // pick-list is DESTROYED on the next save and nobody finds out.
    const withExtras: FlowGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((n) =>
        n.id === 'review'
          ? { ...n, canFail: true, config: { agent: { access: 'read-only', cwd: null, prompt: 'p', timeoutMinutes: 30 } } }
          : n),
    };
    render(<Harness doc={doc({ graph: withExtras })} selected={selectedStep(withExtras)} harnesses={HARNESSES} />);

    fireEvent.change(screen.getByLabelText('working directory'), { target: { value: 'E:/repo' } });

    const sent = latest.current.write() as { nodes: { id: string; canFail?: boolean; config?: Record<string, unknown> }[] };
    const step = sent.nodes.find((n) => n.id === 'review')!;
    expect(step.canFail).toBe(true);
    expect(step.config!['agent']).toEqual({
      access: 'read-only', cwd: 'E:/repo', prompt: 'p', timeoutMinutes: 30,
    });
  });

  it('passes `uses` through VERBATIM -- the server refuses ANY difference', () => {
    // `uses` is permission-bearing and enforced fail-closed at the call, so the
    // endpoint 409s on a declaration that differs from disk IN EITHER
    // DIRECTION. A canvas that sorted it, rebuilt it or defaulted it to `[]`
    // would fail every save with a message about the declaration, which reads
    // as a conflict bug rather than the payload bug it is.
    const uses = ['notify', 'google:auth-status', 'state']; // deliberately unsorted
    render(<Harness doc={doc({ uses })} selected={selectedStep()} harnesses={HARNESSES} />);

    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Changed.' } });

    const sent = latest.current.write() as { uses: string[] };
    expect(sent.uses).toEqual(['notify', 'google:auth-status', 'state']);
    // The document's own array, not a copy: nothing between here and the wire
    // is allowed to touch it.
    expect(sent.uses).toBe(uses);
  });

  it('refuses to offer an editor for a document that declares no uses', () => {
    // Null is a WORKFLOW, whose branches nothing bounds -- there is no
    // declaration to send. Coercing it to `[]` would invent a permission claim,
    // so the editor is simply not offered and `writeFor` throws if it ever is.
    render(<Harness doc={doc({ uses: null })} selected={selectedStep()} harnesses={HARNESSES} />);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByLabelText('prompt')).toBeNull();
  });

  it('renders the tier prose the SERVER wrote, for the harness actually chosen', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);
    expect(screen.getByText('Pi may write files and run shell commands.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('harness'), { target: { value: 'claude-code' } });
    expect(screen.getByText('Claude Code may edit files and run commands.')).toBeTruthy();
    expect(screen.queryByText('Pi may write files and run shell commands.')).toBeNull();
  });

  it('writes the access tier the user picked', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);
    fireEvent.click(screen.getByRole('radio', { name: /Pi may write files/ }));

    const sent = latest.current.write() as { nodes: { id: string; config?: Record<string, unknown> }[] };
    const step = sent.nodes.find((n) => n.id === 'review')!;
    expect((step.config!['agent'] as { access: string }).access).toBe('full');
  });

  /**
   * ONE DRAFT, ONE SAVE. The panel used to keep its own draft and its own Save,
   * which wrote the whole document; selecting another node dropped the edit and
   * the toolbar Save left it pending. It now touches the page's single draft, and
   * has no Save button at all.
   */
  it('has no Save of its own, and marks the node unsaved once something is touched', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByText('Unsaved')).toBeNull();

    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Read them twice.' } });
    expect(screen.getByText('Unsaved')).toBeTruthy();
    expect(screen.getByText(/Save button in the toolbar saves every change/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });

  it('typing a value back to what the graph has clears the marker', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Read the notes. Twice.' } });
    expect(screen.getByText('Unsaved')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Read the notes.' } });
    expect(screen.queryByText('Unsaved')).toBeNull();
    expect(latest.current.draft).toBeNull();
  });

  it('selecting another node NEVER discards the edit (the journey bug)', () => {
    const two: FlowGraph = {
      ...GRAPH,
      nodes: [...GRAPH.nodes, { id: 'other', kind: 'step', label: 'Other', config: { limit: 3 } }],
    };
    const d = doc({ graph: two });
    const pick = (id: string) => graphToFlow(two).nodes.find((n) => n.id === id)!;
    const { rerender } = render(<Harness doc={d} selected={pick('review')} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Mine.' } });

    rerender(<Harness doc={d} selected={pick('other')} harnesses={HARNESSES} />);
    expect(screen.getByLabelText('config limit')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('config limit'), { target: { value: '9' } });

    rerender(<Harness doc={d} selected={pick('review')} harnesses={HARNESSES} />);
    expect((screen.getByLabelText('prompt') as HTMLTextAreaElement).value).toBe('Mine.');
    // and BOTH edits are in the one graph the toolbar Save would send
    const sent = latest.current.write();
    expect((sent.nodes.find((n) => n.id === 'review')!.config as { agent: { prompt: string } }).agent.prompt).toBe('Mine.');
    expect((sent.nodes.find((n) => n.id === 'other')!.config as { limit: number }).limit).toBe(9);
  });
});

describe('a push arriving while the inspector is open', () => {
  it('KEEPS a touched field: the draft is the page\'s and a poll cannot discard it', () => {
    const { rerender } = render(
      <Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />,
    );
    fireEvent.change(screen.getByLabelText('prompt'), { target: { value: 'Mine.' } });

    rerender(
      <Harness
        doc={doc({ graph: graphWith('Theirs.'), mtimeMs: 99 })}
        selected={selectedStep()}
        harnesses={HARNESSES}
      />,
    );

    expect((screen.getByLabelText('prompt') as HTMLTextAreaElement).value).toBe('Mine.');
    // Saying the file moved is the PAGE's banner (it owns the base mtime); the panel does not repeat it.
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('ADOPTS it silently when nothing was touched', () => {
    const { rerender } = render(
      <Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />,
    );
    expect((screen.getByLabelText('prompt') as HTMLTextAreaElement).value).toBe('Read the notes.');

    rerender(
      <Harness
        doc={doc({ graph: graphWith('Theirs.'), mtimeMs: 99 })}
        selected={selectedStep()}
        harnesses={HARNESSES}
      />,
    );

    expect((screen.getByLabelText('prompt') as HTMLTextAreaElement).value).toBe('Theirs.');
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a workflow is shown here and edited somewhere else', () => {
  /**
   * THE PANEL ALREADY SAID "edited on the Workflows page" AND GAVE NO WAY TO GET
   * THERE. With `/workflows` off the sidebar that sentence became the only
   * mention of a page with no door, which is worse than the duplicate nav entry
   * it replaced. It is now a link.
   *
   * `doc.name` on a workflow document is the workflow's `id` (the route accepts
   * an id or a folder; `workflow-service.js#_resolveDir` tries both), so it goes
   * into the href unchanged.
   */
  const workflowDoc = doc({
    name: 'wf_mshao9vot8cpqu',
    form: 'workflow',
    editable: false,
    uses: null,
    effectiveUses: null,
    label: 'Three.js Procedural City Game',
    file: 'E:/data/WORKFLOWS/test/workflow.json',
  });

  it('links to its own editor from the document panel', () => {
    render(<Harness doc={workflowDoc} selected={null} harnesses={HARNESSES} />);

    const link = screen.getByRole('link', { name: /workflow editor/i });
    expect(link.getAttribute('href')).toBe('/workflows/wf_mshao9vot8cpqu');
  });

  it('links to its own editor from a selected node too', () => {
    render(<Harness doc={workflowDoc} selected={selectedStep()} harnesses={HARNESSES} />);

    const link = screen.getByRole('link', { name: /workflow editor/i });
    expect(link.getAttribute('href')).toBe('/workflows/wf_mshao9vot8cpqu');
  });

  it('offers no such link for an automation, which has no second page', () => {
    render(<Harness doc={doc()} selected={null} harnesses={HARNESSES} />);
    expect(screen.queryByRole('link', { name: /workflow editor/i })).toBeNull();
  });
});

/**
 * GENERIC NODE CONFIGURATION (2026-09-19).
 *
 * The canvas could edit exactly one shape -- `config.agent` on a step joined to a
 * model attachment -- and the owner's only deployed automation has none. Driving
 * `/automations` in a real browser measured it: 0 of 14 nodes on `priority-inbox`
 * offered any control, while 8 of them carry 13 real settings
 * (`calendarAccount`, `calendarId`, `timezone`, `maxMessages`, `historyDays`,
 * `bodyChars`, `voiceFile`, `cursorCap`, `defaultDurationMinutes` ...). The
 * canvas showed his automation and could change nothing about it.
 *
 * VALUES, NEVER KEYS. A node id keys the bodies, the `ctx.inputs` map and the
 * idempotency key; a config KEY is read by `bodies.ts` as `ctx.config.<key>`, so
 * renaming or dropping one passes every load-time check and fails at 04:00. The
 * editor therefore offers the keys that are ALREADY THERE and cannot add,
 * remove or rename one -- and the TYPE is preserved, because a `maxMessages` of
 * `"20"` is a string the body will do arithmetic on.
 */
const cfgGraph = (config: Record<string, unknown>): FlowGraph => ({
  id: 'inbox',
  label: 'Priority inbox',
  nodes: [
    { id: 'mail-arrived', kind: 'trigger', label: 'mail arrived' },
    { id: 'make-event', kind: 'step', label: 'Make the event', config },
  ],
  edges: [{ from: 'mail-arrived', to: 'make-event', kind: 'main', port: 0, inputPort: 0 }],
});

const cfgDoc = (config: Record<string, unknown>, over: Partial<FlowDocument> = {}) =>
  doc({ name: 'priority-inbox', graph: cfgGraph(config), ...over });

const cfgNode = (graph: FlowGraph) =>
  graphToFlow(graph).nodes.find((n) => n.id === 'make-event')!;

describe('a step whose settings are plain configuration', () => {
  const CONFIG = {
    calendarAccount: 'professor@example.org',
    timezone: 'America/New_York',
    defaultDurationMinutes: 45,
    cursorCap: 10,
    dryRun: true,
  };

  it('offers one control per existing config key', () => {
    const d = cfgDoc(CONFIG);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);

    expect(screen.getByLabelText('config calendarAccount')).toBeTruthy();
    expect(screen.getByLabelText('config timezone')).toBeTruthy();
    expect(screen.getByLabelText('config defaultDurationMinutes')).toBeTruthy();
    expect(screen.getByLabelText('config cursorCap')).toBeTruthy();
    expect(screen.getByLabelText('config dryRun')).toBeTruthy();
  });

  it('saves the values with their TYPES preserved', () => {
    const d = cfgDoc(CONFIG);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);

    fireEvent.change(screen.getByLabelText('config timezone'), { target: { value: 'UTC' } });
    fireEvent.change(screen.getByLabelText('config defaultDurationMinutes'), { target: { value: '90' } });
    fireEvent.click(screen.getByLabelText('config dryRun'));

    const sent = latest.current.write() as { nodes: { id: string; config?: Record<string, unknown> }[] };
    const step = sent.nodes.find((n) => n.id === 'make-event')!;
    expect(step.config).toEqual({
      calendarAccount: 'professor@example.org',
      timezone: 'UTC',
      defaultDurationMinutes: 90,   // a NUMBER, not "90"
      cursorCap: 10,
      dryRun: false,                 // a BOOLEAN, not "false"
    });
  });

  it('refuses to save a number field that is not a number, and names the key', () => {
    const d = cfgDoc(CONFIG);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);

    fireEvent.change(screen.getByLabelText('config cursorCap'), { target: { value: 'soon' } });

    // The draft cannot become a graph with a word in a number: the graph keeps
    // the number, and the refusal is what blocks the toolbar Save (`problems`).
    expect((latest.current.write().nodes.find((n) => n.id === 'make-event')!.config as { cursorCap: number }).cursorCap).toBe(10);
    expect(latest.current.problems['make-event'].config).toMatch(/"cursorCap" holds a number \(10\)/);
    // The refusal names the key AND what it found, so the fix is obvious.
    expect(screen.getByText(/"cursorCap" holds a number \(10\) and "soon" is not one/)).toBeTruthy();
    // The draft is left exactly as typed rather than reverted.
    expect((screen.getByLabelText('config cursorCap') as HTMLInputElement).value).toBe('soon');
  });

  it('shows a nested value and does NOT offer to edit it', () => {
    // An object or an array is a shape this editor cannot express without
    // inventing a key, which is the one thing it must never do.
    const d = cfgDoc({ retries: 3, window: { start: '08:00', end: '18:00' }, tags: ['a', 'b'] });
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);

    expect(screen.getByLabelText('config retries')).toBeTruthy();
    expect(screen.queryByLabelText('config window')).toBeNull();
    expect(screen.queryByLabelText('config tags')).toBeNull();
    expect(screen.getByText(/edited in/i)).toBeTruthy();
  });

  it('offers nothing on a document the server says is not editable', () => {
    const d = cfgDoc(CONFIG, { editable: false, form: 'module' });
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);

    expect(screen.queryByLabelText('config timezone')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    // the VALUE is still shown, with its reason -- never a disabled input
    expect(screen.getByText('America/New_York')).toBeTruthy();
  });

  it('keeps `agent` out of the generic list -- it has its own editor', () => {
    const d = cfgDoc({ maxMessages: 20, agent: { access: 'read-only', cwd: null, prompt: 'p' } });
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);

    expect(screen.getByLabelText('config maxMessages')).toBeTruthy();
    expect(screen.queryByLabelText('config agent')).toBeNull();
  });
});

/**
 * THE BODY SECTION MUST NOT STATE A GUESS AS A FACT (2026-09-26).
 *
 * On the owner's `priority-inbox` the canvas said every one of its 13 steps
 * "carries no work", because the client-side regex that listed bodies found
 * none of them. The outline is now parsed on the server; when the parser could
 * not list every body, the section says it cannot tell.
 */
describe('the Body section', () => {
  it('says a body exists when the outline lists the node', () => {
    const d = cfgDoc({ n: 1 });
    render(<Harness doc={d} selected={graphToFlow(d.graph, { bodyIds: new Set(['make-event']) }).nodes[1]} harnesses={HARNESSES} />);
    expect(screen.getByText(/Its body is TypeScript in/)).toBeTruthy();
  });

  it('says UNKNOWN, not "no work", when the outline reported a problem', () => {
    const d = cfgDoc({ n: 1 });
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} bodyProblem="the bodies map contains a spread" />);
    expect(screen.getByText(/Could not tell from source whether it has a body/)).toBeTruthy();
    expect(screen.queryByText(/carries no work/)).toBeNull();
  });

});

/**
 * SETTINGS THAT DESCRIBE THEMSELVES (D, 2026-09-26).
 *
 * `configSchema` on a node turns a raw key into a form field: a readable label
 * and unit, a description, a select for a fixed list, a textarea for long text,
 * and a refusal -- before anything is sent -- for a value outside what the author
 * declared. The server refuses the same values (422); this is the affordance.
 */
describe('a node whose settings carry a configSchema', () => {
  const describedDoc = (config: Record<string, unknown>, configSchema: Record<string, unknown>) =>
    doc({
      name: 'priority-inbox',
      graph: {
        id: 'inbox',
        label: 'Priority inbox',
        nodes: [
          { id: 'mail-arrived', kind: 'trigger', label: 'mail arrived' },
          { id: 'make-event', kind: 'step', label: 'Make the event', config, configSchema },
        ],
        edges: [{ from: 'mail-arrived', to: 'make-event', kind: 'main', port: 0, inputPort: 0 }],
      } as FlowGraph,
    });
  const SCHEMA = {
    historyDays: { label: 'History', unit: 'days', description: 'How far back to read this sender.', min: 1, max: 365, integer: true },
    timezone: { label: 'Time zone', choices: ['America/New_York', 'UTC'] },
    signature: { multiline: true },
  };
  const CONFIG = { historyDays: 30, timezone: 'America/New_York', signature: 'Owner' };

  it('shows the label, the unit and the description instead of the raw key', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    expect(screen.getByText('History (days)')).toBeTruthy();
    expect(screen.getByText('How far back to read this sender.')).toBeTruthy();
    expect(screen.queryByText('historyDays')).toBeNull();
    // The accessible name stays the KEY, so the field is still addressable by it.
    expect(screen.getByLabelText('config historyDays')).toBeTruthy();
  });

  it('renders a choice list as a select offering exactly those choices', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    const select = screen.getByLabelText('config timezone') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect([...select.options].map((o) => o.value)).toEqual(['America/New_York', 'UTC']);
  });

  it('renders a multiline setting as a textarea', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    expect((screen.getByLabelText('config signature') as HTMLElement).tagName).toBe('TEXTAREA');
  });

  it('refuses an out-of-range value, names the key and its range, and sends nothing', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('config historyDays'), { target: { value: '0' } });
    expect(latest.current.problems['make-event']).toBeTruthy();
    expect(screen.getByText(/"historyDays" must be between 1 and 365; 0 is not/)).toBeTruthy();
  });

  it('refuses a fraction where a whole number is declared', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('config historyDays'), { target: { value: '2.5' } });
    expect(latest.current.problems['make-event']).toBeTruthy();
    expect(screen.getByText(/"historyDays" must be a whole number; 2.5 is not/)).toBeTruthy();
  });

  it('saves an in-range value with its type AND carries configSchema through untouched', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('config historyDays'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('config timezone'), { target: { value: 'UTC' } });
    const sent = latest.current.write() as { nodes: { id: string; config?: Record<string, unknown>; configSchema?: unknown }[] };
    const step = sent.nodes.find((n) => n.id === 'make-event')!;
    expect(step.config).toEqual({ historyDays: 60, timezone: 'UTC', signature: 'Owner' });
    expect(step.configSchema).toEqual(SCHEMA);
  });

  it('shows the label and description on a read-only document too', () => {
    const d = describedDoc(CONFIG, SCHEMA);
    render(<Harness doc={{ ...d, editable: false, form: 'module' }} selected={cfgNode(d.graph)} harnesses={HARNESSES} />);
    expect(screen.getByText('History (days)')).toBeTruthy();
    expect(screen.getByText('How far back to read this sender.')).toBeTruthy();
  });
});

/**
 * THE BODY LINE READS THE LIVE OUTLINE, NOT THE CLICK-TIME SNAPSHOT (2026-09-26).
 *
 * Found on the live page: a node clicked right after a reload, before bodies.ts
 * had loaded, carried `hasBody: false` in React Flow's snapshot, and the
 * inspector told the owner a step with a real body "carries no work". The page
 * now passes the outline's ids, and "not loaded yet" is its own answer.
 */
describe('the Body line reads the live outline', () => {
  it('trusts bodyIds over a stale snapshot that said no body', () => {
    const d = cfgDoc({ n: 1 });
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} bodyIds={new Set(['make-event'])} />);
    expect(screen.getByText(/Its body is TypeScript in/)).toBeTruthy();
    expect(screen.queryByText(/carries no work/)).toBeNull();
  });

  it('says it is still reading bodies.ts, rather than "no work", before the outline arrives', () => {
    const d = cfgDoc({ n: 1 }, { bodiesFile: 'bodies.ts' });
    render(<Harness doc={d} selected={cfgNode(d.graph)} harnesses={HARNESSES} bodyIds={null} />);
    expect(screen.getByText(/Reading bodies\.ts/)).toBeTruthy();
    expect(screen.queryByText(/carries no work/)).toBeNull();
  });
});

describe('On failure: retry', () => {
  const sentReview = () => {
    const sent = latest.current.write() as { nodes: { id: string; retry?: unknown }[] };
    return sent.nodes.find((n) => n.id === 'review')!;
  };

  it('offers off and 1..5 tries and a wait in seconds; choosing tries and a wait saves { max, waitMs }', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);
    const tries = screen.getByLabelText('retry') as HTMLSelectElement;
    expect([...tries.options].map((o) => o.value)).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(tries.value).toBe('0');
    // no wait box while it is off: there is nothing to wait between
    expect(screen.queryByLabelText('retry wait seconds')).toBeNull();

    fireEvent.change(tries, { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('retry wait seconds'), { target: { value: '5' } });
    expect(sentReview().retry).toEqual({ max: 3, waitMs: 5000 });
  });

  it('setting it back to off removes the field from the write', () => {
    const graph: FlowGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((n) => (n.id === 'review' ? { ...n, retry: { max: 2, waitMs: 1000 } } : n)),
    };
    render(<Harness doc={doc({ graph })} selected={selectedStep(graph)} harnesses={HARNESSES} />);
    expect((screen.getByLabelText('retry') as HTMLSelectElement).value).toBe('2');
    expect((screen.getByLabelText('retry wait seconds') as HTMLInputElement).value).toBe('1');

    fireEvent.change(screen.getByLabelText('retry'), { target: { value: '0' } });
    expect('retry' in sentReview()).toBe(false);
  });

  it('a wait outside 0..60 seconds is named beside the control', () => {
    render(<Harness doc={doc()} selected={selectedStep()} harnesses={HARNESSES} />);
    fireEvent.change(screen.getByLabelText('retry'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('retry wait seconds'), { target: { value: '99' } });
    expect(screen.getByText(/Retry wait must be a number of seconds from 0 to 60/)).toBeTruthy();
  });

  it('is not offered on a trigger, and is read-only on a document that is not editable', () => {
    const wake = graphToFlow(GRAPH).nodes.find((n) => n.id === 'wake')!;
    const { unmount } = render(<Harness doc={doc()} selected={wake} harnesses={HARNESSES} />);
    expect(screen.queryByLabelText('retry')).toBeNull();
    unmount();

    const graph: FlowGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((n) => (n.id === 'review' ? { ...n, retry: { max: 2, waitMs: 3000 } } : n)),
    };
    render(<Harness doc={doc({ editable: false, form: 'module', graph })} selected={selectedStep(graph)} harnesses={HARNESSES} />);
    expect(screen.queryByLabelText('retry')).toBeNull();
    expect(screen.getByText('2 extra tries, 3 s apart')).toBeTruthy();
  });
});
