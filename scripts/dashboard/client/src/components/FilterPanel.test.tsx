// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { FilterModal } from './FilterPanel';
import { getDefaultFilters } from '../lib/filterEngine';

afterEach(cleanup);

const open = (enabled: boolean, onUpdateFilters = vi.fn()) => {
  render(
    <FilterModal
      isOpen
      onClose={vi.fn()}
      tasks={[]}
      filters={{ ...getDefaultFilters(), enabled }}
      filterCount={0}
      onUpdateFilters={onUpdateFilters}
      onClearFilters={vi.fn()}
    />,
  );
  return onUpdateFilters;
};

describe('FilterModal master switch', () => {
  it('Enable Filters is a touch checkbox (ui/TouchCheckbox), not a 13px native box', () => {
    open(false);
    const box = screen.getByRole('checkbox', { name: 'Enable Filters' });
    expect(box.tagName).toBe('BUTTON');
    expect(box.getAttribute('aria-checked')).toBe('false');
  });

  it('toggling it sends the opposite of the current state', () => {
    const off = open(false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Filters' }));
    expect(off).toHaveBeenCalledWith({ enabled: true });
    cleanup();
    const on = open(true);
    expect(screen.getByRole('checkbox', { name: 'Enable Filters' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Filters' }));
    expect(on).toHaveBeenCalledWith({ enabled: false });
  });
});
