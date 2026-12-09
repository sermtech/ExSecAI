// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

import DescribeIt from './DescribeIt';
import { ApiError } from '../../lib/api/base';
import type { AutomationDraft } from '../../lib/api/automations.around';

const draftMutate = vi.fn();
let state: { isPending: boolean; error: unknown };

const armMutate = vi.fn();
vi.mock('../../hooks/useAutomations', () => ({
  useDraftAutomation: () => ({ mutate: draftMutate, isPending: state.isPending, error: state.error }),
  useSaveArming: () => ({ mutate: armMutate, isPending: false }),
}));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [], isLoading: false }) }));
vi.mock('../ModelPicker', () => ({
  default: ({ onChange }: { onChange: (s: string | null) => void }) => (
    <button type="button" onClick={() => onChange('prov/model-x')}>pick model</button>
  ),
}));

beforeEach(() => {
  draftMutate.mockReset();
  armMutate.mockReset();
  state = { isPending: false, error: null };
});
afterEach(cleanup);

const DRAFT: AutomationDraft = { graph: { nodes: [], edges: [] }, problems: [], costUsd: 0.0123, valid: true };

function mount(props: { unsavedEdits?: boolean } = {}) {
  const onDrafted = vi.fn();
  const view = render(<DescribeIt name="inbox" unsavedEdits={props.unsavedEdits ?? false} onDrafted={onDrafted} />);
  fireEvent.click(screen.getByRole('button', { name: /describe it/i }));
  return { onDrafted, view };
}
const box = () => screen.getByLabelText('describe the automation') as HTMLTextAreaElement;
const draftButton = () => screen.getByRole('button', { name: /^draft/i }) as HTMLButtonElement;

describe('DescribeIt', () => {
  it('says plainly that it calls a model and costs money, before anything is sent', () => {
    mount();
    expect(screen.getByText(/Calls a model; costs money/)).toBeTruthy();
    expect(draftMutate).not.toHaveBeenCalled();
  });

  it('keeps Draft disabled until there is a description', () => {
    mount();
    expect(draftButton().disabled).toBe(true);
    fireEvent.change(box(), { target: { value: '   ' } });
    expect(draftButton().disabled).toBe(true);
    fireEvent.change(box(), { target: { value: 'check my mail' } });
    expect(draftButton().disabled).toBe(false);
  });

  it('sends the trimmed description, the chosen model and the automation name', () => {
    mount();
    fireEvent.change(box(), { target: { value: '  check my mail ' } });
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(draftButton());
    expect(draftMutate).toHaveBeenCalledTimes(1);
    expect(draftMutate.mock.calls[0][0]).toEqual({ name: 'inbox', description: 'check my mail', model: 'prov/model-x' });
  });

  it('omits the model when none was picked', () => {
    mount();
    fireEvent.change(box(), { target: { value: 'x' } });
    fireEvent.click(draftButton());
    expect(draftMutate.mock.calls[0][0]).toEqual({ name: 'inbox', description: 'x' });
  });

  it('hands the result to the page and shows the measured cost', () => {
    const { onDrafted } = mount();
    fireEvent.change(box(), { target: { value: 'x' } });
    fireEvent.click(draftButton());
    act(() => draftMutate.mock.calls[0][1].onSuccess(DRAFT));
    expect(onDrafted).toHaveBeenCalledWith(DRAFT);
  });

  it('closes the popover once the draft is applied, and reopens on click', () => {
    mount();
    fireEvent.change(box(), { target: { value: 'x' } });
    fireEvent.click(draftButton());
    act(() => draftMutate.mock.calls[0][1].onSuccess(DRAFT));
    expect(screen.queryByLabelText('describe the automation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /describe it/i }));
    expect(box()).toBeTruthy();
    expect(screen.getByText(/Cost of the last draft: \$0\.0123/)).toBeTruthy();
  });

  it('is disabled with progress text while a draft runs', () => {
    state = { isPending: true, error: null };
    mount();
    expect(draftButton().disabled).toBe(true);
    expect(draftButton().textContent).toMatch(/Drafting/);
    expect(box().disabled).toBe(true);
    expect(screen.getByText(/asking the model/i)).toBeTruthy();
  });

  it('explains a 409 as "a draft is already running"', () => {
    state = { isPending: false, error: new ApiError(409, JSON.stringify({ error: 'busy' })) };
    mount();
    expect(screen.getByRole('alert').textContent).toMatch(/a draft is already running/i);
  });

  it('shows any other refusal as the server said it', () => {
    state = { isPending: false, error: new Error('the draft could not be produced: boom') };
    mount();
    expect(screen.getByRole('alert').textContent).toMatch(/boom/);
  });

  it('warns that unsaved canvas edits will be replaced, only when there are some', () => {
    mount({ unsavedEdits: true });
    expect(screen.getByText(/replaces your unsaved canvas edits/i)).toBeTruthy();
    cleanup();
    mount({ unsavedEdits: false });
    expect(screen.queryByText(/replaces your unsaved canvas edits/i)).toBeNull();
  });

  // ---- 2026-09-29 item 8: permissions and the suggested trigger ----

  const draftWith = (over: Partial<AutomationDraft>): AutomationDraft => ({ ...DRAFT, effectiveUses: ['notify', 'google:gmail-search'], when: null, whenProblem: null, ...over });

  /** Run a draft to completion, then reopen the popover so its review is on screen. */
  function draftAndReopen(result: AutomationDraft, unsavedEdits = false) {
    const m = mount({ unsavedEdits });
    fireEvent.change(box(), { target: { value: 'x' } });
    fireEvent.click(draftButton());
    act(() => draftMutate.mock.calls[0][1].onSuccess(result));
    fireEvent.click(screen.getByRole('button', { name: /describe it/i }));
    return m;
  }
  const rerenderWith = (view: ReturnType<typeof mount>['view'], unsavedEdits: boolean) =>
    view.rerender(<DescribeIt name="inbox" unsavedEdits={unsavedEdits} onDrafted={vi.fn()} />);
  const addButton = () => screen.getByRole('button', { name: /add this trigger \(paused\)/i }) as HTMLButtonElement;

  it('lists what the draft may do, before Save', () => {
    draftAndReopen(draftWith({}));
    expect(screen.getByText('notify')).toBeTruthy();
    expect(screen.getByText('google:gmail-search')).toBeTruthy();
  });

  it('says so, not "nothing", when the permissions could not be derived', () => {
    draftAndReopen(draftWith({ effectiveUses: null }));
    expect(screen.getByText(/could not be worked out/i)).toBeTruthy();
    expect(screen.queryByText(/No outward actions/)).toBeNull();
  });

  it('says a draft with an empty list performs no outward actions', () => {
    draftAndReopen(draftWith({ effectiveUses: [] }));
    expect(screen.getByText(/No outward actions/)).toBeTruthy();
  });

  it('shows no trigger button when there is no suggestion, and shows the dropped-suggestion reason', () => {
    draftAndReopen(draftWith({ whenProblem: 'the trigger suggestion was dropped: bad schedule' }));
    expect(screen.queryByRole('button', { name: /add this trigger/i })).toBeNull();
    expect(screen.getByText(/dropped: bad schedule/)).toBeTruthy();
  });

  it('offers no button for a manual suggestion', () => {
    draftAndReopen(draftWith({ when: { kind: 'manual' } }));
    expect(screen.queryByRole('button', { name: /add this trigger/i })).toBeNull();
  });

  it('before the draft is saved the button is disabled and says to save first; nothing is sent', () => {
    draftAndReopen(draftWith({ when: { kind: 'schedule', schedule: 'daily at 9:00' } }), false);
    expect(addButton().disabled).toBe(true);
    expect(screen.getByText(/Save the draft first/)).toBeTruthy();
    fireEvent.click(addButton());
    expect(armMutate).not.toHaveBeenCalled();
  });

  it('after Save (unsaved edits appeared, then cleared) a schedule suggestion creates a PAUSED arming task', () => {
    const { view } = draftAndReopen(draftWith({ when: { kind: 'schedule', schedule: 'daily at 9:00' } }), false);
    rerenderWith(view, true);
    expect(addButton().disabled).toBe(true);
    rerenderWith(view, false);
    expect(addButton().disabled).toBe(false);
    expect(screen.queryByText(/Save the draft first/)).toBeNull();
    fireEvent.click(addButton());
    expect(armMutate).toHaveBeenCalledTimes(1);
    const body = armMutate.mock.calls[0][0];
    expect(body).toEqual({ name: 'inbox', slug: 'from-draft', fields: { Status: 'Paused', Schedule: 'daily at 9:00' } });
    expect(JSON.stringify(body)).not.toMatch(/Approved Plan/);
    act(() => armMutate.mock.calls[0][1].onSuccess());
    const done = screen.getByRole('button', { name: /trigger added \(paused\)/i }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
  });

  it('an email suggestion needs the Gmail account (never guessed) and then sends the email trigger fields, Paused', () => {
    const { view } = draftAndReopen(draftWith({ when: { kind: 'email', poll: '5m', match: 'is:unread' } }), false);
    rerenderWith(view, true);
    rerenderWith(view, false);
    expect(addButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Gmail account for the trigger'), { target: { value: ' me@gmail.com ' } });
    expect(addButton().disabled).toBe(false);
    fireEvent.click(addButton());
    expect(armMutate.mock.calls[0][0]).toEqual({
      name: 'inbox', slug: 'from-draft',
      fields: { Status: 'Paused', Trigger: 'email', 'Trigger Account': 'me@gmail.com', 'Trigger Match': 'is:unread', 'Trigger Poll': '5m' },
    });
  });

  it('a draft with no graph offers no review at all', () => {
    draftAndReopen(draftWith({ graph: null, valid: false, effectiveUses: null }));
    expect(screen.queryByLabelText('draft review')).toBeNull();
  });
});
