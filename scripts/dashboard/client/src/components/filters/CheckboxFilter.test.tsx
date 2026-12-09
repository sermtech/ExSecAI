// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { CheckboxFilter } from './CheckboxFilter';

afterEach(cleanup);

describe('CheckboxFilter', () => {
  it('draws touch checkboxes (44px on a finger), never 13px native ones', () => {
    const { container } = render(<CheckboxFilter label="Status" options={['Pending', 'Done']} selected={['Done']} onChange={() => {}} />);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    const done = screen.getByRole('checkbox', { name: 'Done' });
    expect(done.getAttribute('aria-checked')).toBe('true');
    expect((done.getAttribute('class') ?? '').split(/\s+/)).toContain('coarse:h-11');
  });

  it('tapping an option toggles it in the selection', () => {
    const onChange = vi.fn();
    render(<CheckboxFilter label="Status" options={['Pending', 'Done']} selected={['Done']} onChange={onChange} />);
    fireEvent.click(screen.getByText('Pending'));
    expect(onChange).toHaveBeenLastCalledWith(['Done', 'Pending']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Done' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
