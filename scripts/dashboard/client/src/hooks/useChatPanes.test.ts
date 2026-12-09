// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';

import {
  useChatPanes,
  useChatPaneShortcuts,
  defaultChatPanesState,
  CHAT_PANE_WIDTH_MIN,
  CHAT_PANE_WIDTH_MAX,
} from './useChatPanes';

const fetchSettings = vi.fn();
const updateSettings = vi.fn();
vi.mock('../lib/api', () => ({
  fetchSettings: (...args: unknown[]) => fetchSettings(...args),
  updateSettings: (...args: unknown[]) => updateSettings(...args),
  fetchGlobalGuardrails: vi.fn(),
  updateGlobalGuardrails: vi.fn(),
}));

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  return wrapper;
}

beforeEach(() => {
  fetchSettings.mockReset().mockResolvedValue({});
  updateSettings.mockReset().mockResolvedValue({ ok: true, config: {} });
});

afterEach(() => cleanup());

describe('defaultChatPanesState', () => {
  it('starts docked and floating collapsed, fullscreen open, at the mock D widths', () => {
    const state = defaultChatPanesState();
    expect(state.docked).toEqual({ leftOpen: false, rightOpen: false, leftWidth: 284, rightWidth: 272, rightTab: 'files' });
    expect(state.floating).toEqual({ leftOpen: false, rightOpen: false, leftWidth: 284, rightWidth: 272, rightTab: 'files' });
    expect(state.fullscreen).toEqual({ leftOpen: true, rightOpen: true, leftWidth: 284, rightWidth: 272, rightTab: 'files' });
  });
});

describe('useChatPanes', () => {
  it('reads the state for the given mode from `initial`, never adopting a later server value', async () => {
    fetchSettings.mockResolvedValue({ chat_panes: { fullscreen: { leftOpen: false, leftWidth: 999 } } });
    const { result } = renderHook(() => useChatPanes('fullscreen', { initial: { fullscreen: { leftOpen: false } } }), {
      wrapper: makeWrapper(),
    });
    expect(result.current.leftOpen).toBe(false);
    expect(result.current.rightOpen).toBe(true); // untouched field keeps the mode default
    // Give the (mocked) settings query a tick to resolve, then confirm its
    // value was never adopted over the injected `initial`.
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    expect(result.current.leftWidth).toBe(284);
  });

  it('toggleLeft/toggleRight flip only the current mode and call the injected persist with the whole next state', () => {
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { initial: {}, persist }), { wrapper: makeWrapper() });

    act(() => result.current.toggleLeft());
    expect(result.current.leftOpen).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    const next = persist.mock.calls[0][0];
    expect(next.docked.leftOpen).toBe(true);
    expect(next.floating.leftOpen).toBe(false); // other modes untouched
    expect(next.fullscreen.leftOpen).toBe(true); // fullscreen's own default, untouched

    act(() => result.current.toggleRight());
    expect(result.current.rightOpen).toBe(true);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('clamps setLeftWidth/setRightWidth to 220..480', () => {
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { initial: {}, persist }), { wrapper: makeWrapper() });

    act(() => result.current.setLeftWidth(1000));
    expect(result.current.leftWidth).toBe(CHAT_PANE_WIDTH_MAX);
    act(() => result.current.setRightWidth(10));
    expect(result.current.rightWidth).toBe(CHAT_PANE_WIDTH_MIN);
  });

  it('openRightTab sets the tab and opens the right pane in one update', () => {
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { initial: { docked: { rightOpen: false } }, persist }), {
      wrapper: makeWrapper(),
    });
    act(() => result.current.openRightTab('changes'));
    expect(result.current.rightTab).toBe('changes');
    expect(result.current.rightOpen).toBe(true);
  });

  it('defaults persistence to PUT /api/settings { chat_panes } when no persist is injected', () => {
    const { result } = renderHook(() => useChatPanes('docked', { initial: {} }), { wrapper: makeWrapper() });
    act(() => result.current.toggleLeft());
    expect(updateSettings).toHaveBeenCalledTimes(1);
    const [arg] = updateSettings.mock.calls[0];
    expect(arg.chat_panes.docked.leftOpen).toBe(true);
  });

  it('adopts the server-loaded chat_panes once, when no `initial` was supplied', async () => {
    fetchSettings.mockResolvedValue({ chat_panes: { docked: { leftOpen: true, leftWidth: 300 } } });
    const { result } = renderHook(() => useChatPanes('docked'), { wrapper: makeWrapper() });

    await waitFor(() => expect(result.current.leftOpen).toBe(true));
    expect(result.current.leftWidth).toBe(300);
  });
});

describe('useChatPanes on a phone (isMobile)', () => {
  it('never adopts an open pane from the server', async () => {
    fetchSettings.mockResolvedValue({ chat_panes: { docked: { leftOpen: true, rightOpen: true } } });
    const { result } = renderHook(() => useChatPanes('docked', { isMobile: true }), { wrapper: makeWrapper() });
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    expect(result.current.leftOpen).toBe(false);
    expect(result.current.rightOpen).toBe(false);
  });

  it('starts closed even in fullscreen mode, where desktop defaults to open', () => {
    const { result } = renderHook(() => useChatPanes('fullscreen', { initial: {}, isMobile: true }), {
      wrapper: makeWrapper(),
    });
    expect(result.current.leftOpen).toBe(false);
    expect(result.current.rightOpen).toBe(false);
  });

  it('toggling flips the LOCAL state (the sheet actually opens) but never persists it open', () => {
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { initial: {}, isMobile: true, persist }), {
      wrapper: makeWrapper(),
    });
    act(() => result.current.toggleLeft());
    expect(result.current.leftOpen).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0][0].docked.leftOpen).toBe(false);
  });

  it('a phone write preserves OTHER modes\' server-adopted open flags -- adopting fullscreen open, opening a sheet and changing this mode\'s tab must not zero fullscreen on the server', async () => {
    fetchSettings.mockResolvedValue({
      chat_panes: {
        fullscreen: { leftOpen: true, rightOpen: true },
        docked: { leftOpen: false, rightOpen: false, leftWidth: 301 },
      },
    });
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { isMobile: true, persist }), { wrapper: makeWrapper() });
    // leftWidth is unaffected by isMobile, so it is a clean signal that
    // adoption has landed (leftOpen/rightOpen read false on a phone either way).
    await waitFor(() => expect(result.current.leftWidth).toBe(301));

    act(() => result.current.toggleLeft()); // "open a sheet" -- transient, local only
    act(() => result.current.setRightTab('changes')); // this mode's own field

    const last = persist.mock.calls[persist.mock.calls.length - 1][0];
    expect(last.fullscreen.leftOpen).toBe(true);
    expect(last.fullscreen.rightOpen).toBe(true);
    expect(last.docked.leftOpen).toBe(false);
    expect(last.docked.rightOpen).toBe(false);
    expect(last.docked.rightTab).toBe('changes');
  });

  it('on a FRESH server (settings loaded, no chat_panes yet) a phone write keeps the DESKTOP defaults for other modes -- fullscreen stays open', async () => {
    // Reproduced in a browser 2026-09-27: a phone visit to a fresh data root
    // wrote fullscreen closed, so the desktop's fullscreen opened with both
    // panes collapsed although its default is open.
    fetchSettings.mockResolvedValue({});
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { isMobile: true, persist }), { wrapper: makeWrapper() });
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    await waitFor(() => {
      act(() => result.current.toggleLeft());
      expect(persist).toHaveBeenCalled();
    });
    const last = persist.mock.calls[persist.mock.calls.length - 1][0];
    expect(last.fullscreen.leftOpen).toBe(true);
    expect(last.fullscreen.rightOpen).toBe(true);
    expect(last.docked.leftOpen).toBe(false);
  });

  it('writes NOTHING before the settings have loaded -- a click in that window must not save defaults over the real layout', () => {
    fetchSettings.mockReturnValue(new Promise(() => {})); // never loads
    const persist = vi.fn();
    const { result } = renderHook(() => useChatPanes('docked', { isMobile: true, persist }), { wrapper: makeWrapper() });
    act(() => result.current.toggleLeft());
    expect(result.current.leftOpen).toBe(true); // the sheet still opens locally
    expect(persist).not.toHaveBeenCalled();
  });

  it('closes both panes LOCALLY (no write) the instant isMobile flips true, so shrinking a desktop window never stacks two sheets', () => {
    const persist = vi.fn();
    const { result, rerender } = renderHook(
      ({ isMobile }) => useChatPanes('fullscreen', {
        initial: { fullscreen: { leftOpen: true, rightOpen: true } }, isMobile, persist,
      }),
      { wrapper: makeWrapper(), initialProps: { isMobile: false } },
    );
    expect(result.current.leftOpen).toBe(true);
    expect(result.current.rightOpen).toBe(true);
    persist.mockClear();

    rerender({ isMobile: true });
    expect(result.current.leftOpen).toBe(false);
    expect(result.current.rightOpen).toBe(false);
    expect(persist).not.toHaveBeenCalled();
  });
});

describe('useChatPaneShortcuts', () => {
  it('does nothing when disabled', () => {
    const toggleLeft = vi.fn();
    const toggleRight = vi.fn();
    renderHook(() => useChatPaneShortcuts({ toggleLeft, toggleRight, enabled: false }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', ctrlKey: true, shiftKey: true }));
    expect(toggleLeft).not.toHaveBeenCalled();
    expect(toggleRight).not.toHaveBeenCalled();
  });

  it('binds Ctrl+B to toggleLeft and Ctrl+Shift+E to toggleRight while enabled', () => {
    const toggleLeft = vi.fn();
    const toggleRight = vi.fn();
    renderHook(() => useChatPaneShortcuts({ toggleLeft, toggleRight, enabled: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }));
    expect(toggleLeft).toHaveBeenCalledTimes(1);
    expect(toggleRight).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', ctrlKey: true, shiftKey: true }));
    expect(toggleRight).toHaveBeenCalledTimes(1);
  });
});
