// @vitest-environment jsdom
/**
 * The chat window's view state plus the badge bookkeeping the switcher draws.
 *
 * The unread rule is the one worth pinning hard: "unread" means a view's
 * transcript GREW while it was not displayed, and displaying a view clears it.
 * Getting the first-report case wrong turns history recovery into a phantom
 * badge -- a socket that opens late delivers its whole transcript as one jump,
 * which is recovery, not news.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { useEffect } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { ChatViewProvider } from './ChatViewContext';
import { useChatView } from '../hooks/useChatView';
import type { ChatViewValue } from './chat-view-context-value';
import { MAIN_CHAT_VIEW_KEY } from '../lib/chatViewModel';

afterEach(cleanup);

function mount() {
  let ctx!: ChatViewValue;
  function Probe() {
    const value = useChatView();
    // Captured in an effect, not during render (React compiler rule).
    useEffect(() => { ctx = value; });
    return null;
  }
  render(
    <ChatViewProvider>
      <Probe />
    </ChatViewProvider>,
  );
  return () => ctx;
}

describe('ChatViewProvider: the view', () => {
  it('starts on the main chat', () => {
    const ctx = mount();
    expect(ctx().view).toEqual({ kind: 'main' });
  });

  it('moves where setView points it', () => {
    const ctx = mount();
    act(() => ctx().setView({ kind: 'agent', workspaceId: 'fw-work' }));
    expect(ctx().view).toEqual({ kind: 'agent', workspaceId: 'fw-work' });
  });
});

describe('ChatViewProvider: the open agent chats (2026-10-29)', () => {
  it('starts empty and holds what the panel publishes', () => {
    const ctx = mount();
    expect(ctx().openAgentChats).toEqual([]);
    act(() => ctx().setOpenAgentChats([{ workspaceId: 'fw-work', chatId: 'ac-1' }]));
    expect(ctx().openAgentChats).toEqual([{ workspaceId: 'fw-work', chatId: 'ac-1' }]);
  });

  it('keeps the SAME array for an equal list, so consumers do not re-run', () => {
    const ctx = mount();
    act(() => ctx().setOpenAgentChats([{ workspaceId: 'fw-work', chatId: 'ac-1' }]));
    const first = ctx().openAgentChats;
    act(() => ctx().setOpenAgentChats([{ workspaceId: 'fw-work', chatId: 'ac-1' }]));
    expect(ctx().openAgentChats).toBe(first);
  });
});

describe('ChatViewProvider: working badges', () => {
  it('tracks busy per view key and clears on idle', () => {
    const ctx = mount();
    act(() => ctx().noteViewActivity('fw-work', { busy: true }));
    expect(ctx().workingKeys.has('fw-work')).toBe(true);

    act(() => ctx().noteViewActivity('fw-work', { busy: false }));
    expect(ctx().workingKeys.has('fw-work')).toBe(false);
  });
});

describe('ChatViewProvider: unread badges', () => {
  it('marks a view whose transcript grew while NOT displayed', () => {
    const ctx = mount();
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 2 }));
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 3 }));
    expect(ctx().unreadKeys.has('fw-work')).toBe(true);
  });

  it('does NOT mark the displayed view -- the user is reading it', () => {
    const ctx = mount();
    act(() => ctx().setView({ kind: 'agent', workspaceId: 'fw-work' }));
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 2 }));
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 3 }));
    expect(ctx().unreadKeys.has('fw-work')).toBe(false);
  });

  it('does NOT mark on the first report -- that is history recovery, not news', () => {
    const ctx = mount();
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 40 }));
    expect(ctx().unreadKeys.has('fw-work')).toBe(false);
  });

  it('does not mark on shrink or no change', () => {
    const ctx = mount();
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 5 }));
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 5 }));
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 4 }));
    expect(ctx().unreadKeys.has('fw-work')).toBe(false);
  });

  it('CLEARS on display', () => {
    const ctx = mount();
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 2 }));
    act(() => ctx().noteViewActivity('fw-work', { messageCount: 3 }));
    expect(ctx().unreadKeys.has('fw-work')).toBe(true);

    act(() => ctx().setView({ kind: 'agent', workspaceId: 'fw-work' }));
    expect(ctx().unreadKeys.has('fw-work')).toBe(false);
  });

  it('tracks the MAIN chat by the shared key, so an agent view can badge it', () => {
    const ctx = mount();
    act(() => ctx().setView({ kind: 'agent', workspaceId: 'fw-work' }));
    act(() => ctx().noteViewActivity(MAIN_CHAT_VIEW_KEY, { messageCount: 1 }));
    act(() => ctx().noteViewActivity(MAIN_CHAT_VIEW_KEY, { messageCount: 2 }));
    expect(ctx().unreadKeys.has(MAIN_CHAT_VIEW_KEY)).toBe(true);

    act(() => ctx().setView({ kind: 'main' }));
    expect(ctx().unreadKeys.has(MAIN_CHAT_VIEW_KEY)).toBe(false);
  });
});

describe('useChatView outside the provider', () => {
  it('throws instead of inventing a second view state', () => {
    // Same posture as useSharedChatSocket: a consumer outside the provider is a
    // wiring mistake, and a silent local default would mean two view states
    // that can disagree about which conversation is on screen.
    function Naked() {
      useChatView();
      return null;
    }
    expect(() => render(<Naked />)).toThrow(/ChatViewProvider/);
  });
});

// The live dictation preview from OUTSIDE a composer (a wake turn, desk
// dictation) reaches the composer of the chat ON SCREEN, and only that one
// (docs/plans/2026-10-29-live-preview-everywhere.md).
describe('ChatViewProvider: previewDisplayedComposer', () => {
  it('reaches the displayed view only, moves with the view, and clears', () => {
    const ctx = mount();
    const main: unknown[] = [];
    const agent: unknown[] = [];
    act(() => {
      ctx().registerComposerPreview(MAIN_CHAT_VIEW_KEY, (s, p) => main.push([s, p]));
      ctx().registerComposerPreview('fw-work', (s, p) => agent.push([s, p]));
    });
    act(() => ctx().previewDisplayedComposer('wake', { text: 'hi', sends: true }));
    expect(main).toEqual([['wake', { text: 'hi', sends: true }]]);
    expect(agent).toEqual([]);

    // The view moves: the next update clears the old composer and draws in the new one.
    act(() => ctx().setView({ kind: 'agent', workspaceId: 'fw-work' }));
    act(() => ctx().previewDisplayedComposer('wake', { text: 'hi there', sends: true }));
    expect(main.at(-1)).toEqual(['wake', null]);
    expect(agent).toEqual([['wake', { text: 'hi there', sends: true }]]);

    act(() => ctx().previewDisplayedComposer('wake', null));
    expect(agent.at(-1)).toEqual(['wake', null]);
  });

  it('keeps sources apart: clearing one does not touch the other', () => {
    const ctx = mount();
    const seen: unknown[] = [];
    act(() => { ctx().registerComposerPreview(MAIN_CHAT_VIEW_KEY, (s, p) => seen.push([s, p])); });
    act(() => ctx().previewDisplayedComposer('desk', { text: 'a', sends: false }));
    act(() => ctx().previewDisplayedComposer('wake', null));
    expect(seen).toEqual([['desk', { text: 'a', sends: false }]]);
  });

  it('an unregister removes only its own previewer', () => {
    const ctx = mount();
    const first: unknown[] = [];
    const second: unknown[] = [];
    let unregisterFirst!: () => void;
    act(() => {
      unregisterFirst = ctx().registerComposerPreview(MAIN_CHAT_VIEW_KEY, (s, p) => first.push([s, p]));
      ctx().registerComposerPreview(MAIN_CHAT_VIEW_KEY, (s, p) => second.push([s, p]));
    });
    act(() => unregisterFirst());
    act(() => ctx().previewDisplayedComposer('desk', { text: 'a', sends: false }));
    expect(first).toEqual([]);
    expect(second).toEqual([['desk', { text: 'a', sends: false }]]);
  });
});
