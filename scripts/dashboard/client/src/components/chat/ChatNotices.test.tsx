// @vitest-environment jsdom
/**
 * The chat's own notice line (2026-11-09). Notices about a chat used to be
 * toasts, and the toast region sits under the app header -- on a phone, exactly
 * where the chat header is, so every voice send's "Sent to X - Undo" covered
 * the chat switcher for 6s. They now take a row of their own under the chat.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ChatNotices } from './ChatNotices';
import type { Notice } from '../../hooks/useNoticeQueue';

afterEach(cleanup);

const n = (id: string, message: string, extra: Partial<Notice> = {}): Notice => ({ id, type: 'info', message, ...extra });

describe('ChatNotices', () => {
  it('renders nothing when there is no notice, so it takes no row', () => {
    const { container } = render(<ChatNotices notices={[]} onHide={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows each notice as a line in the chat notices region', () => {
    render(<ChatNotices notices={[n('a', 'Sent to Anita'), n('b', 'Not connected yet', { type: 'error' })]} onHide={vi.fn()} />);
    const region = screen.getByRole('status', { name: 'Chat notices' });
    expect(region.textContent).toContain('Sent to Anita');
    expect(region.textContent).toContain('Not connected yet');
  });

  // "Did you mean X? Your words are in its composer -- press Send." and a
  // server's failure text do not fit one phone line; a cut-off notice is no notice.
  it('wraps a long message instead of cutting it off', () => {
    render(<ChatNotices notices={[n('a', 'Rename failed: the server refused the new title because it is too long')]} onHide={vi.fn()} />);
    const text = screen.getByText(/Rename failed/);
    expect((text.getAttribute('class') ?? '').split(/\s+/)).not.toContain('truncate');
  });

  it('runs the action once and hides that notice', () => {
    const onClick = vi.fn();
    const onHide = vi.fn();
    render(<ChatNotices notices={[n('a', 'Sent to Anita', { action: { label: 'Undo', onClick } })]} onHide={onHide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onHide).toHaveBeenCalledWith('a');
  });

  it('dismisses a notice from its own close button', () => {
    const onHide = vi.fn();
    render(<ChatNotices notices={[n('a', 'Sent to Anita')]} onHide={onHide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onHide).toHaveBeenCalledWith('a');
  });

  it('collapses identical notices into one line with a count, dismissed together', () => {
    const onHide = vi.fn();
    render(<ChatNotices notices={[n('a', 'Not connected yet', { type: 'error' }), n('b', 'Not connected yet', { type: 'error' })]} onHide={onHide} />);
    expect(screen.getAllByText(/Not connected yet/)).toHaveLength(1);
    expect(screen.getByText('x2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onHide).toHaveBeenCalledWith('a');
    expect(onHide).toHaveBeenCalledWith('b');
  });
});
