// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import EditPersonaRow from './EditPersonaRow';

afterEach(cleanup);

describe('EditPersonaRow', () => {
  it('names the agent, opens its persona drawer and closes the kebab', () => {
    const onOpen = vi.fn();
    const close = vi.fn();
    render(<EditPersonaRow agent="studies-career" onOpen={onOpen} close={close} />);
    const row = screen.getByRole('button', { name: /Edit persona/ });
    expect(row.textContent).toContain('studies-career');
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith('studies-career');
    expect(close).toHaveBeenCalled();
    // A 44px target on a finger, like the kebab's other rows.
    expect(row.className).toContain('coarse:min-h-11');
  });
});
