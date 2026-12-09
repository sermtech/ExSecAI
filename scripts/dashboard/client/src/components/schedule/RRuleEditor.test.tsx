// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import RRuleEditor from './RRuleEditor';

afterEach(cleanup);

// Wednesday 2026-10-21 14:30 local. The editor's default is WEEKLY on that
// weekday at that hour, minute 0.
const WED_1430 = new Date(2026, 9, 21, 14, 30);

function setup(value?: string) {
  const onChange = vi.fn();
  const utils = render(<RRuleEditor value={value} onChange={onChange} defaultDate={WED_1430} />);
  const last = () => onChange.mock.calls.at(-1)?.[0] as string;
  return { ...utils, onChange, last };
}

// A single-choice option: a role=radio (native or not) whose name starts with `re`.
const choose = (re: RegExp) => fireEvent.click(screen.getByRole('radio', { name: re }));
// Tolerant of the pre-touch markup (plain buttons, one-letter weekdays), so these
// string pins ran green BEFORE the refactor and prove it changed no grammar.
const freq = (name: string) =>
  fireEvent.click(screen.queryByRole('radio', { name }) ?? screen.getByRole('button', { name }));
const LETTER = { Mon: ['M', 0], Wed: ['W', 0], Fri: ['F', 0], Sun: ['S', 1] } as const;
const day = (name: keyof typeof LETTER) => {
  const [letter, i] = LETTER[name];
  fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getAllByRole('button', { name: letter })[i]);
};
const spin = (i: number | 'last') => {
  const all = screen.getAllByRole('spinbutton');
  return i === 'last' ? all[all.length - 1] : all[i];
};

describe('RRuleEditor -- the produced RRULE string is pinned', () => {
  it('defaults to weekly on the default date weekday and hour', () => {
    const { last } = setup();
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=14;BYMINUTE=0');
  });

  it('daily, yearly', () => {
    const { last } = setup();
    freq('Daily');
    expect(last()).toBe('RRULE:FREQ=DAILY;BYHOUR=14;BYMINUTE=0');
    freq('Yearly');
    expect(last()).toBe('RRULE:FREQ=YEARLY;BYHOUR=14;BYMINUTE=0');
  });

  it('interval', () => {
    const { last } = setup();
    fireEvent.change(spin(0), { target: { value: '3' } });
    expect(last()).toBe('RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=WE;BYHOUR=14;BYMINUTE=0');
    fireEvent.change(spin(0), { target: { value: '' } });
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=14;BYMINUTE=0');
  });

  it('weekday toggles keep MO..SU order', () => {
    const { last } = setup();
    day('Fri');
    day('Mon');
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=14;BYMINUTE=0');
    day('Wed');
    day('Sun');
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=MO,FR,SU;BYHOUR=14;BYMINUTE=0');
  });

  it('monthly by day of month', () => {
    const { last } = setup();
    freq('Monthly');
    expect(last()).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=15;BYHOUR=14;BYMINUTE=0');
    fireEvent.change(spin(1), { target: { value: '3' } });
    expect(last()).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=3;BYHOUR=14;BYMINUTE=0');
    fireEvent.change(spin(1), { target: { value: '45' } });
    expect(last()).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=31;BYHOUR=14;BYMINUTE=0');
  });

  it('monthly by ordinal weekday', () => {
    const { last } = setup();
    freq('Monthly');
    choose(/^The/);
    expect(last()).toBe('RRULE:FREQ=MONTHLY;BYDAY=WE;BYSETPOS=1;BYHOUR=14;BYMINUTE=0');
    const [pos, wd] = screen.getAllByRole('combobox');
    fireEvent.change(pos, { target: { value: '-1' } });
    fireEvent.change(wd, { target: { value: '6' } });
    expect(last()).toBe('RRULE:FREQ=MONTHLY;BYDAY=SU;BYSETPOS=-1;BYHOUR=14;BYMINUTE=0');
  });

  it('time', () => {
    const { last, container } = setup();
    fireEvent.change(container.querySelector('input[type="time"]')!, { target: { value: '07:45' } });
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=7;BYMINUTE=45');
  });

  it('ends on a date, after a count, never', () => {
    const { last, container } = setup();
    choose(/^On/);
    fireEvent.change(container.querySelector('input[type="date"]')!, { target: { value: '2026-12-31' } });
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=14;BYMINUTE=0;UNTIL=20261231Z');
    choose(/^After/);
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=14;BYMINUTE=0;COUNT=10');
    fireEvent.change(spin('last'), { target: { value: '5' } });
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=14;BYMINUTE=0;COUNT=5');
    choose(/^Never/);
    expect(last()).toBe('RRULE:FREQ=WEEKLY;BYDAY=WE;BYHOUR=14;BYMINUTE=0');
  });

  it.each([
    'RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=FR;BYSETPOS=-1;BYHOUR=8;BYMINUTE=30;COUNT=6',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0',
    'RRULE:FREQ=MONTHLY;BYMONTHDAY=3;BYHOUR=18;BYMINUTE=5',
  ])('round-trips %s unchanged', (rule) => {
    const { last } = setup(rule);
    expect(last()).toBe(rule);
  });
});

// PRE-EXISTING, not changed here: the editor writes UNTIL as a bare date plus Z
// ('20261231Z'), which the rrule library refuses to parse, so a schedule saved
// with an end date cannot be reopened in this editor. Pinned so a fix is a
// deliberate, visible change to the grammar.
it('an editor-written UNTIL does not reopen (pre-existing)', () => {
  expect(() => setup('RRULE:FREQ=DAILY;BYHOUR=6;BYMINUTE=15;UNTIL=20270101Z')).toThrow(/Invalid UNTIL value/);
});

describe('RRuleEditor -- labels and touch sizes', () => {
  it('every text-entry control has a wired label', () => {
    const { container } = setup();
    expect(screen.getByLabelText('Every')).toBe(spin(0));
    expect(screen.getByLabelText('At')).toBe(container.querySelector('input[type="time"]'));
    freq('Monthly');
    expect(screen.getByLabelText('Day of month')).toBe(spin(1));
    choose(/^The/);
    expect(screen.getByLabelText('Week of month').tagName).toBe('SELECT');
    expect(screen.getByLabelText('Weekday').tagName).toBe('SELECT');
    choose(/^On/);
    expect(screen.getByLabelText('End date')).toBe(container.querySelector('input[type="date"]'));
    choose(/^After/);
    expect(screen.getByLabelText('Occurrences')).toBe(spin('last'));
  });

  it('choice groups are named radiogroups; weekdays are named toggles', () => {
    setup();
    for (const g of ['Frequency', 'Ends']) expect(screen.getByRole('radiogroup', { name: g })).toBeTruthy();
    const days = within(screen.getByRole('group', { name: 'Repeat on' })).getAllByRole('button');
    expect(days.map(b => b.getAttribute('aria-label'))).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(days.map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false', 'false', 'false', 'false']);
    expect(screen.getByRole('radio', { name: 'Weekly' }).getAttribute('aria-checked')).toBe('true');
  });

  it('every control is 44px and every input 16px on a finger, nothing at 12px', () => {
    const { container } = setup();
    freq('Monthly');
    choose(/^The/);
    choose(/^After/);
    for (const el of container.querySelectorAll('button')) expect(el.className).toContain('coarse:min-h-11');
    const inputs = container.querySelectorAll('input, select');
    expect(inputs.length).toBeGreaterThanOrEqual(5);
    for (const el of inputs) {
      expect(el.className).toContain('coarse:text-lead');
      expect(el.className).toContain('coarse:min-h-11');
    }
    expect(container.innerHTML).not.toMatch(/\btext-xs\b/);
  });
});
