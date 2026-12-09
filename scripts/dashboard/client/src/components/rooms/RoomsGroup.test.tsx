// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import RoomsGroup from './RoomsGroup';
import type { RoomSummary } from '../../lib/types';

afterEach(() => cleanup());

const room = (over: Partial<RoomSummary>): RoomSummary => ({
  slug: 'budget', title: 'Is the budget safe?', owner: 'money', participants: ['money', 'ministry'],
  mode: 'normal', status: 'open', opened: '2026-11-18', ...over,
});

describe('RoomsGroup', () => {
  it('lists open rooms under a Rooms heading and selects one on click', () => {
    const onSelect = vi.fn();
    render(<RoomsGroup rooms={[room({}), room({ slug: 'two', title: 'Second' })]} onSelect={onSelect} onNew={vi.fn()} />);
    const section = screen.getByTestId('rooms-section');
    expect(within(section).getByRole('heading', { name: 'Rooms' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Is the budget safe\?/ }));
    expect(onSelect).toHaveBeenCalledWith('budget');
    expect(screen.getByRole('button', { name: /Second/ })).toBeTruthy();
  });

  it('collapses closed rooms behind a toggle that shows their count', () => {
    render(<RoomsGroup rooms={[room({}), room({ slug: 'old', title: 'Old one', status: 'closed' })]} onSelect={vi.fn()} onNew={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Old one/ })).toBeNull();
    const toggle = screen.getByRole('button', { name: /Closed/ });
    expect(toggle.textContent).toContain('1');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /Old one/ })).toBeTruthy();
  });

  it('marks the selected room and a deliberate-mode room', () => {
    render(<RoomsGroup rooms={[room({ mode: 'deliberate' })]} selectedSlug="budget" onSelect={vi.fn()} onNew={vi.fn()} />);
    const row = screen.getByRole('button', { name: /Is the budget safe\?/ });
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.textContent).toContain('deliberate');
  });

  it('has a New room button even with no rooms, and says there are none', () => {
    const onNew = vi.fn();
    render(<RoomsGroup rooms={[]} onSelect={vi.fn()} onNew={onNew} />);
    fireEvent.click(screen.getByRole('button', { name: 'New room' }));
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(screen.getByText('No open rooms')).toBeTruthy();
  });

  it('every control keeps the 44px finger target mechanism', () => {
    render(<RoomsGroup rooms={[room({}), room({ slug: 'old', status: 'closed' })]} onSelect={vi.fn()} onNew={vi.fn()} />);
    for (const b of screen.getAllByRole('button')) expect(b.className).toContain('coarse:min-h-11');
  });

  it('showClosed starts with the closed rooms listed and no "No open rooms" line (the Closed chip)', () => {
    render(<RoomsGroup rooms={[room({ slug: 'old', title: 'Old one', status: 'closed' })]} showClosed onSelect={vi.fn()} onNew={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Old one/ })).toBeTruthy();
    expect(screen.queryByText('No open rooms')).toBeNull();
  });

  describe('Recently deleted', () => {
    const trash = [{ name: 'budget__2026-11-18_101500', slug: 'budget', title: 'Is the budget safe?' }];

    it('is absent without trashed rooms', () => {
      render(<RoomsGroup rooms={[room({})]} onSelect={vi.fn()} onNew={vi.fn()} trash={[]} onRestore={vi.fn()} />);
      expect(screen.queryByText(/Recently deleted/)).toBeNull();
    });

    it('lists trashed rooms behind a fold, each with a Restore button that names the trash entry', () => {
      const onRestore = vi.fn();
      render(<RoomsGroup rooms={[]} onSelect={vi.fn()} onNew={vi.fn()} trash={trash} onRestore={onRestore} />);
      const toggle = screen.getByRole('button', { name: /Recently deleted/ });
      expect(toggle.textContent).toContain('1');
      fireEvent.click(toggle);
      const restore = screen.getByRole('button', { name: /Restore budget__2026-11-18_101500/ });
      expect(restore.className).toContain('coarse:min-h-11');
      fireEvent.click(restore);
      expect(onRestore).toHaveBeenCalledWith('budget__2026-11-18_101500');
    });

    it('shows the server refusal (a 409 name collision) under the fold', () => {
      render(<RoomsGroup rooms={[]} onSelect={vi.fn()} onNew={vi.fn()} trash={trash} onRestore={vi.fn()} restoreError="A room named budget already exists" />);
      expect(screen.getByRole('alert').textContent).toContain('A room named budget already exists');
    });
  });
});
