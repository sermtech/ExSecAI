// @vitest-environment jsdom
/**
 * The "Recently deleted" disclosure on /agents and /skills: a recovery path, so
 * it is one quiet row that names the count, and opens to the trashed items with
 * Restore on each.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import RecentlyDeleted from './RecentlyDeleted';

const ITEMS = [
  { name: 'old-agent', stamp: '1', at: '2026-10-01T00:00:00Z' },
  { name: 'older-agent', stamp: '2', at: '2026-09-01T00:00:00Z' },
];

afterEach(cleanup);

describe('RecentlyDeleted', () => {
  it('starts closed and still says how many items are in the trash', () => {
    render(<RecentlyDeleted items={ITEMS} kind="agent" onRestore={vi.fn()} restoring={false} />);
    const toggle = screen.getByRole('button', { name: /Recently deleted/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('(2)');
    expect(screen.queryByRole('button', { name: 'Restore old-agent' })).toBeNull();
  });

  it('opens to every item, and Restore names and restores that item', () => {
    const onRestore = vi.fn();
    render(<RecentlyDeleted items={ITEMS} kind="agent" onRestore={onRestore} restoring={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Recently deleted/ }));
    expect(screen.getByRole('button', { name: /Recently deleted/ }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Restore older-agent' }));
    expect(onRestore).toHaveBeenCalledWith('older-agent');
    expect(screen.getByRole('button', { name: 'Restore old-agent' })).toBeTruthy();
  });

  it('disables Restore while a restore is in flight', () => {
    render(<RecentlyDeleted items={ITEMS} kind="skill" onRestore={vi.fn()} restoring={true} />);
    fireEvent.click(screen.getByRole('button', { name: /Recently deleted/ }));
    expect((screen.getByRole('button', { name: 'Restore old-agent' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
