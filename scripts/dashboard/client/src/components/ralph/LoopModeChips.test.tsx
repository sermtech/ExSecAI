// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { LoopModeChips } from './LoopModeChips';

afterEach(cleanup);

const filters = { search: '', status: 'all', mode: 'all', categories: [] };

describe('LoopModeChips', () => {
  it('filters to goal loops with a Goal chip', () => {
    const onChange = vi.fn();
    render(<LoopModeChips filters={filters} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Goal' }));
    expect(onChange).toHaveBeenCalledWith({ ...filters, mode: 'goal' });
  });

  it('marks the active mode pressed', () => {
    render(<LoopModeChips filters={{ ...filters, mode: 'goal' }} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Goal' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false');
  });
});
