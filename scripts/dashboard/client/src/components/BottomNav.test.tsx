// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import BottomNav from './BottomNav';
import { CLOSE_CHAT_PANEL_EVENT, TOGGLE_CHAT_PANEL_EVENT, publishChatPanelOpen, openChatsSheet } from '../lib/chat-open';
import type { ChatActivityMap } from '../hooks/useChatActivity';

const activity = vi.hoisted(() => ({ map: {} as ChatActivityMap }));
vi.mock('../lib/chat-open', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/chat-open')>()), openChatsSheet: vi.fn() }));
vi.mock('../hooks/useChatActivity', () => ({ useChatActivity: () => ({ activity: activity.map, connected: true }) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(openChatsSheet).mockClear();
  publishChatPanelOpen(false);
  activity.map = {};
  sessionStorage.clear();
});

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="where">{pathname + search}</div>;
}

function renderNavAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BottomNav />
      <Where />
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId('where').textContent;
const moreLink = () => screen.getByText('More').closest('a') as HTMLAnchorElement;

function renderNav(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BottomNav />
    </MemoryRouter>,
  );
}

describe('BottomNav (the phone tab bar, calm redesign 2026-10-27)', () => {
  it('renders the five tabs: Home, Tasks, Chat, Assist, More', () => {
    renderNav();
    for (const label of ['Home', 'Tasks', 'Chat', 'Assist', 'More']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it('sizes itself against the VIEWPORT, not the document', () => {
    // Regression guard for the measured defect: `fixed left-0 right-0` resolves
    // against the initial containing block, which a mobile browser widens to an
    // overflowing document -- the nav became 477px inside a 390px screen and the
    // last tab could not be tapped on any page. 100vw resolves against the
    // layout viewport, so overflow introduced anywhere else cannot reach it.
    const { container } = renderNav();
    const bar = container.firstElementChild as HTMLElement;
    const cls = bar.className;
    expect(cls).toContain('fixed');
    expect(cls).toContain('w-screen');
    expect(cls).not.toContain('right-0');
  });

  it('gives every tab a real tap target and keeps them in one row', () => {
    const { container } = renderNav();
    const bar = container.firstElementChild as HTMLElement;
    expect(bar.className).toContain('flex');
    const tabs = Array.from(bar.querySelectorAll('a, button'));
    expect(tabs).toHaveLength(5);
    for (const tab of tabs) {
      expect(tab.className).toContain('flex-1');
      expect(tab.className).toContain('min-h-[44px]');
    }
  });

  it('the Chat tab toggles the chat panel and shows it as current while open', () => {
    const seen = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    renderNav('/tasks');
    const chat = screen.getByRole('button', { name: /chat/i });
    expect(chat.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(chat);
    expect(seen).toHaveBeenCalledTimes(1);
    window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    act(() => { publishChatPanelOpen(true); });
    expect(chat.getAttribute('aria-pressed')).toBe('true');
    // While the chat covers the page, the page's tab is not "current".
    expect(screen.getByText('Tasks').closest('a')?.getAttribute('aria-current')).not.toBe('page');
  });

  it('More opens /more and Assist opens /live-assist', () => {
    renderNav();
    expect(screen.getByText('More').closest('a')?.getAttribute('href')).toBe('/more');
    expect(screen.getByText('Assist').closest('a')?.getAttribute('href')).toBe('/live-assist');
  });

  it('keeps More current on every page that is not a tab of its own (SHELL-08)', () => {
    renderNav('/councils');
    expect(screen.getByText('More').closest('a')?.getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Home').closest('a')?.getAttribute('aria-current')).toBeNull();
    cleanup();
    renderNav('/tasks/abc');
    expect(screen.getByText('More').closest('a')?.getAttribute('aria-current')).toBeNull();
    expect(screen.getByText('Tasks').closest('a')?.getAttribute('aria-current')).toBe('page');
  });

  it('More is not current while the chat covers the page', () => {
    renderNav('/councils');
    act(() => { publishChatPanelOpen(true); });
    expect(screen.getByText('More').closest('a')?.getAttribute('aria-current')).toBeNull();
  });

  it('unread replies show as a dot and a count on the Chat tab ("Chat 2"), the pill rule', () => {
    const unread = (ws: string) => ({ workspaceId: ws, chatId: 'c', state: 'unread' as const, startedAt: null, lastAction: null, harness: 'pi', title: null, errorText: null });
    activity.map = { 'w1/c': unread('w1'), 'w2/c': unread('w2') };
    renderNav();
    const chat = screen.getByRole('button', { name: /chat/i });
    expect(chat.textContent).toContain('Chat 2');
    expect(chat.getAttribute('aria-label')).toBe('Chat, 2 new replies, hold for open chats');
    expect(chat.querySelector('[data-tab-dot]')).toBeTruthy();
  });

  it('no dot and a plain "Chat" when nothing waits', () => {
    renderNav();
    const chat = screen.getByRole('button', { name: /chat/i });
    expect(chat.textContent).toBe('Chat');
    expect(chat.querySelector('[data-tab-dot]')).toBeNull();
  });

  it('the Chat tab sends no close (it toggles)', () => {
    const closed = vi.fn();
    window.addEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    renderNav('/');
    fireEvent.click(screen.getByRole('button', { name: /chat/i }));
    window.removeEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('BottomNav: page tabs beat the chat, More remembers its page (2026-10-29)', () => {
  it('Home closes the chat even when Home is the page under it', () => {
    const closed = vi.fn();
    window.addEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    renderNavAt('/');
    act(() => { publishChatPanelOpen(true); });
    fireEvent.click(screen.getByText('Home'));
    window.removeEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(where()).toBe('/');
  });

  it('Tasks and Assist close the chat too', () => {
    const closed = vi.fn();
    window.addEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    renderNavAt('/tasks');
    act(() => { publishChatPanelOpen(true); });
    fireEvent.click(screen.getByText('Tasks'));
    fireEvent.click(screen.getByText('Assist'));
    window.removeEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    expect(closed).toHaveBeenCalledTimes(2);
    expect(where()).toBe('/live-assist');
  });

  it('a fresh window: More opens the list', () => {
    renderNavAt('/');
    expect(moreLink().getAttribute('href')).toBe('/more');
  });

  it('More returns to the page opened through it, after another tab', () => {
    renderNavAt('/memory');
    fireEvent.click(screen.getByText('Home'));
    expect(where()).toBe('/');
    expect(moreLink().getAttribute('href')).toBe('/memory');
    expect(moreLink().getAttribute('aria-label')).toBe('More, back to Memory');
    fireEvent.click(moreLink());
    expect(where()).toBe('/memory');
  });

  it('keeps the query, so a file opened by URL comes back', () => {
    renderNavAt('/files?path=notes/today.md');
    fireEvent.click(screen.getByText('Home'));
    expect(moreLink().getAttribute('href')).toBe('/files?path=notes/today.md');
  });

  it('More on the remembered page itself opens the list', () => {
    renderNavAt('/memory');
    expect(moreLink().getAttribute('href')).toBe('/more');
    fireEvent.click(moreLink());
    expect(where()).toBe('/more');
  });

  it('More with the chat over the remembered page closes the chat and stays on the page', () => {
    const closed = vi.fn();
    window.addEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    renderNavAt('/memory');
    act(() => { publishChatPanelOpen(true); });
    expect(moreLink().getAttribute('href')).toBe('/memory');
    fireEvent.click(moreLink());
    window.removeEventListener(CLOSE_CHAT_PANEL_EVENT, closed);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(where()).toBe('/memory');
  });

  it('tab pages and /more itself do not replace the remembered page', () => {
    renderNavAt('/councils');
    fireEvent.click(screen.getByText('Tasks'));
    expect(moreLink().getAttribute('href')).toBe('/councils');
    fireEvent.click(moreLink());
    fireEvent.click(moreLink());
    expect(where()).toBe('/more');
    fireEvent.click(screen.getByText('Home'));
    expect(moreLink().getAttribute('href')).toBe('/councils');
  });

  it('survives a reload of the window (sessionStorage)', () => {
    renderNavAt('/memory');
    cleanup();
    renderNavAt('/');
    expect(moreLink().getAttribute('href')).toBe('/memory');
  });
});

describe('BottomNav: long-press on Chat opens the chats sheet', () => {
  const chatBtn = () => screen.getByRole('button', { name: /chat/i });
  const press = (pointerType: string, x = 10, y = 10) => fireEvent.pointerDown(chatBtn(), { pointerType, clientX: x, clientY: y, pointerId: 1 });

  function setup() {
    vi.useFakeTimers();
    const toggled = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, toggled);
    renderNav();
    return { toggled, done: () => window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, toggled) };
  }

  it('holding 500ms opens the sheet once and the following click does not toggle', () => {
    const { toggled, done } = setup();
    press('touch');
    act(() => { vi.advanceTimersByTime(500); });
    expect(openChatsSheet).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(chatBtn(), { pointerType: 'touch', pointerId: 1 });
    fireEvent.click(chatBtn());
    done();
    expect(toggled).not.toHaveBeenCalled();
    expect(openChatsSheet).toHaveBeenCalledTimes(1);
  });

  it('a click after a long-press is suppressed once only; the next tap toggles', () => {
    const { toggled, done } = setup();
    press('touch');
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(chatBtn(), { pointerType: 'touch', pointerId: 1 });
    fireEvent.click(chatBtn());
    fireEvent.click(chatBtn());
    done();
    expect(toggled).toHaveBeenCalledTimes(1);
  });

  // Review 2026-11-09: the sheet opens UNDER the finger, so on WebKit the click
  // that ends the hold can land on its backdrop (closing it) rather than on Chat.
  it('the click ending a long-press is swallowed wherever it lands', () => {
    const { done } = setup();
    const elsewhere = vi.fn();
    document.body.addEventListener('click', elsewhere);
    press('touch');
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(chatBtn(), { pointerType: 'touch', pointerId: 1 });
    fireEvent.click(document.body);
    document.body.removeEventListener('click', elsewhere);
    done();
    expect(elsewhere).not.toHaveBeenCalled();
  });

  // ...and only briefly: a hold with no click after it (Android) must not eat the
  // next real activation (a keyboard Enter or a screen reader's click, no pointerdown).
  it('with no click right after the release, a later click toggles', () => {
    const { toggled, done } = setup();
    press('touch');
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(chatBtn(), { pointerType: 'touch', pointerId: 1 });
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.click(chatBtn());
    done();
    expect(toggled).toHaveBeenCalledTimes(1);
  });

  it('a short tap toggles and never opens the sheet', () => {
    const { toggled, done } = setup();
    press('touch');
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.pointerUp(chatBtn(), { pointerType: 'touch', pointerId: 1 });
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.click(chatBtn());
    done();
    expect(toggled).toHaveBeenCalledTimes(1);
    expect(openChatsSheet).not.toHaveBeenCalled();
  });

  it('moving more than 10px during the hold cancels it', () => {
    const { done } = setup();
    press('touch');
    fireEvent.pointerMove(chatBtn(), { pointerType: 'touch', clientX: 10, clientY: 25, pointerId: 1 });
    act(() => { vi.advanceTimersByTime(600); });
    done();
    expect(openChatsSheet).not.toHaveBeenCalled();
  });

  it('a cancelled pointer cancels the hold', () => {
    const { done } = setup();
    press('pen');
    fireEvent.pointerCancel(chatBtn(), { pointerType: 'pen', pointerId: 1 });
    act(() => { vi.advanceTimersByTime(600); });
    done();
    expect(openChatsSheet).not.toHaveBeenCalled();
  });

  it('a mouse press-and-hold does nothing special', () => {
    const { done } = setup();
    press('mouse');
    act(() => { vi.advanceTimersByTime(600); });
    done();
    expect(openChatsSheet).not.toHaveBeenCalled();
  });

  it('unmounting during the hold clears the timer', () => {
    const { done } = setup();
    press('touch');
    cleanup();
    act(() => { vi.advanceTimersByTime(600); });
    done();
    expect(openChatsSheet).not.toHaveBeenCalled();
  });

  it('blocks the callout and selection and announces the hold', () => {
    renderNav();
    expect(chatBtn().className).toContain('select-none');
    expect(chatBtn().className).toContain('[-webkit-touch-callout:none]');
    expect(chatBtn().getAttribute('aria-label')).toContain('hold for open chats');
    expect(fireEvent.contextMenu(chatBtn())).toBe(false);
  });
});
