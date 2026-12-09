// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ToastProvider } from '../contexts/ToastContext';
import { useToast } from '../hooks/useToast';
import Toast from './Toast';
import { publishChatPanelOpen } from '../lib/chat-open';

afterEach(cleanup);

function Trigger({ onAction }: { onAction: () => void }) {
  const { showToast } = useToast();
  return <button onClick={() => showToast('info', 'Started a new chat', 0, { label: 'Discard previous', onClick: onAction })}>go</button>;
}

describe('Toast action', () => {
  it('renders the action as a button that runs once and closes the toast', () => {
    const onAction = vi.fn();
    render(<ToastProvider><Trigger onAction={onAction} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('go'));
    fireEvent.click(screen.getByRole('button', { name: 'Discard previous' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Started a new chat')).toBeNull();
  });
});

function Burst({ n, message = 'Task updated' }: { n: number; message?: string }) {
  const { showToast } = useToast();
  return <button onClick={() => { for (let i = 0; i < n; i++) showToast('success', message, 0); }}>burst</button>;
}

/*
 * SHELL-06 = TASKS-13 = CHAT-15 = BUILD-25 (2026-10-27): the region was
 * `fixed top-4 right-4`, ON the 52px header, so a toast covered the status
 * island, Phoenix/Rec and the chat toggle for 5s, and its 10% status tint over
 * nothing made it see-through. A bulk Pause of two tasks stacked "Task updated"
 * twice.
 */
describe('Toast placement and weight', () => {
  it('sits below the header (and clear of a docked chat panel) on a wide screen, never on it', () => {
    render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const region = screen.getByRole('region', { name: 'Notifications' });
    const c = (region.getAttribute('class') ?? '').split(/\s+/);
    expect(c).toEqual(expect.arrayContaining([
      'lg:top-[calc(var(--header-height)+0.5rem)]', 'lg:right-[calc(var(--panel-docked-width,0px)+1rem)]', 'z-toast',
    ]));
    expect(c).not.toContain('top-4');
  });

  /*
   * 2026-11-09: on a phone the region sat under the app header, which is where
   * the full-width chat sheet draws ITS header -- the chat switcher and the
   * menu -- so every toast cost a dismiss tap before switching chats. Below lg
   * it now stands on the bottom tab bar instead.
   */
  it('stands on the bottom tab bar on a phone WHILE THE CHAT IS OPEN, not over the chat header', () => {
    publishChatPanelOpen(true);
    try {
      render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
      fireEvent.click(screen.getByText('burst'));
      const c = (screen.getByRole('region', { name: 'Notifications' }).getAttribute('class') ?? '').split(/\s+/);
      expect(c).toContain('bottom-[calc(var(--tabbar-height)+env(safe-area-inset-bottom)+0.5rem)]');
      expect(c).toContain('lg:bottom-auto');
      expect(c).not.toContain('top-[calc(var(--header-height)+0.5rem)]');
    } finally { publishChatPanelOpen(false); }
  });

  // With the chat closed the top is clear, and the bottom holds pinned page
  // actions (Settings' Save bar, Live Assist's Start), so it stays under the header.
  it('stays under the header on a phone while the chat is closed', () => {
    publishChatPanelOpen(false);
    render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const c = (screen.getByRole('region', { name: 'Notifications' }).getAttribute('class') ?? '').split(/\s+/);
    expect(c).toContain('top-[calc(var(--header-height)+0.5rem)]');
    expect(c.some((x) => x.startsWith('bottom-['))).toBe(false);
  });

  it('has a close button a finger can hit (44px on a touch screen)', () => {
    render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const c = (screen.getByRole('button', { name: 'Dismiss' }).getAttribute('class') ?? '').split(/\s+/);
    expect(c).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11']));
  });

  it('a sideways finger swipe dismisses the toast; a short drag does not', () => {
    render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const card = screen.getByRole('alert');
    fireEvent.pointerDown(card, { clientX: 100, pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(card, { clientX: 120, pointerId: 1, pointerType: 'touch' });
    expect(screen.queryByRole('alert')).not.toBeNull();
    fireEvent.pointerDown(card, { clientX: 100, pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(card, { clientX: 200, pointerId: 1, pointerType: 'touch' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // A mouse drag across the text is a selection (copying an error), not a swipe.
  it('a mouse drag does not dismiss it', () => {
    render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const card = screen.getByRole('alert');
    fireEvent.pointerDown(card, { clientX: 100, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(card, { clientX: 300, pointerId: 1, pointerType: 'mouse' });
    expect(screen.queryByRole('alert')).not.toBeNull();
  });

  it('is an opaque surface, not a translucent tint', () => {
    render(<ToastProvider><Burst n={1} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const c = (screen.getByRole('alert').getAttribute('class') ?? '').split(/\s+/);
    expect(c).toContain('bg-surface');
    expect(c.some(x => /^bg-.*\/\d+$/.test(x))).toBe(false);
  });

  it('collapses identical toasts fired in a burst into one with a count, and dismisses them together', () => {
    render(<ToastProvider><Burst n={3} /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('burst'));
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toMatch(/Task updated/);
    expect(alerts[0].textContent).toMatch(/x3/);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps different messages apart', () => {
    function Two() {
      const { showToast } = useToast();
      return <button onClick={() => { showToast('success', 'Saved', 0); showToast('error', 'Failed', 0); }}>two</button>;
    }
    render(<ToastProvider><Two /><Toast /></ToastProvider>);
    fireEvent.click(screen.getByText('two'));
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });
});
