// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

import PlanPanel from './PlanPanel';
import type { ArmingDoc, AutomationPlan } from '../../lib/types';

const approveMutate = vi.fn();
const approveReset = vi.fn();
const refetchPlan = vi.fn();
const refetchArming = vi.fn();
let plan: { isLoading: boolean; error: unknown; data: AutomationPlan | undefined };
let arming: { isLoading: boolean; error: unknown; data: ArmingDoc | undefined };
let approveState: { isPending: boolean; error: unknown };

vi.mock('../../hooks/useAutomations', () => ({
  useAutomationPlan: () => ({ ...plan, isFetching: false, refetch: refetchPlan }),
  useArming: () => ({ ...arming, refetch: refetchArming }),
  useApprovePlan: () => ({ mutate: approveMutate, reset: approveReset, isPending: approveState.isPending, error: approveState.error }),
}));

const HASH = 'a1b2c3d4e5f6a7b8';
const PLAN_TEXT = 'PLAN inbox\nReads: google:gmail-search\nWRITES: google:gmail-draft\nSENDS: notify';

beforeEach(() => {
  approveMutate.mockReset();
  approveReset.mockReset();
  refetchPlan.mockReset();
  refetchArming.mockReset();
  plan = { isLoading: false, error: null, data: { text: PLAN_TEXT, hash: HASH, uses: ['google:gmail-search', 'google:gmail-draft', 'notify'], placeholders: [] } };
  arming = {
    isLoading: false, error: null,
    data: {
      planHash: HASH,
      tasks: [
        { task: 'Automations/inbox--a.md', fields: { 'Approved Plan': HASH } },
        { task: 'Automations/inbox--b.md', fields: { 'Approved Plan': 'ffff0000' } },
        { task: 'Automations/inbox--c.md', fields: {} },
      ],
    },
  };
  approveState = { isPending: false, error: null };
});
afterEach(cleanup);

const section = (task: string) => screen.getByRole('region', { name: `approval ${task}` });

describe('states', () => {
  it('loading', () => {
    plan = { isLoading: true, error: null, data: undefined };
    render(<PlanPanel name="inbox" />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading the plan/);
  });

  it('an error from either read, in its own words', () => {
    arming = { isLoading: false, error: new Error('503: arming unavailable'), data: undefined };
    render(<PlanPanel name="inbox" />);
    expect(screen.getByRole('alert').textContent).toMatch(/arming unavailable/);
  });

  it('with no arming task, says approval needs a trigger', () => {
    arming = { isLoading: false, error: null, data: { planHash: HASH, tasks: [] } };
    render(<PlanPanel name="inbox" />);
    expect(screen.getByText(/Approval is recorded on a trigger/)).toBeTruthy();
  });
});

describe('the plan', () => {
  it('shows the server\'s text verbatim and the short hash', () => {
    render(<PlanPanel name="inbox" />);
    expect(screen.getByLabelText('plan text').textContent).toBe(PLAN_TEXT);
    expect(screen.getByText(HASH.slice(0, 8))).toBeTruthy();
  });

  it('labels each task Approved, Changed since approval, or Never approved', () => {
    render(<PlanPanel name="inbox" />);
    expect(within(section('Automations/inbox--a.md')).getByText('Plan approved')).toBeTruthy();
    expect(within(section('Automations/inbox--b.md')).getByText('Changed since approval')).toBeTruthy();
    expect(within(section('Automations/inbox--c.md')).getByText('Never approved')).toBeTruthy();
  });

  it('offers Approve for the two unapproved tasks and not for the approved one', () => {
    render(<PlanPanel name="inbox" />);
    expect(within(section('Automations/inbox--a.md')).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(section('Automations/inbox--b.md')).getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' })).toBeTruthy();
  });
});

describe('approving', () => {
  it('asks first, naming the task and what the plan declares, and sends nothing yet', () => {
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));

    const confirm = screen.getByRole('alertdialog', { name: 'confirm approval for Automations/inbox--c.md' });
    expect(confirm.textContent).toMatch(/Automations\/inbox--c\.md/);
    expect(confirm.textContent).toMatch(/every write and send/);
    expect(confirm.textContent).toMatch(/notify/);
    expect(approveMutate).not.toHaveBeenCalled();
  });

  it('says so when the plan declares nothing', () => {
    plan = { isLoading: false, error: null, data: { text: 'PLAN', hash: HASH, uses: [], placeholders: [] } };
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alertdialog').textContent).toMatch(/none \(it reaches nothing outside the app\)/);
  });

  it('confirming sends the automation and the TASK, and never a hash', () => {
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--b.md')).getByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve for Automations/inbox--b.md' }));

    expect(approveMutate).toHaveBeenCalledTimes(1);
    expect(approveMutate.mock.calls[0][0]).toEqual({ name: 'inbox', task: 'Automations/inbox--b.md' });
  });

  it('Cancel closes the question without approving', () => {
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(approveMutate).not.toHaveBeenCalled();
  });

  it('shows a refused approval inside the question', () => {
    approveState = { isPending: false, error: new Error('task "x" does not name this automation') };
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));
    expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toMatch(/does not name this automation/);
  });

  it('blocks Approve when the plan on screen is not the plan the server would record', () => {
    arming = { ...arming, data: { ...arming.data!, planHash: 'deadbeef00000000' } };
    render(<PlanPanel name="inbox" />);
    expect(screen.getByText(/The plan changed while this page was open/)).toBeTruthy();
    for (const b of screen.getAllByRole('button', { name: 'Approve' })) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('Reload refetches both the plan and the approvals', () => {
    render(<PlanPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'reload the plan' }));
    expect(refetchPlan).toHaveBeenCalledTimes(1);
    expect(refetchArming).toHaveBeenCalledTimes(1);
  });
});

describe('placeholders (CHANGE-ME)', () => {
  const HOLES = [
    { node: 'settings', label: 'The settings', setting: 'calendarId', value: 'CHANGE-ME-CALENDAR-ID' },
    { node: 'ask', label: 'ask', setting: 'prompt', value: 'CHANGE-ME: say who this is for' },
  ];
  const withHoles = () => { plan = { ...plan, data: { ...plan.data!, placeholders: HOLES } }; };

  it('shows nothing about placeholders when there are none', () => {
    render(<PlanPanel name="inbox" />);
    expect(screen.queryByRole('region', { name: 'not ready' })).toBeNull();
  });

  it('lists every one prominently, naming the node by label with its id, the setting and the value', () => {
    withHoles();
    render(<PlanPanel name="inbox" />);
    const box = screen.getByRole('region', { name: 'not ready' });
    expect(box.textContent).toMatch(/Not ready/i);
    expect(box.textContent).toMatch(/The settings \[settings\]/);
    expect(box.textContent).toMatch(/calendarId/);
    expect(box.textContent).toMatch(/CHANGE-ME-CALENDAR-ID/);
    expect(box.textContent).toMatch(/ask/);
    expect(box.textContent).toMatch(/CHANGE-ME: say who this is for/);
  });

  it('Approve stays possible, but the confirmation names what is still unfilled', () => {
    withHoles();
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));
    const confirm = screen.getByRole('alertdialog');
    expect(confirm.textContent).toMatch(/still holds 2 placeholders/);
    expect(confirm.textContent).toMatch(/calendarId/);
    expect(confirm.textContent).toMatch(/prompt/);
    fireEvent.click(screen.getByRole('button', { name: 'Approve for Automations/inbox--c.md' }));
    expect(approveMutate).toHaveBeenCalledTimes(1);
  });

  it('the confirmation says nothing about placeholders when there are none', () => {
    render(<PlanPanel name="inbox" />);
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alertdialog').textContent).not.toMatch(/placeholder/);
  });
});

describe('explaining "Never approved"', () => {
  it('says approval has been required since 2026-09-28 and that approving lets the task run again', () => {
    render(<PlanPanel name="inbox" />);
    const never = within(section('Automations/inbox--c.md'));
    expect(never.getByText('Never approved')).toBeTruthy();
    expect(never.getByText(/since 2026-09-28/)).toBeTruthy();
    expect(never.getByText(/Approve it to let it run again/)).toBeTruthy();
  });

  it('does not explain it on an approved task or a changed one', () => {
    render(<PlanPanel name="inbox" />);
    expect(within(section('Automations/inbox--a.md')).queryByText(/since 2026-09-28/)).toBeNull();
    expect(within(section('Automations/inbox--b.md')).queryByText(/since 2026-09-28/)).toBeNull();
  });
});

describe('the plan text box', () => {
  it('grows to its content: no fixed-height clipping of the last sections', () => {
    render(<PlanPanel name="inbox" />);
    const cls = screen.getByLabelText('plan text').className;
    expect(cls).not.toMatch(/max-h-/);
    expect(cls).not.toMatch(/overflow-auto|overflow-y/);
  });
});

describe('one accent fill on the Plan tab (BUILD-16)', () => {
  it('draws each task Approve as a secondary button; only the confirm step is primary', () => {
    render(<PlanPanel name="inbox" />);
    for (const b of screen.getAllByRole('button', { name: 'Approve' })) expect(b.className).not.toContain('bg-accent');
    fireEvent.click(within(section('Automations/inbox--c.md')).getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('button', { name: 'Approve for Automations/inbox--c.md' }).className).toContain('bg-accent');
  });
});

describe('the plan is readable (BUILD-21)', () => {
  it('never wraps mid-word: the text keeps its columns and scrolls sideways', () => {
    render(<PlanPanel name="inbox" />);
    const cls = screen.getByLabelText('plan text').className;
    expect(cls).toContain('whitespace-pre ');
    expect(cls).not.toContain('whitespace-pre-wrap');
    expect(cls).toContain('overflow-x-auto');
  });

  it('is not squeezed into a narrow column', () => {
    render(<PlanPanel name="inbox" />);
    const box = screen.getByLabelText('plan text').parentElement as HTMLElement;
    expect(box.className).not.toMatch(/max-w-/);
  });
});
