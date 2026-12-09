// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import JumpStrip from './JumpStrip';

afterEach(() => cleanup());

// Findability (docs/plans/2026-11-06-chat-nav-findability.md AC8): above the list,
// outside its scroll, one button per state that needs you plus Next.
describe('JumpStrip', () => {
  it('one button per non-zero state, named by count and word, plus Next', () => {
    const onJump = vi.fn();
    render(<JumpStrip counts={{ unread: 3, running: 2, error: 0 }} onJump={onJump} />);
    fireEvent.click(screen.getByRole('button', { name: /3 unread/ }));
    fireEvent.click(screen.getByRole('button', { name: /2 running/ }));
    expect(screen.queryByRole('button', { name: /error/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next chat that needs you' }));
    expect(onJump.mock.calls).toEqual([['unread'], ['running'], ['any']]);
  });

  it('each button carries its state glyph; only the running ring spins (the ONE moving thing, C2)', () => {
    const { container } = render(<JumpStrip counts={{ unread: 1, running: 1, error: 1 }} onJump={vi.fn()} />);
    expect(screen.getByRole('img', { name: 'Unread' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Error' })).toBeTruthy();
    const spinning = container.querySelectorAll('.motion-safe\\:animate-spin');
    expect(spinning).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'Running' }).contains(spinning[0])).toBe(true);
  });

  it('with nothing to report it says so, keeps its row, and offers no Next', () => {
    render(<JumpStrip counts={{ unread: 0, running: 0, error: 0 }} onJump={vi.fn()} />);
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
    expect(screen.getByRole('toolbar', { name: 'Chats that need you' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next chat that needs you' })).toBeNull();
  });

  it('Next names its keyboard shortcut', () => {
    render(<JumpStrip counts={{ unread: 1, running: 0, error: 0 }} onJump={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Next chat that needs you' }).getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+ArrowDown');
  });
});
