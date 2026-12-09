// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import PromptCard, { type PromptCardProps } from './PromptCard';
import type { Prompt } from '../../lib/types';
import { installMatchMedia } from '../../test-utils/chat-surface-fixtures';

vi.mock('../../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ destination: null }) }));
vi.mock('../../hooks/useSettings', () => ({ usePromptRunTarget: () => ({ target: 'current', setTarget: vi.fn() }) }));
vi.mock('../../hooks/useWorkspaces', () => ({ useWorkspaces: () => ({ data: [{ id: 'w1', name: 'Church site' }] }) }));
vi.mock('../../hooks/useFavorites', () => ({ useIsFavorited: () => undefined, useToggleFavorite: () => vi.fn() }));

const BASE: Prompt = {
  id: 'p1', title: 'Standup', text: 'Summarise yesterday', folder: 'General', tags: ['daily'],
  variables: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
};

function setup(over: Partial<Prompt> = {}, props: Partial<PromptCardProps> = {}) {
  const handlers = {
    onOpen: vi.fn(), onRun: vi.fn(), onCompose: vi.fn(), onCopy: vi.fn(), onRuns: vi.fn(),
    onTogglePin: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn(), onSchedule: vi.fn(),
    onUnschedule: vi.fn(), onToggleSchedule: vi.fn(),
  };
  const { container } = render(
    <PromptCard prompt={{ ...BASE, ...over }} pinned={false} highlighted={false} navIndex={0} {...handlers} {...props} />,
  );
  return { handlers, card: container.firstElementChild as HTMLElement };
}
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More actions for Standup' }));
const menuLabels = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent?.trim());

beforeEach(() => installMatchMedia(false));
afterEach(cleanup);

describe('PromptCard', () => {
  it('shows the project NAME when the prompt is bound to one, and the id when the list lacks it', () => {
    const { card } = setup({ workspace: 'w1', access: 'full' });
    expect(within(card).getByText('Church site')).toBeTruthy();
    cleanup();
    const second = setup({ workspace: 'gone', access: 'read-only' });
    expect(within(second.card).getByText('gone')).toBeTruthy();
  });

  it('shows no project badge for a prompt without one', () => {
    const { card } = setup();
    expect(within(card).queryByText('Church site')).toBeNull();
  });

  it('the face holds only title, star, Copy, the split Run button and one overflow', () => {
    const { card } = setup();
    const names = within(card).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names).toEqual([
      'Edit Standup',
      'Add Standup to favorites',
      'Copy Standup',
      expect.stringMatching(/^Run Standup/),
      'Choose where to run Standup',
      'More actions for Standup',
    ]);
  });

  it('the title truncates and carries the full string as a title attribute', () => {
    setup();
    const title = screen.getByRole('button', { name: 'Edit Standup' });
    expect(title.getAttribute('title')).toBe('Standup');
    expect(title.querySelector('.truncate')).not.toBeNull();
  });

  it('every secondary action of an unscheduled prompt is in the overflow, Delete last', () => {
    setup();
    openMenu();
    expect(menuLabels()).toEqual(['Runs', 'Schedule', 'Pin to top', 'Duplicate', 'Delete']);
  });

  it('Copy is on the face, one tap, and stays out of the menu', () => {
    const { handlers } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Standup' }));
    expect(handlers.onCopy).toHaveBeenCalledTimes(1);
    expect(handlers.onOpen).not.toHaveBeenCalled();
    openMenu();
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: 'Copy' })).toBeNull();
  });

  it('each overflow item calls its handler', () => {
    const { handlers } = setup();
    const pick = (name: string) => { openMenu(); fireEvent.click(screen.getByRole('menuitem', { name })); };
    pick('Runs'); expect(handlers.onRuns).toHaveBeenCalledTimes(1);
    pick('Pin to top'); expect(handlers.onTogglePin).toHaveBeenCalledTimes(1);
    pick('Duplicate'); expect(handlers.onDuplicate).toHaveBeenCalledTimes(1);
    pick('Delete'); expect(handlers.onDelete).toHaveBeenCalledTimes(1);
  });

  it('Run stays outside the menu', () => {
    const { handlers } = setup();
    openMenu();
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: /^Run / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Run Standup/ }));
    expect(handlers.onRun).toHaveBeenCalledWith('current');
  });

  it('Schedule opens the preset picker inside the card', () => {
    setup();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Schedule' }));
    expect(screen.getByRole('radiogroup', { name: 'Schedule' })).toBeTruthy();
  });

  it('a running schedule: Edit schedule + Pause in the menu, next run readable on the face', () => {
    const nextRun = new Date(Date.now() + 3 * 3600_000 + 60_000).toISOString();
    const { handlers } = setup({ schedule: 'daily 09:00', status: 'Pending', nextRun });
    expect(screen.getByText(/^next in 3h/)).toBeTruthy();
    openMenu();
    expect(menuLabels()).toEqual(['Runs', 'Edit schedule', 'Pause schedule', 'Pin to top', 'Duplicate', 'Delete']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause schedule' }));
    expect(handlers.onToggleSchedule).toHaveBeenCalledTimes(1);
  });

  it('a paused schedule says Paused on the face and offers Resume', () => {
    setup({ schedule: 'daily 09:00', status: 'Paused' });
    expect(screen.getByText('Paused')).toBeTruthy();
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Resume schedule' })).toBeTruthy();
  });

  it('an RRULE schedule reads as a human label; the chip truncates and keeps the full rule in its title', () => {
    const rule = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0';
    setup({ schedule: rule, status: 'Pending' });
    expect(screen.queryByText(rule)).toBeNull();
    const chip = screen.getByText('Weekdays at 9:00 AM');
    expect(chip.className).toMatch(/truncate/);
    expect(chip.className).not.toMatch(/font-mono/);
    expect(chip.getAttribute('title')).toBe(rule);
  });

  it('a legacy schedule string is shown as written', () => {
    setup({ schedule: 'daily 9:00 AM', status: 'Pending' });
    expect(screen.getByText('daily 9:00 AM')).toBeTruthy();
  });

  it('the opening text is prose, not monospace', () => {
    setup();
    expect(screen.getByText('Summarise yesterday').className).not.toMatch(/font-mono/);
  });

  it('compact (phone): the title gets the row -- no leading icon, the star moves into the overflow, Copy stays', () => {
    const { card } = setup({}, { compact: true });
    const names = within(card).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names).toEqual([
      'Edit Standup',
      'Copy Standup',
      expect.stringMatching(/^Run Standup/),
      'Choose where to run Standup',
      'More actions for Standup',
    ]);
    openMenu();
    expect(menuLabels()).toEqual(['Add to favorites', 'Runs', 'Schedule', 'Pin to top', 'Duplicate', 'Delete']);
  });

  it('pinned shows a non-interactive pin glyph and the menu offers Unpin', () => {
    setup({}, { pinned: true });
    const glyph = screen.getByRole('img', { name: 'Pinned' });
    expect(glyph.closest('button')).toBeNull();
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Unpin' })).toBeTruthy();
  });

  it('unpinned shows no pin glyph', () => {
    setup();
    expect(screen.queryByRole('img', { name: 'Pinned' })).toBeNull();
  });

  it('the title opens the editor', () => {
    const { handlers } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Standup' }));
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
  });
});
