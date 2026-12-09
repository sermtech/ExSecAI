// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ChatVersesSetting } from '../../lib/types';

const s: { value: ChatVersesSetting | undefined; set: ReturnType<typeof vi.fn> } = { value: undefined, set: vi.fn() };
vi.mock('../../hooks/useSettings', () => ({ useChatVersesSetting: () => ({ value: s.value, set: s.set }) }));
import VersesMenuRow from './VersesMenuRow';

afterEach(() => cleanup());
const ON: ChatVersesSetting = { enabled: true, books: ['PRO', 'ECC'], translation: 'BSB' };

describe('the Bible verse row in the chat menu', () => {
  it('says On, turns verses off keeping books and translation, then closes the menu', () => {
    s.value = ON;
    s.set = vi.fn();
    const onDone = vi.fn();
    render(<VersesMenuRow onDone={onDone} />);
    const row = screen.getByRole('switch', { name: /Bible verse/ });
    expect(row.getAttribute('aria-checked')).toBe('true');
    expect(row.textContent).toContain('On');
    fireEvent.click(row);
    expect(s.set).toHaveBeenCalledWith({ ...ON, enabled: false });
    expect(onDone).toHaveBeenCalled();
  });

  it('says Off when off and turns it on', () => {
    s.value = { ...ON, enabled: false };
    s.set = vi.fn();
    render(<VersesMenuRow onDone={vi.fn()} />);
    const row = screen.getByRole('switch', { name: /Bible verse/ });
    expect(row.getAttribute('aria-checked')).toBe('false');
    expect(row.textContent).toContain('Off');
    fireEvent.click(row);
    expect(s.set).toHaveBeenCalledWith(ON);
  });

  it('renders nothing until the setting has loaded', () => {
    s.value = undefined;
    const { container } = render(<VersesMenuRow onDone={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});
