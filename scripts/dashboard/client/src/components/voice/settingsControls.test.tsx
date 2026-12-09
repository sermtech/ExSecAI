// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { CheckboxField, ToggleGroup } from './settingsControls';
import { PRESSED_CLASS } from '../ui/Button';

afterEach(cleanup);

describe('CheckboxField', () => {
  it('is a touch checkbox named by its label (44px on a finger)', () => {
    const { container } = render(<CheckboxField label="Auto-send" checked onChange={() => {}} />);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    const box = screen.getByRole('checkbox', { name: 'Auto-send' });
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect((box.getAttribute('class') ?? '').split(/\s+/)).toContain('coarse:h-11');
  });

  it('the label text toggles it; disabled does not', () => {
    const onChange = vi.fn();
    const { rerender } = render(<CheckboxField label="Auto-send" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByText('Auto-send'));
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<CheckboxField label="Auto-send" checked={false} disabled onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('ToggleGroup', () => {
  it('draws the pressed option NEUTRAL, never an accent fill (SET-07, house rule C1)', () => {
    render(
      <ToggleGroup
        value="b"
        options={[{ value: 'a', label: 'One' }, { value: 'b', label: 'Two' }]}
        onChange={() => {}}
      />,
    );
    const pressed = screen.getByRole('button', { name: 'Two' });
    expect(pressed.getAttribute('aria-pressed')).toBe('true');
    const classes = (pressed.getAttribute('class') ?? '').split(/\s+/);
    for (const c of PRESSED_CLASS.split(' ')) expect(classes).toContain(c);
    expect(classes).not.toContain('bg-accent');
    expect(screen.getByRole('button', { name: 'One' }).getAttribute('aria-pressed')).toBe('false');
  });
});
