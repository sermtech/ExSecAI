import { describe, it, expect } from 'vitest';

import {
  approvalState, fieldsFromForm, formFromTask, generateToken, hookUrl, newForm, pollSeconds, readPoll, whenProblems,
  type WhenForm,
} from './arming';
import type { ArmingTask } from './types';
import { parseTriggerConfig, parsePollMs } from '../../../../core/trigger-parser.js';
import { scheduleToCron } from '../../../../core/schedule-parser.js';

const task = (fields: ArmingTask['fields']): ArmingTask => ({ task: 'Automations/inbox--daily.md', fields });

const email = (over: Partial<WhenForm> = {}): WhenForm => ({
  ...newForm(), trigger: 'email', account: 'me@example.com', query: 'from:(a@x.com) is:unread', ...over,
});

/** The task file the server would write from these fields (null = the line is absent). */
const asTaskFile = (fields: Record<string, string | null>) =>
  Object.entries(fields).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n');

describe('formFromTask', () => {
  it('reads a schedule task, using the builder shapes where it can', () => {
    const r = formFromTask(task({ Status: 'Pending', Schedule: 'weekly Friday 6:00 PM' }));
    expect(r).toMatchObject({ form: { status: 'Pending', trigger: 'schedule', schedule: { kind: 'weekly', day: 5, hour: 18, minute: 0 } } });
  });

  it('keeps a schedule the builder has no fields for, verbatim', () => {
    const r = formFromTask(task({ Schedule: 'quarterly' }));
    expect(r).toMatchObject({ form: { schedule: { kind: 'custom', text: 'quarterly' } } });
  });

  it('reads an email task with a bare-number poll as minutes', () => {
    const r = formFromTask(task({ Trigger: 'email', 'Trigger Account': 'a@b.c', 'Trigger Match': 'is:unread', 'Trigger Poll': '10' }));
    expect(r).toMatchObject({ form: { trigger: 'email', account: 'a@b.c', query: 'is:unread', pollValue: '10', pollUnit: 'm' } });
  });

  it('pre-fills the default poll when an email task states none', () => {
    const r = formFromTask(task({ Trigger: 'email', 'Trigger Account': 'a@b.c', 'Trigger Match': 'x' }));
    expect(r).toMatchObject({ form: { pollValue: '5', pollUnit: 'm' } });
  });

  it('reads a webhook and a manual task', () => {
    expect(formFromTask(task({ Trigger: 'Webhook', 'Trigger Token': 'abc' }))).toMatchObject({ form: { trigger: 'webhook', token: 'abc' } });
    expect(formFromTask(task({ Status: 'Paused' }))).toMatchObject({ form: { trigger: 'manual', status: 'Paused' } });
  });

  it('treats missing, null and blank fields alike', () => {
    expect(formFromTask(task({ Schedule: null, Trigger: '  ' }))).toMatchObject({ form: { trigger: 'manual' } });
  });

  it('refuses to open what it would have to rewrite', () => {
    expect(formFromTask(task({ Schedule: 'daily', Trigger: 'email' }))).toHaveProperty('unsupported', expect.stringMatching(/both a Schedule and a Trigger/));
    expect(formFromTask(task({ Trigger: 'sms' }))).toHaveProperty('unsupported', expect.stringMatching(/"sms"/));
    expect(formFromTask(task({ Trigger: 'email', 'Trigger Poll': 'often' }))).toHaveProperty('unsupported', expect.stringMatching(/Trigger Poll/));
  });
});

describe('readPoll', () => {
  it('normalises the daemon\'s spellings', () => {
    expect(readPoll('30s')).toEqual({ value: '30', unit: 's' });
    expect(readPoll('2 min')).toEqual({ value: '2', unit: 'm' });
    expect(readPoll('1h')).toEqual({ value: '1', unit: 'h' });
    expect(readPoll('45')).toEqual({ value: '45', unit: 'm' });
    expect(readPoll('soon')).toBeNull();
  });
});

describe('whenProblems', () => {
  it('accepts the poll bounds exactly: 30 seconds and 1 hour', () => {
    expect(whenProblems(email({ pollValue: '30', pollUnit: 's' }))).toEqual([]);
    expect(whenProblems(email({ pollValue: '1', pollUnit: 'h' }))).toEqual([]);
    expect(whenProblems(email({ pollValue: '60', pollUnit: 'm' }))).toEqual([]);
  });

  it('refuses a poll just outside them', () => {
    for (const [v, u] of [['29', 's'], ['0', 'm'], ['61', 'm'], ['2', 'h'], ['3601', 's']] as const) {
      expect(whenProblems(email({ pollValue: v, pollUnit: u })), `${v}${u}`).toEqual(['The poll interval must be between 30 seconds and 1 hour.']);
    }
  });

  it('refuses a poll that is not a whole number', () => {
    for (const v of ['', 'x', '1.5', '-5']) {
      expect(whenProblems(email({ pollValue: v })), v).toEqual(['The poll interval must be a whole number.']);
    }
  });

  it('refuses an email trigger without an account or a query', () => {
    const p = whenProblems(email({ account: ' ', query: '' }));
    expect(p).toHaveLength(2);
    expect(p[0]).toMatch(/account/);
    expect(p[1]).toMatch(/Gmail query/);
  });

  it('refuses a webhook without a token, or with a guessable one', () => {
    const hook = (token: string): WhenForm => ({ ...newForm(), trigger: 'webhook', token });
    expect(whenProblems(hook(''))[0]).toMatch(/needs a token/);
    expect(whenProblems(hook('short'))[0]).toMatch(/16 letters/);
    expect(whenProblems(hook('has space in it 123456'))[0]).toMatch(/16 letters/);
    expect(whenProblems(hook(generateToken()))).toEqual([]);
  });

  it('refuses a schedule out of range or empty, but not a custom one that is set', () => {
    expect(whenProblems({ ...newForm(), schedule: { kind: 'minutes', every: 0 } })[0]).toMatch(/Minutes/);
    expect(whenProblems({ ...newForm(), schedule: { kind: 'custom', text: '  ' } })).toEqual(['The schedule is empty.']);
    expect(whenProblems({ ...newForm(), schedule: { kind: 'custom', text: 'quarterly' } })).toEqual([]);
  });

  it('does not judge the fields of a trigger that is not selected', () => {
    expect(whenProblems({ ...newForm(), trigger: 'manual', account: '', query: '', token: '' })).toEqual([]);
    expect(whenProblems({ ...newForm(), trigger: 'schedule', pollValue: 'x' })).toEqual([]);
  });
});

describe('fieldsFromForm', () => {
  it('writes a schedule and CLEARS every trigger field, so no task ends up with both', () => {
    const f = fieldsFromForm({ ...newForm(), schedule: { kind: 'weekly', day: 5, hour: 18, minute: 0 } });
    expect(f).toMatchObject({
      Schedule: 'weekly Friday 6:00 PM', Trigger: null, 'Trigger Account': null, 'Trigger Match': null, 'Trigger Poll': null, 'Trigger Token': null,
    });
  });

  it('writes an email trigger and clears the schedule', () => {
    const f = fieldsFromForm(email({ pollValue: '2', pollUnit: 'm' }));
    expect(f).toMatchObject({
      Trigger: 'email', 'Trigger Account': 'me@example.com', 'Trigger Match': 'from:(a@x.com) is:unread', 'Trigger Poll': '2m', Schedule: null,
    });
  });

  it('writes a webhook and a manual task', () => {
    const token = generateToken();
    expect(fieldsFromForm({ ...newForm(), trigger: 'webhook', token })).toMatchObject({ Trigger: 'webhook', 'Trigger Token': token, Schedule: null });
    const manual = fieldsFromForm({ ...newForm(), trigger: 'manual' });
    expect(manual.Schedule).toBeNull();
    expect(manual.Trigger).toBeNull();
  });

  it('never sends Approved Plan, whatever the original held', () => {
    const f = fieldsFromForm(newForm(), { 'Approved Plan': 'abc123', Status: 'Paused' });
    expect('Approved Plan' in f).toBe(false);
  });

  it('sends Status only when the form changed it', () => {
    expect('Status' in fieldsFromForm({ ...newForm(), status: 'In Progress' }, { Status: 'In Progress' })).toBe(false);
    expect(fieldsFromForm({ ...newForm(), status: 'Pending' }, { Status: 'Paused' }).Status).toBe('Pending');
    // A new task has no original Status, so the form's Paused is written.
    expect(fieldsFromForm(newForm()).Status).toBe('Paused');
  });

  it('throws, naming the problem, rather than writing an invalid task', () => {
    expect(() => fieldsFromForm(email({ pollValue: '5', pollUnit: 's' }))).toThrow(/between 30 seconds and 1 hour/);
    expect(() => fieldsFromForm(email({ account: '' }))).toThrow(/account/);
  });

  it('trims the account and the automation account, and drops an empty automation account', () => {
    const f = fieldsFromForm(email({ account: '  me@example.com ', automationAccount: '   ' }));
    expect(f['Trigger Account']).toBe('me@example.com');
    expect(f['Automation Account']).toBeNull();
  });
});

describe('what the form writes, the real parsers read', () => {
  it('an email task parses to the poll the form said', () => {
    for (const [v, u, ms] of [['30', 's', 30_000], ['5', 'm', 300_000], ['1', 'h', 3_600_000]] as const) {
      const fields = fieldsFromForm(email({ pollValue: v, pollUnit: u }));
      const cfg = parseTriggerConfig(asTaskFile(fields));
      expect(cfg).toMatchObject({ type: 'email', account: 'me@example.com', pollMs: ms });
      expect(pollSeconds({ pollValue: v, pollUnit: u }) * 1000).toBe(parsePollMs(fields['Trigger Poll']));
    }
  });

  it('a webhook task parses with its token', () => {
    const token = generateToken();
    expect(parseTriggerConfig(asTaskFile(fieldsFromForm({ ...newForm(), trigger: 'webhook', token })))).toMatchObject({ type: 'webhook', token });
  });

  it('a schedule or manual task has no trigger, and the schedule yields a cron', () => {
    const sched = fieldsFromForm({ ...newForm(), schedule: { kind: 'daily', hour: 7, minute: 0 } });
    expect(parseTriggerConfig(asTaskFile(sched))).toBeNull();
    expect(scheduleToCron(sched.Schedule as string)).toBe('0 7 * * *');
    expect(parseTriggerConfig(asTaskFile(fieldsFromForm({ ...newForm(), trigger: 'manual' })))).toBeNull();
  });

  it('a task that moved from email to schedule reads back with no trigger left', () => {
    const before = fieldsFromForm(email());
    const after = { ...before, ...fieldsFromForm({ ...newForm() }) };
    expect(parseTriggerConfig(asTaskFile(after))).toBeNull();
  });
});

describe('approvalState', () => {
  it('is never / approved / changed', () => {
    expect(approvalState(undefined, 'h1')).toBe('never');
    expect(approvalState(null, 'h1')).toBe('never');
    expect(approvalState('   ', 'h1')).toBe('never');
    expect(approvalState('h1', 'h1')).toBe('approved');
    expect(approvalState(' h1 ', 'h1')).toBe('approved');
    expect(approvalState('h0', 'h1')).toBe('changed');
  });
});

describe('webhook helpers', () => {
  it('generates distinct 32-hex tokens that satisfy the token rule', () => {
    const a = generateToken();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(generateToken()).not.toBe(a);
  });
  it('shows the hook URL the trigger daemon serves', () => {
    expect(hookUrl('http://localhost:3001', 'tok')).toBe('http://localhost:3001/api/triggers/hook/tok');
  });
});
