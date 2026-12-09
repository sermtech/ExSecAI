// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ScheduleViewToggle from './ScheduleViewToggle';

afterEach(cleanup);

describe('ScheduleViewToggle', () => {
  it('is a named group whose buttons say which view is on', () => {
    render(<ScheduleViewToggle viewMode="calendar" onToggle={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'View' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Calendar' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('calls onToggle with the mode tapped', () => {
    const onToggle = vi.fn();
    render(<ScheduleViewToggle viewMode="calendar" onToggle={onToggle} />);
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(onToggle).toHaveBeenCalledWith('list');
  });

  it('sizes for the finger, not the window', () => {
    render(<ScheduleViewToggle viewMode="list" onToggle={vi.fn()} />);
    for (const b of screen.getAllByRole('button')) {
      expect(b.className).toContain('coarse:min-h-11');
      expect(b.className).not.toContain('touch-compact');
    }
  });
});
