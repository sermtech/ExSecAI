// @vitest-environment jsdom
/**
 * THE RAIL IS NOW THE ONLY DOOR, so it has to carry what the second sidebar
 * entry used to.
 *
 * `/workflows` left the sidebar because two adjacent entries rendered the same
 * engine through two words. Everything that page does that this one cannot --
 * creating a workflow, starting one, editing a brief -- was reachable ONLY
 * through that entry, so removing it without a link here would hide a working
 * capability behind a missing control. That is this codebase's most-repeated
 * defect, and it would have been introduced by the fix for a different one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import AutomationList from './AutomationList';
import type { AutomationSummary, WorkflowSummary } from '../../lib/types';

// The New automation dialog is the only thing in the rail that reaches the network.
const createMutate = vi.fn();
const draftMutate = vi.fn();
let armingState: { data?: unknown; error: unknown; isLoading: boolean } = { data: undefined, error: null, isLoading: true };
vi.mock('../../hooks/useAutomations', () => ({
  useCreateAutomation: () => ({ mutate: createMutate, isPending: false, error: null }),
  useDraftAutomation: () => ({ mutate: draftMutate, isPending: false, error: null }),
  useArming: () => armingState,
}));

vi.mock('../../hooks/useAutomationTemplates', () => ({
  useAutomationTemplates: () => ({ data: [], isLoading: false, error: null }),
}));

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

const AUTOMATIONS: AutomationSummary[] = [
  {
    name: 'priority-inbox',
    form: 'split',
    file: 'E:/data/AUTOMATIONS/priority-inbox/graph.json',
    label: 'Priority inbox',
    uses: ['notify', 'state'],
    effectiveUses: ['notify', 'state'],
    nodeCount: 14,
    mtimeMs: 1,
    problem: null,
  },
];

const WORKFLOWS: WorkflowSummary[] = [
  {
    id: 'wf_mshao9vot8cpqu',
    name: 'Three.js Procedural City Game',
    folder: 'test',
    status: 'halted',
    currentPhase: 'phase-3',
    phaseCount: 7,
    branchCount: 7,
    createdAt: '2026-08-06T09:09:29.220Z',
    updatedAt: '2026-08-07T01:15:16.928Z',
    cost: { total: 0 },
  },
];

afterEach(cleanup);

describe('counts are pluralised', () => {
  const one = (nodeCount: number) => [{ ...AUTOMATIONS[0], nodeCount }];

  it.each([[1, '1 node'], [2, '2 nodes'], [14, '14 nodes']])('%i node(s) reads "%s"', (n, text) => {
    render(<AutomationList automations={one(n)} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('a workflow with one phase says "1 phase"', () => {
    render(<AutomationList automations={[]} workflows={[{ ...WORKFLOWS[0], phaseCount: 1 }]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('1 phase')).toBeTruthy();
  });
});

describe('the card says what the automation MAY do from the EFFECTIVE uses', () => {
  const row = (over: Partial<AutomationSummary>) => [{ ...AUTOMATIONS[0], ...over }];

  it('a typed-only automation (declared uses empty) does not say it reaches nothing', () => {
    render(<AutomationList automations={row({ uses: [], effectiveUses: ['notify', 'file:read'] })} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.queryByText('reaches nothing outside')).toBeNull();
    expect(screen.getByText('2 actions it may perform').getAttribute('title')).toBe('notify, file:read');
  });

  it('says it reaches nothing only when the effective list is empty', () => {
    render(<AutomationList automations={row({ uses: [], effectiveUses: [] })} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('reaches nothing outside')).toBeTruthy();
  });

  it('a module not yet read says so, never "nothing"', () => {
    render(<AutomationList automations={row({ uses: null, effectiveUses: null })} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('declares: open to see')).toBeTruthy();
  });
});

describe('a dirty canvas draft', () => {
  const row = [{ ...AUTOMATIONS[0], uses: [], effectiveUses: [] }];

  it('labels the card permissions as the SAVED version for the automation being edited', () => {
    render(<AutomationList automations={row} workflows={[]} selected={null} onSelect={vi.fn()} unsavedName="priority-inbox" />);
    expect(screen.getByText('saved version: reaches nothing outside')).toBeTruthy();
  });

  it('leaves every other card, and a clean canvas, unlabelled', () => {
    render(<AutomationList automations={row} workflows={[]} selected={null} onSelect={vi.fn()} unsavedName="something-else" />);
    expect(screen.getByText('reaches nothing outside')).toBeTruthy();
    cleanup();
    render(<AutomationList automations={row} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('reaches nothing outside')).toBeTruthy();
  });
});

describe('the workflows section of the rail', () => {
  it('links to the workflow editor, where a workflow is created and run', () => {
    render(<AutomationList automations={AUTOMATIONS} workflows={WORKFLOWS} selected={null} onSelect={vi.fn()} />);

    const link = screen.getByRole('link', { name: /editor/i });
    expect(link.getAttribute('href')).toBe('/workflows');
  });

  it('still selects a workflow ON this page rather than navigating away', () => {
    // The row shows the graph here; only the section link leaves. A row that
    // navigated to `/workflows` would make the canvas unreachable for workflows.
    const onSelect = vi.fn();
    render(<AutomationList automations={AUTOMATIONS} workflows={WORKFLOWS} selected={null} onSelect={onSelect} />);

    fireEvent.click(screen.getByText('Three.js Procedural City Game'));

    expect(onSelect).toHaveBeenCalledWith({ kind: 'workflow', name: 'test' });
  });

  it('keeps the link when there are no workflows, because that is when you create one', () => {
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={vi.fn()} />);

    expect(screen.getByRole('link', { name: /editor/i }).getAttribute('href')).toBe('/workflows');
  });
});

describe('creating an automation from the rail', () => {
  it('opens the dialog from the new button, passing the names already taken', () => {
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.queryByRole('dialog', { name: 'new automation' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /new/i }));
    expect(screen.getByRole('dialog', { name: 'new automation' })).toBeTruthy();

    // priority-inbox exists, so the dialog must refuse it.
    fireEvent.change(screen.getByPlaceholderText('Inbox triage'), { target: { value: 'Priority inbox' } });
    expect(screen.getByText(/already exists/)).toBeTruthy();
  });

  it('selects the new automation on success, which navigates to it, and closes the dialog', () => {
    const onSelect = vi.fn();
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: /new/i }));
    fireEvent.change(screen.getByPlaceholderText('Inbox triage'), { target: { value: 'Desk check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    createMutate.mock.calls[0][1].onSuccess({ name: 'desk-check' });
    expect(onSelect).toHaveBeenCalledWith({ kind: 'automation', name: 'desk-check' });
    cleanup();
  });

  it('hands the draft of a described automation to the page BEFORE selecting it', () => {
    const order: string[] = [];
    const onSelect = vi.fn(() => order.push('select'));
    const onDraftedNew = vi.fn(() => order.push('drafted'));
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={onSelect} onDraftedNew={onDraftedNew} />);
    fireEvent.click(screen.getByRole('button', { name: /new/i }));
    fireEvent.change(screen.getByPlaceholderText('Inbox triage'), { target: { value: 'Desk check' } });
    fireEvent.change(screen.getByLabelText('describe the automation'), { target: { value: 'check mail' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    createMutate.mock.calls.at(-1)![1].onSuccess({ name: 'desk-check' });
    const draft = { graph: { nodes: [], edges: [] }, problems: [], costUsd: 0, valid: true };
    draftMutate.mock.calls.at(-1)![1].onSuccess(draft);
    expect(onDraftedNew).toHaveBeenCalledWith('desk-check', { draft });
    expect(order).toEqual(['drafted', 'select']);
    cleanup();
  });

  it('offers the button when there are no automations, and says where else to start', () => {
    render(<AutomationList automations={[]} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: /new/i })).toBeTruthy();
    expect(screen.getByText(/Create one with/)).toBeTruthy();
  });
});

describe('each automation card says whether anything can fire it (BUILD-14)', () => {
  it('shows Paused when every trigger is paused', () => {
    armingState = { isLoading: false, error: null, data: { planHash: 'h', tasks: [{ task: 'Personal/priority-inbox.md', fields: { Status: 'Paused' } }] } };
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('Paused')).toBeTruthy();
  });

  it('shows Needs approval when armed but the plan is not approved for it', () => {
    armingState = { isLoading: false, error: null, data: { planHash: 'h', tasks: [{ task: 'a.md', fields: { Status: 'Pending', 'Approved Plan': 'old' } }] } };
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('Needs approval')).toBeTruthy();
  });

  it('says the status is unknown when the triggers cannot be read', () => {
    armingState = { isLoading: false, error: new Error('boom'), data: undefined };
    render(<AutomationList automations={AUTOMATIONS} workflows={[]} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByText('Status unknown').closest('[title]')!.getAttribute('title')).toContain('boom');
  });
});
