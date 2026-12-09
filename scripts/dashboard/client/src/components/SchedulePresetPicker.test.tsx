// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import SchedulePresetPicker from './SchedulePresetPicker';
import { SCHEDULE_PRESETS } from '../lib/schedule-presets';

afterEach(cleanup);

function setup(currentSchedule?: string) {
  const h = { onSchedule: vi.fn(), onUnschedule: vi.fn(), onCancel: vi.fn() };
  const utils = render(<SchedulePresetPicker currentSchedule={currentSchedule} {...h} />);
  return { ...utils, ...h };
}
// A preset row: role=radio after the touch pass, a plain button before it.
const row = (name: string) =>
  screen.queryByRole('radio', { name }) ?? screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('SchedulePresetPicker -- the produced schedule string is pinned', () => {
  it.each(SCHEDULE_PRESETS.map(p => [p.label, p.value]))('preset "%s" sets %s', (label, value) => {
    const { onSchedule } = setup();
    fireEvent.click(row(label));
    click('Set');
    expect(onSchedule).toHaveBeenCalledExactlyOnceWith(value);
  });

  it('pins the preset table itself', () => {
    expect(SCHEDULE_PRESETS.map(p => p.value)).toEqual([
      'every 30 minutes', 'every 1 hour', 'every 5 hours', 'every 12 hours',
      'daily 9:00 AM', 'daily 12:00 PM', 'daily 5:00 PM', 'weekly Monday 9:00',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0',
      'RRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1;BYHOUR=9;BYMINUTE=0',
    ]);
  });

  it('Other sends the trimmed text; empty disables Set', () => {
    const { onSchedule } = setup();
    fireEvent.click(row('Other...'));
    expect((screen.getByRole('button', { name: 'Set' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('e.g. daily 3:00 PM, every 2 hours'), { target: { value: '  daily 3:00 PM ' } });
    click('Set');
    expect(onSchedule).toHaveBeenCalledExactlyOnceWith('daily 3:00 PM');
  });

  it('a current preset reopens selected and Update re-sends it', () => {
    const { onSchedule } = setup('daily 9:00 AM');
    click('Update');
    expect(onSchedule).toHaveBeenCalledExactlyOnceWith('daily 9:00 AM');
  });

  it('a current non-preset text reopens in Other verbatim', () => {
    const { onSchedule } = setup('every 2 hours');
    expect((screen.getByPlaceholderText('e.g. daily 3:00 PM, every 2 hours') as HTMLInputElement).value).toBe('every 2 hours');
    click('Update');
    expect(onSchedule).toHaveBeenCalledExactlyOnceWith('every 2 hours');
  });

  it('a current custom RRULE reopens in Advanced and round-trips', () => {
    const rule = 'RRULE:FREQ=MONTHLY;BYMONTHDAY=3;BYHOUR=18;BYMINUTE=5';
    const { onSchedule } = setup(rule);
    click('Update');
    expect(onSchedule).toHaveBeenCalledExactlyOnceWith(rule);
  });

  it('Advanced edits reach onSchedule', () => {
    const { onSchedule } = setup('RRULE:FREQ=MONTHLY;BYMONTHDAY=3;BYHOUR=18;BYMINUTE=5');
    fireEvent.click(row('Daily'));
    click('Update');
    expect(onSchedule).toHaveBeenCalledExactlyOnceWith('RRULE:FREQ=DAILY;BYHOUR=18;BYMINUTE=5');
  });

  it('Remove and Cancel', () => {
    const { onUnschedule, onCancel, onSchedule } = setup('daily 9:00 AM');
    click('Remove');
    click('Cancel');
    expect(onUnschedule).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSchedule).not.toHaveBeenCalled();
  });

  it('no Remove without a current schedule', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});

describe('SchedulePresetPicker -- labels and touch sizes', () => {
  it('presets are a radiogroup named Schedule with the selection checked', () => {
    setup('daily 9:00 AM');
    const group = screen.getByRole('radiogroup', { name: 'Schedule' });
    expect(group).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Daily 9:00 AM' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Daily 5:00 PM' }).getAttribute('aria-checked')).toBe('false');
  });

  it('the Other input has a wired label and help', () => {
    setup();
    fireEvent.click(row('Other...'));
    const input = screen.getByLabelText('Custom schedule');
    expect(input.getAttribute('placeholder')).toBe('e.g. daily 3:00 PM, every 2 hours');
    expect(input.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('every control is 44px and every input 16px on a finger; the list does not scroll inside the card on touch', () => {
    const { container } = setup('daily 9:00 AM');
    fireEvent.click(row('Other...'));
    for (const el of container.querySelectorAll('button')) expect(el.className).toContain('coarse:min-h-11');
    for (const el of container.querySelectorAll('input')) expect(el.className).toContain('coarse:text-lead');
    expect(screen.getByRole('radiogroup', { name: 'Schedule' }).className).toContain('coarse:max-h-none');
    expect(container.innerHTML).not.toMatch(/\btext-xs\b|transition-transform/);
  });
});
