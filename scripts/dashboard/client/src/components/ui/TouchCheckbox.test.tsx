// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { TouchCheckbox } from './TouchCheckbox';

afterEach(cleanup);

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('TouchCheckbox', () => {
  it('is a checkbox: role, aria-checked, and toggles to the opposite value', () => {
    const onChange = vi.fn();
    render(<TouchCheckbox checked={false} onChange={onChange} aria-label="Pick" />);
    const box = screen.getByRole('checkbox', { name: 'Pick' });
    expect(box.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('24px with a mouse, 44px on a finger, with its own hit layer', () => {
    render(<TouchCheckbox checked onChange={() => {}} aria-label="Pick" />);
    expect(cls(screen.getByRole('checkbox'))).toEqual(expect.arrayContaining([
      'fine:h-6', 'fine:w-6', 'coarse:h-11', 'coarse:w-11', 'before:absolute',
    ]));
  });

  it('a surrounding label names it and clicking the label text toggles it', () => {
    const onChange = vi.fn();
    render(<label><TouchCheckbox checked onChange={onChange} /> Speak up</label>);
    fireEvent.click(screen.getByText('Speak up'));
    expect(onChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole('checkbox', { name: 'Speak up' })).toBeTruthy();
  });

  it('disabled does not toggle', () => {
    const onChange = vi.fn();
    render(<TouchCheckbox checked={false} onChange={onChange} disabled aria-label="Pick" />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).not.toHaveBeenCalled();
  });
});
