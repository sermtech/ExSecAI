// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import {
  OPEN_CHAT_PANEL_EVENT,
  openAmbient,
  openManagerChat,
  openNewChat,
  TOGGLE_CHAT_PANEL_EVENT,
  toggleChatPanel,
  publishChatPanelOpen,
  getChatPanelOpen,
  subscribeChatPanelOpen,
} from './chat-open';

/*
 * The calm redesign (2026-10-27) removed the floating chat button. The panel is
 * now opened from the header toggle (desktop) and the Chat tab (phone), and both
 * have to SHOW whether it is open -- so the panel publishes its open state
 * through one tiny store instead of each opener guessing.
 */
describe('chat panel intents', () => {
  it('openAmbient states the ambient intent on the open event (SHELL-10)', () => {
    const seen: unknown[] = [];
    const onOpen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    openAmbient();
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    expect(seen).toEqual([{ intent: 'ambient' }]);
  });

  it('openManagerChat states the manager intent ("Hey Chief", the Ask manager rule)', () => {
    const seen: unknown[] = [];
    const onOpen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    openManagerChat();
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    expect(seen).toEqual([{ intent: 'manager' }]);
  });
});

describe('chat panel open state', () => {
  it('toggleChatPanel dispatches the toggle event', () => {
    const seen = vi.fn();
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    toggleChatPanel();
    window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, seen);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('publishes the open state to subscribers and to getChatPanelOpen', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeChatPanelOpen(listener);
    publishChatPanelOpen(true);
    expect(getChatPanelOpen()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    publishChatPanelOpen(true);
    expect(listener).toHaveBeenCalledTimes(1);
    publishChatPanelOpen(false);
    expect(getChatPanelOpen()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    publishChatPanelOpen(true);
    expect(listener).toHaveBeenCalledTimes(2);
    publishChatPanelOpen(false);
  });
});

describe('openNewChat (item I)', () => {
  const detailOf = (fire: () => void) => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, on);
    fire();
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, on);
    return seen[0];
  };

  it('keeps the bare and the agent forms exactly as they were', () => {
    expect(detailOf(() => openNewChat())).toEqual({ intent: 'new' });
    expect(detailOf(() => openNewChat('admin-assistant'))).toEqual({ intent: 'new', agent: 'admin-assistant' });
  });

  it('carries the project and the harness the new chat is for', () => {
    expect(detailOf(() => openNewChat(undefined, { project: 'ws-1', harness: 'claude-code' })))
      .toEqual({ intent: 'new', project: 'ws-1', harness: 'claude-code' });
    expect(detailOf(() => openNewChat(undefined, { harness: 'pi' }))).toEqual({ intent: 'new', harness: 'pi' });
  });
});
