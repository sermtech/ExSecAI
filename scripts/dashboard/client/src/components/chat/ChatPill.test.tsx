// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ChatActivityMap } from '../../hooks/useChatActivity';
import { TOGGLE_CHAT_PANEL_EVENT, publishChatPanelOpen } from '../../lib/chat-open';

const state = vi.hoisted(() => ({ compact: false, activity: {} as ChatActivityMap }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => state.compact, useIsCompact: () => state.compact }));
vi.mock('../../hooks/useChatActivity', () => ({ useChatActivity: () => ({ activity: state.activity, connected: true }) }));

import ChatPill from './ChatPill';

afterEach(() => {
  cleanup();
  publishChatPanelOpen(false);
  state.compact = false;
  state.activity = {};
  vi.useRealTimers();
});

function renderPill(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ChatPill />
    </MemoryRouter>,
  );
}

const running = (startedAt: number | null): ChatActivityMap => ({
  'general/a': { workspaceId: 'general', chatId: 'a', state: 'running', startedAt, lastAction: null, harness: 'pi', title: null, errorText: null },
});

describe('ChatPill (desktop chat pill, calm redesign D10)', () => {
  it('idle: a neutral pill saying Chat with the Ctrl J hint, named for its action', () => {
    renderPill();
    const pill = screen.getByRole('button', { name: 'Open chat (Ctrl+J)' });
    expect(pill.textContent).toContain('Chat');
    expect(pill.textContent).toContain('Ctrl J');
    // C1: the page keeps its one accent fill; the pill is never a second one.
    expect(pill.className).not.toMatch(/\bbg-accent\b/);
    expect(pill.className).toContain('bg-surface');
  });

  it('opens the panel through the SAME function as the header button (the toggle event)', () => {
    const seen = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    renderPill();
    fireEvent.click(screen.getByRole('button', { name: /open chat/i }));
    expect(seen).toHaveBeenCalledTimes(1);
    window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
  });

  it('is not drawn below lg: a phone keeps its Chat tab and shows no pill', () => {
    state.compact = true;
    renderPill();
    expect(screen.queryByRole('button', { name: /open chat/i })).toBeNull();
  });

  it('hides while the panel is open (the panel is where it would point)', () => {
    renderPill();
    expect(screen.getByRole('button', { name: /open chat/i })).toBeTruthy();
    act(() => publishChatPanelOpen(true));
    expect(screen.queryByRole('button', { name: /open chat/i })).toBeNull();
    act(() => publishChatPanelOpen(false));
    expect(screen.getByRole('button', { name: /open chat/i })).toBeTruthy();
  });

  it('is not drawn on a workspace page or a full-bleed route', () => {
    renderPill('/workspaces/fw-1');
    expect(screen.queryByRole('button', { name: /open chat/i })).toBeNull();
    cleanup();
    renderPill('/ide');
    expect(screen.queryByRole('button', { name: /open chat/i })).toBeNull();
  });

  it('working: a spinner, the word Working and a ticking mono elapsed time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    state.activity = running(100_000 - 42_000);
    renderPill();
    const pill = screen.getByRole('button', { name: 'Open chat. A chat is working, 0:42 (Ctrl+J)' });
    expect(pill.textContent).toContain('Working');
    expect(pill.querySelector('.animate-spin')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole('button', { name: /working, 0:44/ })).toBeTruthy();
  });

  it('unread: a dot and "2 new replies"', () => {
    state.activity = {
      'w1/a': { workspaceId: 'w1', chatId: 'a', state: 'unread', startedAt: null, lastAction: null, harness: 'pi', title: null, errorText: null },
      'w2/b': { workspaceId: 'w2', chatId: 'b', state: 'unread', startedAt: null, lastAction: null, harness: 'pi', title: null, errorText: null },
    };
    renderPill();
    const pill = screen.getByRole('button', { name: 'Open chat. 2 new replies (Ctrl+J)' });
    expect(pill.textContent).toContain('2 new replies');
    expect(pill.querySelector('[data-pill-dot]')).toBeTruthy();
  });

  it('while shown, the document reserves its lane for focus and scroll-into-view (never parks a control under it)', () => {
    renderPill();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('88px');
    act(() => publishChatPanelOpen(true));
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });

  it('is a 44px target on a coarse pointer and 40px with a mouse', () => {
    renderPill();
    const cls = screen.getByRole('button', { name: /open chat/i }).className;
    expect(cls).toContain('h-10');
    expect(cls).toContain('coarse:h-11');
  });
});
