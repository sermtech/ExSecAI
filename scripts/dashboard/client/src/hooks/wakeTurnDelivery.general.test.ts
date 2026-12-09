/**
 * THE GENERAL TARGET (docs/plans/2026-11-09-chief-general-routing.md). `main-chat` is
 * General: "agent chat", "switch to agent chat", a word bound to the main chat, and an
 * unaddressed Hey Jarvis while the main view shows. Chief shares General's storage, so
 * the main socket may be showing a Chief chat -- a General turn must never land there.
 * Like the manager target, delivery OPENS the right chat (switchView) and waits for it
 * to come on screen before anything is sent or seeded.
 */
import { describe, it, expect, vi } from 'vitest';
import { deliverRoutedTurn, MANAGER_WAIT_MS, type RoutedTurnDeps } from './wakeTurnDelivery';
import { MAIN_CHAT_WORKSPACE_ID, MANAGER_WORKSPACE_ID } from '../lib/voiceRouting';

const GENERAL = { workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat' };
const ROUTE = { type: 'route', ...GENERAL } as const;

function makeDeps(overrides: Partial<RoutedTurnDeps> = {}) {
  return {
    sendToChat: vi.fn(() => true),
    isGeneralOnScreen: vi.fn(() => true),
    isManagerOnScreen: vi.fn(() => true),
    switchView: vi.fn(),
    insertAtComposer: vi.fn(() => true),
    speakText: vi.fn(),
    resolveChatNumber: vi.fn(async () => ({ chatId: 'chat-2', number: 2 })),
    deliverToAgent: vi.fn(async () => true),
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  } as unknown as RoutedTurnDeps & Record<string, ReturnType<typeof vi.fn>>;
}

describe('a turn to General', () => {
  it('sends at once when a General chat is on screen, and opens nothing', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('buy milk', ROUTE, deps);
    expect(deps.switchView).not.toHaveBeenCalled();
    expect(deps.sendToChat).toHaveBeenCalledWith('buy milk');
    expect(deps.onDelivered).toHaveBeenCalledWith(GENERAL, 'sent');
  });

  it('with Chief on screen: opens General FIRST and sends only once it shows', async () => {
    vi.useFakeTimers();
    try {
      let onScreen = false;
      const deps = makeDeps({ isGeneralOnScreen: vi.fn(() => onScreen) });
      const done = deliverRoutedTurn('buy milk', ROUTE, deps);
      await vi.advanceTimersByTimeAsync(300);
      expect(deps.switchView).toHaveBeenCalledWith(MAIN_CHAT_WORKSPACE_ID);
      expect(deps.sendToChat).not.toHaveBeenCalled();
      onScreen = true;
      await vi.advanceTimersByTimeAsync(200);
      await done;
      expect(deps.sendToChat).toHaveBeenCalledWith('buy milk');
    } finally { vi.useRealTimers(); }
  });

  it('SENDS NOTHING when General never comes on screen, and says why', async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps({ isGeneralOnScreen: vi.fn(() => false) });
      const done = deliverRoutedTurn('buy milk', ROUTE, deps);
      await vi.advanceTimersByTimeAsync(MANAGER_WAIT_MS + 200);
      await done;
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.onCancelled).toHaveBeenCalledWith('buy milk', 'general_not_on_screen', GENERAL);
    } finally { vi.useRealTimers(); }
  });

  it('fails CLOSED with no isGeneralOnScreen seam', async () => {
    const deps = makeDeps({ isGeneralOnScreen: undefined });
    await deliverRoutedTurn('buy milk', ROUTE, deps);
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith('buy milk', 'general_not_on_screen', GENERAL);
  });

  it('an unaddressed turn (Hey Jarvis) on the main view goes to General, not Chief', async () => {
    vi.useFakeTimers();
    try {
      let onScreen = false;
      const deps = makeDeps({
        isGeneralOnScreen: vi.fn(() => onScreen),
        getFallbackTarget: vi.fn(() => ({ workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: '' })),
      });
      const done = deliverRoutedTurn('what is on today', { type: 'fallback', phrase: '' } as never, deps);
      await vi.advanceTimersByTimeAsync(300);
      expect(deps.switchView).toHaveBeenCalledWith(MAIN_CHAT_WORKSPACE_ID);
      onScreen = true;
      await vi.advanceTimersByTimeAsync(200);
      await done;
      expect(deps.sendToChat).toHaveBeenCalledWith('what is on today');
    } finally { vi.useRealTimers(); }
  });

  it('"agent chat, chat two, ..." opens General chat 2 and sends there', async () => {
    let shown: string | undefined;
    const deps = makeDeps({
      switchView: vi.fn((_ws: string, chatId?: string) => { shown = chatId; }),
      isGeneralOnScreen: vi.fn((chatId?: string) => chatId === undefined || chatId === shown),
    });
    await deliverRoutedTurn('fix the list', { ...ROUTE, chatNumber: 2 }, deps);
    expect(deps.resolveChatNumber).toHaveBeenCalledWith(MAIN_CHAT_WORKSPACE_ID, 2);
    expect(deps.switchView).toHaveBeenCalledWith(MAIN_CHAT_WORKSPACE_ID, 'chat-2');
    expect(deps.isGeneralOnScreen).toHaveBeenCalledWith('chat-2');
    expect(deps.sendToChat).toHaveBeenCalledWith('fix the list');
  });

  it('"switch to agent chat" with words: the words wait for General, then go to ITS composer', async () => {
    vi.useFakeTimers();
    try {
      let onScreen = false;
      const deps = makeDeps({ isGeneralOnScreen: vi.fn(() => onScreen) });
      const done = deliverRoutedTurn('draft a note', { type: 'view', workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'switch to agent chat' }, deps);
      await vi.advanceTimersByTimeAsync(300);
      expect(deps.switchView).toHaveBeenCalledWith(MAIN_CHAT_WORKSPACE_ID);
      expect(deps.insertAtComposer).not.toHaveBeenCalled();
      onScreen = true;
      await vi.advanceTimersByTimeAsync(200);
      await done;
      expect(deps.insertAtComposer).toHaveBeenCalledWith('draft a note');
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.switchView).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});

describe('a spoken route to Chief ("agent chief, ...")', () => {
  it('opens Chief when it is not on screen, then sends', async () => {
    let onScreen = false;
    const deps = makeDeps({
      isManagerOnScreen: vi.fn(() => onScreen),
      switchView: vi.fn(() => { onScreen = true; }),
    });
    await deliverRoutedTurn('status', { type: 'route', workspaceId: MANAGER_WORKSPACE_ID, phrase: 'agent chief' }, deps);
    expect(deps.switchView).toHaveBeenCalledWith(MANAGER_WORKSPACE_ID);
    expect(deps.sendToChat).toHaveBeenCalledWith('status');
  });
});
