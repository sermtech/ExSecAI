// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

import WhenPanel from './WhenPanel';
import type { ArmingDoc, AutomationPlan } from '../../lib/types';

/**
 * The When panel's own logic: what each task row says, which fields a form
 * shows, what Save is allowed to send. The hooks are mocked; the server side of
 * the same contract is the other builder's.
 */

const saveMutate = vi.fn();
const saveReset = vi.fn();
let arming: { isLoading: boolean; error: unknown; data: ArmingDoc | undefined };
let saveState: { isPending: boolean; error: unknown };
let planData: AutomationPlan | undefined;
let accounts: { data: string[] | undefined; error: unknown };

vi.mock('../../hooks/useGoogleAccounts', () => ({
  useGoogleAccounts: () => accounts,
}));

vi.mock('../../hooks/useAutomations', () => ({
  useArming: () => arming,
  useAutomationPlan: () => ({ data: planData, isLoading: false, error: null }),
  useSaveArming: () => ({ mutate: saveMutate, reset: saveReset, isPending: saveState.isPending, error: saveState.error }),
}));

const DOC: ArmingDoc = {
  planHash: 'hash-current',
  tasks: [
    { task: 'Automations/inbox--daily.md', fields: { Status: 'Pending', Schedule: 'daily 7:00 AM', 'Approved Plan': 'hash-current' } },
    { task: 'Automations/inbox--mail.md', fields: { Status: 'Paused', Trigger: 'email', 'Trigger Account': 'me@example.com', 'Trigger Match': 'is:unread', 'Trigger Poll': '2m', 'Approved Plan': 'hash-old' } },
    { task: 'Automations/inbox--hook.md', fields: { Status: 'Paused', Trigger: 'webhook', 'Trigger Token': 'abcdef0123456789abcdef' } },
    { task: 'Automations/inbox--both.md', fields: { Status: 'Paused', Schedule: 'daily', Trigger: 'email' } },
  ],
};

beforeEach(() => {
  saveMutate.mockReset();
  saveReset.mockReset();
  arming = { isLoading: false, error: null, data: DOC };
  saveState = { isPending: false, error: null };
  planData = { text: 'PLAN', hash: 'hash-current', uses: [], placeholders: [] };
  accounts = { data: ['me@example.com', 'work@example.com'], error: null };
});
afterEach(cleanup);

const row = (task: string) => screen.getByRole('region', { name: `task ${task}` });

describe('states', () => {
  it('says it is loading', () => {
    arming = { isLoading: true, error: null, data: undefined };
    render(<WhenPanel name="inbox" />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading its triggers/);
  });

  it('shows the server\'s own error and no form', () => {
    arming = { isLoading: false, error: new Error('GET /automations/inbox/arming did not answer { planHash, tasks }'), data: undefined };
    render(<WhenPanel name="inbox" />);
    expect(screen.getByRole('alert').textContent).toMatch(/did not answer/);
    expect(screen.queryByRole('button', { name: /add a trigger/i })).toBeNull();
  });

  it('with no tasks, says nothing arms it and offers to add one', () => {
    arming = { isLoading: false, error: null, data: { planHash: 'h', tasks: [] } };
    render(<WhenPanel name="inbox" />);
    expect(screen.getByText(/Nothing arms this automation yet/)).toBeTruthy();
    // With no task there is nothing to "start by hand": say what really happens.
    expect(screen.getByText(/will not run until you add a trigger below and approve its plan/)).toBeTruthy();
    expect(screen.queryByText(/start it by hand/)).toBeNull();
    expect(screen.getByRole('button', { name: /add a trigger/i })).toBeTruthy();
  });

  it('always says editing does not approve', () => {
    const { container } = render(<WhenPanel name="inbox" />);
    expect(container.textContent).toMatch(/Saving a trigger does not approve the plan/);
  });
});

describe('task rows', () => {
  it('summarises each trigger kind and its approval state', () => {
    render(<WhenPanel name="inbox" />);

    const daily = within(row('Automations/inbox--daily.md'));
    expect(daily.getByText('Armed')).toBeTruthy();
    expect(daily.getByText('every day at 7:00 AM')).toBeTruthy();
    expect(daily.getByText('Plan approved')).toBeTruthy();

    const mail = within(row('Automations/inbox--mail.md'));
    expect(mail.getByText('Paused')).toBeTruthy();
    expect(mail.getByText(/on mail for me@example.com, checking every 2m/)).toBeTruthy();
    expect(mail.getByText('Changed since approval')).toBeTruthy();

    const hook = within(row('Automations/inbox--hook.md'));
    expect(hook.getByText('on a webhook call')).toBeTruthy();
    expect(hook.getByText('Never approved')).toBeTruthy();
  });

  it('a task with both a schedule and a trigger explains itself and has no Edit button', () => {
    render(<WhenPanel name="inbox" />);
    const both = within(row('Automations/inbox--both.md'));
    expect(both.getByText(/both a Schedule and a Trigger/)).toBeTruthy();
    expect(both.queryByRole('button', { name: /edit/i })).toBeNull();
  });
});

describe('editing a schedule', () => {
  function edit(task: string) {
    fireEvent.click(screen.getByRole('button', { name: `edit ${task}` }));
    return within(row(task));
  }

  it('saves 2nd and 4th Saturday as the RRULE the scheduler reads, clearing the other trigger fields', () => {
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/inbox--daily.md');

    fireEvent.change(r.getByLabelText('repeats'), { target: { value: 'monthly-2' } });
    // The daily 7:00 carried over as the time; Saturday and 2nd/4th are the defaults.
    expect((r.getByLabelText('day of the week') as HTMLSelectElement).value).toBe('6');
    expect(r.getByText(/RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=7;BYMINUTE=0/)).toBeTruthy();
    // The time is local like every other shape: no UTC label, no zone warning.
    expect(r.queryByText(/UTC/)).toBeNull();
    expect(r.getByText('Time')).toBeTruthy();

    fireEvent.click(r.getByRole('button', { name: 'Save trigger' }));

    expect(saveMutate).toHaveBeenCalledTimes(1);
    const [payload] = saveMutate.mock.calls[0];
    expect(payload.name).toBe('inbox');
    expect(payload.task).toBe('Automations/inbox--daily.md');
    expect(payload.slug).toBeUndefined();
    expect(payload.fields).toMatchObject({
      Schedule: 'RRULE:FREQ=MONTHLY;BYDAY=2SA,4SA;BYHOUR=7;BYMINUTE=0', Trigger: null, 'Trigger Token': null,
    });
    // Status was Pending and untouched, and approval is never the form's to write.
    expect('Status' in payload.fields).toBe(false);
    expect('Approved Plan' in payload.fields).toBe(false);
  });

  it('builds weekly Friday 6 PM from the fields', () => {
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/inbox--daily.md');
    fireEvent.change(r.getByLabelText('repeats'), { target: { value: 'weekly' } });
    fireEvent.change(r.getByLabelText('day of the week'), { target: { value: '5' } });
    fireEvent.change(r.getByLabelText('time'), { target: { value: '18:00' } });
    fireEvent.click(r.getByRole('button', { name: 'Save trigger' }));
    expect(saveMutate.mock.calls[0][0].fields.Schedule).toBe('weekly Friday 6:00 PM');
  });

  it('disables Save and says why when the interval is out of range', () => {
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/inbox--daily.md');
    fireEvent.change(r.getByLabelText('repeats'), { target: { value: 'minutes' } });
    fireEvent.change(r.getByLabelText('interval'), { target: { value: '0' } });
    expect((r.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement).disabled).toBe(true);
    expect(r.getAllByRole('alert').some((a) => /Minutes must be a whole number/.test(a.textContent ?? ''))).toBe(true);
  });

  it('an unreadable existing schedule opens as custom and is saved untouched', () => {
    arming = { isLoading: false, error: null, data: { planHash: 'h', tasks: [{ task: 'Automations/q.md', fields: { Status: 'Paused', Schedule: 'quarterly' } }] } };
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/q.md');
    expect((r.getByLabelText('schedule as written') as HTMLInputElement).value).toBe('quarterly');
    fireEvent.click(r.getByRole('button', { name: 'Save trigger' }));
    expect(saveMutate.mock.calls[0][0].fields.Schedule).toBe('quarterly');
  });

  it('the Armed switch writes Status only when it changes', () => {
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/inbox--mail.md');
    fireEvent.click(r.getByLabelText('armed'));
    fireEvent.click(r.getByRole('button', { name: 'Save trigger' }));
    expect(saveMutate.mock.calls[0][0].fields.Status).toBe('Pending');
  });

  it('Cancel closes the form without saving', () => {
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/inbox--daily.md');
    fireEvent.click(r.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Save trigger' })).toBeNull();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it('shows a refused save in the server\'s words and keeps the form open', () => {
    saveState = { isPending: false, error: new Error('task "x" does not name this automation') };
    render(<WhenPanel name="inbox" />);
    const r = edit('Automations/inbox--daily.md');
    expect(r.getByText(/does not name this automation/)).toBeTruthy();
    expect(r.getByRole('button', { name: 'Save trigger' })).toBeTruthy();
  });
});

describe('the email trigger', () => {
  const editMail = () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'edit Automations/inbox--mail.md' }));
    return within(row('Automations/inbox--mail.md'));
  };

  it('shows account, query and poll, prefilled from the task', () => {
    const r = editMail();
    expect((r.getByLabelText('gmail account') as HTMLInputElement).value).toBe('me@example.com');
    expect((r.getByLabelText('gmail query') as HTMLInputElement).value).toBe('is:unread');
    expect((r.getByLabelText('poll interval') as HTMLInputElement).value).toBe('2');
    expect((r.getByLabelText('poll unit') as HTMLSelectElement).value).toBe('m');
  });

  it('refuses a poll under 30 seconds and one over an hour, accepts the edges', () => {
    const r = editMail();
    const save = () => r.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement;

    fireEvent.change(r.getByLabelText('poll unit'), { target: { value: 's' } });
    fireEvent.change(r.getByLabelText('poll interval'), { target: { value: '29' } });
    expect(save().disabled).toBe(true);
    expect(r.getByText(/between 30 seconds and 1 hour/)).toBeTruthy();

    fireEvent.change(r.getByLabelText('poll interval'), { target: { value: '30' } });
    expect(save().disabled).toBe(false);

    fireEvent.change(r.getByLabelText('poll unit'), { target: { value: 'h' } });
    fireEvent.change(r.getByLabelText('poll interval'), { target: { value: '2' } });
    expect(save().disabled).toBe(true);
    fireEvent.change(r.getByLabelText('poll interval'), { target: { value: '1' } });
    expect(save().disabled).toBe(false);
  });

  it('refuses an empty query', () => {
    const r = editMail();
    fireEvent.change(r.getByLabelText('gmail query'), { target: { value: '' } });
    expect((r.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement).disabled).toBe(true);
    expect(r.getByText(/needs a Gmail query/)).toBeTruthy();
  });

  it('saves the poll in the daemon\'s own spelling', () => {
    const r = editMail();
    fireEvent.change(r.getByLabelText('poll interval'), { target: { value: '10' } });
    fireEvent.click(r.getByRole('button', { name: 'Save trigger' }));
    expect(saveMutate.mock.calls[0][0].fields).toMatchObject({ Trigger: 'email', 'Trigger Poll': '10m', Schedule: null });
  });
});

describe('the webhook trigger', () => {
  it('shows the token with the hook URL it guards', () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'edit Automations/inbox--hook.md' }));
    expect(screen.getByText(new RegExp(`POST ${window.location.origin}/api/triggers/hook/abcdef0123456789abcdef`))).toBeTruthy();
  });

  it('offers a fresh token when a task switches to webhook, and refuses a short one', () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'edit Automations/inbox--daily.md' }));
    const r = within(row('Automations/inbox--daily.md'));
    fireEvent.change(r.getByLabelText('trigger type'), { target: { value: 'webhook' } });
    expect((r.getByLabelText('webhook token') as HTMLInputElement).value).toMatch(/^[0-9a-f]{32}$/);

    fireEvent.change(r.getByLabelText('webhook token'), { target: { value: 'short' } });
    expect((r.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement).disabled).toBe(true);
    expect(r.getByText(/at least 16 letters/)).toBeTruthy();
  });
});

describe('adding a trigger', () => {
  it('needs a name, then creates with a slug and no task', () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: /add a trigger/i }));
    const form = within(screen.getByRole('region', { name: 'new trigger' }));

    // A sensible name is already there, so an untouched form can be saved.
    expect((form.getByLabelText('trigger name') as HTMLInputElement).value).toBe('schedule');
    expect((form.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(form.getByLabelText('trigger name'), { target: { value: '' } });
    expect((form.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement).disabled).toBe(true);
    expect(form.getByText(/Name the trigger/)).toBeTruthy();

    fireEvent.change(form.getByLabelText('trigger name'), { target: { value: 'Bad Name' } });
    expect((form.getByRole('button', { name: 'Save trigger' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(form.getByLabelText('trigger name'), { target: { value: 'weekday-morning' } });
    fireEvent.click(form.getByRole('button', { name: 'Save trigger' }));

    const [payload] = saveMutate.mock.calls[0];
    expect(payload.slug).toBe('weekday-morning');
    expect(payload.task).toBeUndefined();
    // A new task starts Paused: it exists, but nothing fires until it is armed AND approved.
    expect(payload.fields).toMatchObject({ Schedule: 'daily 7:00 AM', Status: 'Paused' });
  });
});

describe('the default trigger name', () => {
  const openNew = () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: /add a trigger/i }));
    return within(screen.getByRole('region', { name: 'new trigger' }));
  };
  const nameOf = (f: ReturnType<typeof openNew>) => (f.getByLabelText('trigger name') as HTMLInputElement).value;

  it('follows the trigger type while the person has not typed their own', () => {
    const f = openNew();
    fireEvent.change(f.getByLabelText('trigger type'), { target: { value: 'email' } });
    expect(nameOf(f)).toBe('mail-2'); // DOC already has --mail
    fireEvent.change(f.getByLabelText('trigger type'), { target: { value: 'webhook' } });
    expect(nameOf(f)).toBe('webhook');
  });

  it('keeps a name the person typed when the type changes', () => {
    const f = openNew();
    fireEvent.change(f.getByLabelText('trigger name'), { target: { value: 'mine' } });
    fireEvent.change(f.getByLabelText('trigger type'), { target: { value: 'email' } });
    expect(nameOf(f)).toBe('mine');
  });

  it('never proposes a name another task of this automation already uses', () => {
    arming = { isLoading: false, error: null, data: { planHash: 'h', tasks: [
      { task: 'Automations/inbox--schedule.md', fields: {} },
      { task: 'Automations/inbox--schedule-2.md', fields: {} },
    ] } };
    expect(nameOf(openNew())).toBe('schedule-3');
  });
});

describe('the Gmail account', () => {
  const editMail = () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'edit Automations/inbox--mail.md' }));
    return within(row('Automations/inbox--mail.md'));
  };

  it('offers the accounts the app already knows, and still takes a typed one', () => {
    const r = editMail();
    const input = r.getByLabelText('gmail account') as HTMLInputElement;
    const list = document.getElementById(input.getAttribute('list') ?? 'none');
    expect(Array.from(list?.querySelectorAll('option') ?? []).map((o) => o.getAttribute('value'))).toEqual(['me@example.com', 'work@example.com']);
    fireEvent.change(input, { target: { value: 'other@example.com' } });
    expect(input.value).toBe('other@example.com');
  });

  it('offers the same accounts for the account the steps use', () => {
    const r = editMail();
    const input = r.getByLabelText('automation account') as HTMLInputElement;
    expect(document.getElementById(input.getAttribute('list') ?? 'none')?.querySelectorAll('option').length).toBe(2);
  });

  it('says so when the accounts could not be listed, and the field still works', () => {
    accounts = { data: undefined, error: new Error('500: gw list-accounts failed') };
    const r = editMail();
    expect(r.getByText(/Could not list your Google accounts.*gw list-accounts failed/)).toBeTruthy();
    expect((r.getByLabelText('gmail account') as HTMLInputElement).disabled).toBe(false);
  });
});

describe('placeholders next to Armed', () => {
  const HOLE = { node: 'settings', label: 'The settings', setting: 'calendarId', value: 'CHANGE-ME-ID' };
  const editDaily = () => {
    render(<WhenPanel name="inbox" />);
    fireEvent.click(screen.getByRole('button', { name: 'edit Automations/inbox--daily.md' }));
    return within(row('Automations/inbox--daily.md'));
  };

  it('warns beside the armed checkbox that placeholders remain, naming them', () => {
    planData = { ...planData!, placeholders: [HOLE] };
    const r = editDaily();
    const warn = r.getByRole('alert', { name: 'placeholders remain' });
    expect(warn.textContent).toMatch(/1 CHANGE-ME placeholder/);
    expect(warn.textContent).toMatch(/calendarId/);
  });

  it('warns on an armed task row too, not only inside the form', () => {
    planData = { ...planData!, placeholders: [HOLE] };
    render(<WhenPanel name="inbox" />);
    expect(within(row('Automations/inbox--daily.md')).getByText(/still has 1 CHANGE-ME placeholder/)).toBeTruthy();
  });

  it('says nothing when there are none', () => {
    const r = editDaily();
    expect(r.queryByRole('alert', { name: 'placeholders remain' })).toBeNull();
    expect(screen.queryByText(/CHANGE-ME placeholder/)).toBeNull();
  });
});
