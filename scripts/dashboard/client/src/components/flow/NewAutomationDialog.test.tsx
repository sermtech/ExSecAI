// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

import NewAutomationDialog from './NewAutomationDialog';
import type { AutomationDraft } from '../../lib/api/automations.around';

const createMutate = vi.fn();
const draftMutate = vi.fn();
let createState: { isPending: boolean; error: unknown };
let draftState: { isPending: boolean };

vi.mock('../../hooks/useAutomations', () => ({
  useCreateAutomation: () => ({ mutate: createMutate, isPending: createState.isPending, error: createState.error }),
  useDraftAutomation: () => ({ mutate: draftMutate, isPending: draftState.isPending, error: null }),
}));

let templatesState: { data?: { name: string; label: string; form: 'split' | 'module' }[]; isLoading: boolean; error: unknown };
vi.mock('../../hooks/useAutomationTemplates', () => ({
  useAutomationTemplates: () => templatesState,
}));

beforeEach(() => {
  templatesState = { data: [], isLoading: false, error: null };
  createMutate.mockReset();
  draftMutate.mockReset();
  createState = { isPending: false, error: null };
  draftState = { isPending: false };
});
afterEach(cleanup);

const mount = (existing: string[] = ['priority-inbox']) => {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(<NewAutomationDialog existing={existing} onClose={onClose} onCreated={onCreated} />);
  return { onClose, onCreated };
};
const create = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
const labelBox = () => screen.getByPlaceholderText('Inbox triage') as HTMLInputElement;
const nameBox = () => screen.getByPlaceholderText('inbox-triage') as HTMLInputElement;

describe('NewAutomationDialog', () => {
  it('renders into document.body, outside the page subtree (an ancestor stacking context kept the sidebar above its scrim)', () => {
    const { container } = render(<NewAutomationDialog existing={[]} onClose={vi.fn()} onCreated={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'new automation' });
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(dialog.parentElement?.className).toContain('z-modal');
    expect(dialog.parentElement?.className).toContain('bg-scrim');
  });

  it('starts with Create disabled', () => {
    mount();
    expect(create().disabled).toBe(true);
  });

  it('suggests the folder name from the label until the name is typed by hand', () => {
    mount();
    fireEvent.change(labelBox(), { target: { value: 'Desk check' } });
    expect(nameBox().value).toBe('desk-check');

    fireEvent.change(nameBox(), { target: { value: 'desk' } });
    fireEvent.change(labelBox(), { target: { value: 'Desk check two' } });
    expect(nameBox().value).toBe('desk');
  });

  it('creates a BLANK automation: name and label, no template', () => {
    const { onCreated } = mount();
    fireEvent.change(labelBox(), { target: { value: '  Desk check ' } });
    fireEvent.click(create());

    expect(createMutate).toHaveBeenCalledTimes(1);
    const [payload, opts] = createMutate.mock.calls[0];
    expect(payload).toEqual({ name: 'desk-check', label: 'Desk check' });
    opts.onSuccess({ name: 'desk-check' });
    expect(onCreated).toHaveBeenCalledWith('desk-check');
  });

  it('refuses a taken name, comparing case-insensitively, and one the folder cannot hold', () => {
    mount(['Priority-Inbox']);
    fireEvent.change(labelBox(), { target: { value: 'x' } });

    fireEvent.change(nameBox(), { target: { value: 'priority-inbox' } });
    expect(screen.getByText(/already exists/)).toBeTruthy();
    expect(create().disabled).toBe(true);

    fireEvent.change(nameBox(), { target: { value: '../escape' } });
    expect(screen.getByText(/lower-case letters/)).toBeTruthy();
    expect(create().disabled).toBe(true);
    fireEvent.click(create());
    expect(createMutate).not.toHaveBeenCalled();
  });

  it('refuses a name with a blank label', () => {
    mount();
    fireEvent.change(nameBox(), { target: { value: 'ok-name' } });
    expect(create().disabled).toBe(true);
  });

  it('shows the server\'s refusal and stays open', () => {
    createState = { isPending: false, error: new Error('409: an automation named "x" already exists') };
    const { onClose } = mount();
    expect(screen.getByRole('alert').textContent).toMatch(/already exists/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says it starts blank with no permissions', () => {
    mount();
    expect(screen.getByText(/starts blank: one trigger node and no permissions/)).toBeTruthy();
  });

  it('Cancel closes without creating', () => {
    const { onClose } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(createMutate).not.toHaveBeenCalled();
  });
});

describe('NewAutomationDialog: templates', () => {
  const TEMPLATES = [
    { name: 'desk-check', label: 'Desk check', form: 'split' as const },
    { name: 'daily-brief', label: 'Daily brief', form: 'module' as const },
  ];
  const picker = () => screen.getByLabelText('start from') as HTMLSelectElement;

  it('offers Blank first, then every template by label and name, straight from the server list', () => {
    templatesState = { data: TEMPLATES, isLoading: false, error: null };
    mount();
    expect(picker().value).toBe('');
    expect([...picker().options].map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Blank'],
      ['desk-check', 'Desk check (desk-check)'],
      ['daily-brief', 'Daily brief (daily-brief)'],
    ]);
  });

  it('creates from the chosen template: POST body carries `from`', () => {
    templatesState = { data: TEMPLATES, isLoading: false, error: null };
    const { onCreated } = mount();
    fireEvent.change(picker(), { target: { value: 'desk-check' } });
    fireEvent.change(labelBox(), { target: { value: 'My desk' } });
    fireEvent.click(create());
    expect(createMutate.mock.calls[0][0]).toEqual({ name: 'my-desk', label: 'My desk', from: 'desk-check' });
    createMutate.mock.calls[0][1].onSuccess({ name: 'my-desk' });
    expect(onCreated).toHaveBeenCalledWith('my-desk');
  });

  it('a template that copies a graph says the label is used; a code template says it keeps its own', () => {
    templatesState = { data: TEMPLATES, isLoading: false, error: null };
    mount();
    fireEvent.change(picker(), { target: { value: 'desk-check' } });
    expect(screen.getByText(/copies the template's graph/i)).toBeTruthy();
    fireEvent.change(picker(), { target: { value: 'daily-brief' } });
    expect(screen.getByText(/keeps its own label/i)).toBeTruthy();
  });

  it('Blank still creates with no `from` key at all', () => {
    templatesState = { data: TEMPLATES, isLoading: false, error: null };
    mount();
    fireEvent.change(picker(), { target: { value: 'desk-check' } });
    fireEvent.change(picker(), { target: { value: '' } });
    fireEvent.change(labelBox(), { target: { value: 'Plain' } });
    fireEvent.click(create());
    expect(createMutate.mock.calls[0][0]).toEqual({ name: 'plain', label: 'Plain' });
  });

  it('shows why the list is missing instead of quietly offering only Blank', () => {
    templatesState = { isLoading: false, error: new Error('GET /automations/templates did not answer x') };
    mount();
    expect(screen.getByRole('alert').textContent).toMatch(/templates/);
  });

  it('says it is loading the templates while they load', () => {
    templatesState = { isLoading: true, error: null };
    mount();
    expect(screen.getByText(/Loading templates/)).toBeTruthy();
  });

  it('with a template chosen, the blank-start note is not shown', () => {
    templatesState = { data: TEMPLATES, isLoading: false, error: null };
    mount();
    fireEvent.change(picker(), { target: { value: 'desk-check' } });
    expect(screen.queryByText(/starts blank: one trigger node/)).toBeNull();
  });
});

describe('NewAutomationDialog: Describe it', () => {
  const DRAFT: AutomationDraft = { graph: { nodes: [], edges: [] }, problems: [], costUsd: 0.02, valid: true };
  const describeBox = () => screen.getByLabelText('describe the automation') as HTMLTextAreaElement;
  const fill = () => {
    fireEvent.change(labelBox(), { target: { value: 'Desk check' } });
  };

  it('offers an optional description and says it calls a model and costs money', () => {
    mount();
    expect(describeBox().value).toBe('');
    expect(screen.getByText(/Calls a model; costs money/)).toBeTruthy();
  });

  it('with NO description creates blank and never drafts', () => {
    const { onCreated } = mount();
    fill();
    fireEvent.click(create());
    act(() => createMutate.mock.calls[0][1].onSuccess({ name: 'desk-check' }));
    expect(draftMutate).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith('desk-check');
  });

  it('with a description creates the blank automation FIRST, then drafts on it, then lands with the draft', () => {
    const { onCreated } = mount();
    fill();
    fireEvent.change(describeBox(), { target: { value: '  check my mail  ' } });
    fireEvent.click(create());

    expect(createMutate).toHaveBeenCalledTimes(1);
    expect(createMutate.mock.calls[0][0]).toEqual({ name: 'desk-check', label: 'Desk check' });
    expect(draftMutate).not.toHaveBeenCalled(); // not before the create has answered
    expect(onCreated).not.toHaveBeenCalled();

    act(() => createMutate.mock.calls[0][1].onSuccess({ name: 'desk-check' }));
    expect(draftMutate).toHaveBeenCalledTimes(1);
    expect(draftMutate.mock.calls[0][0]).toEqual({ name: 'desk-check', description: 'check my mail' });
    expect(onCreated).not.toHaveBeenCalled(); // still waiting for the model

    act(() => draftMutate.mock.calls[0][1].onSuccess(DRAFT));
    expect(onCreated).toHaveBeenCalledWith('desk-check', { draft: DRAFT });
  });

  it('when the draft fails the automation still exists, so it lands there with the reason', () => {
    const { onCreated } = mount();
    fill();
    fireEvent.change(describeBox(), { target: { value: 'x' } });
    fireEvent.click(create());
    act(() => createMutate.mock.calls[0][1].onSuccess({ name: 'desk-check' }));
    act(() => draftMutate.mock.calls[0][1].onError(new Error('the draft could not be produced: boom')));
    expect(onCreated).toHaveBeenCalledWith('desk-check', { draftError: 'the draft could not be produced: boom' });
  });

  it('is busy, and cannot be submitted twice, while the model drafts', () => {
    draftState = { isPending: true };
    mount();
    fill();
    const busy = screen.getByRole('button', { name: 'Drafting...' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
  });
});

