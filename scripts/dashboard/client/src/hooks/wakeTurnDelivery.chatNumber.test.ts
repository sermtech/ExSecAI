/**
 * "chat N" at delivery (core/voice-chat-number.js): the number is resolved to a
 * chat id BEFORE anything is sent or switched, and an unknown number refuses --
 * spoken and shown -- instead of falling back to the default chat.
 */
import { describe, it, expect, vi } from 'vitest';
import { deliverRoutedTurn, type RoutedTurnDeps } from './wakeTurnDelivery';
import { viewAfterDelivery } from '../lib/chatViewModel';
import { deliveredTurnView, type ChatView } from '../lib/chatViewModel';
import { MAIN_CHAT_WORKSPACE_ID } from '../lib/voiceRouting';

function makeDeps(overrides: Partial<RoutedTurnDeps> = {}) {
  return {
    sendToChat: vi.fn(() => true),
    deliverToAgent: vi.fn(async () => true),
    switchView: vi.fn(),
    insertAtComposer: vi.fn(() => true),
    speakText: vi.fn(),
    resolveChatNumber: vi.fn(async () => ({ chatId: 'ac-2', number: 2 })),
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  } as unknown as RoutedTurnDeps & Record<string, ReturnType<typeof vi.fn>>;
}

const ROUTE2 = { type: 'route', workspaceId: 'fw-anita', phrase: 'agent anita', chatNumber: 2 } as const;
const VIEW2 = { type: 'view', workspaceId: 'fw-anita', phrase: 'switch to anita', chatNumber: 2 } as const;

describe('"chat N" delivery', () => {
  it('a route sends to the numbered chat', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('fix the login', ROUTE2, deps);
    expect(deps.resolveChatNumber).toHaveBeenCalledWith('fw-anita', 2);
    expect(deps.deliverToAgent).toHaveBeenCalledWith('fw-anita', 'fix the login', 'ac-2');
    expect(deps.onDelivered).toHaveBeenCalledWith({ workspaceId: 'fw-anita', phrase: 'agent anita' }, 'sent');
  });

  it('a view switches to the numbered chat', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', VIEW2, deps);
    expect(deps.switchView).toHaveBeenCalledWith('fw-anita', 'ac-2');
    expect(deps.onDelivered).toHaveBeenCalledWith({ workspaceId: 'fw-anita', phrase: 'switch to anita' }, 'switched');
  });

  it('a bare switch opens the resolved chat (created when the workspace has none), and a failed resolve does not claim "switched" (live: MANAGER, 2026-11-29)', async () => {
    const VIEW = { type: 'view', workspaceId: 'fw-manager', phrase: 'switch to agent manager' } as const;
    const deps = makeDeps({ resolveViewChat: vi.fn(async () => 'ac-new') });
    await deliverRoutedTurn('', VIEW, deps);
    expect(deps.switchView).toHaveBeenCalledWith('fw-manager', 'ac-new');
    expect(deps.onDelivered).toHaveBeenCalledWith({ workspaceId: 'fw-manager', phrase: 'switch to agent manager' }, 'switched');

    const failed = makeDeps({ resolveViewChat: vi.fn(async () => { throw new Error('Unknown workspace'); }) });
    await deliverRoutedTurn('', VIEW, failed);
    expect(failed.switchView).not.toHaveBeenCalled();
    expect(failed.onDelivered).not.toHaveBeenCalled();
    expect(failed.onCancelled).toHaveBeenCalledWith('', 'undeliverable', { workspaceId: 'fw-manager', phrase: 'switch to agent manager' });
  });

  it('an unknown number refuses: nothing sent or switched, the count spoken and shown', async () => {
    const deps = makeDeps({ resolveChatNumber: vi.fn(async () => ({ error: 'out_of_range' as const, count: 2 })) });
    await deliverRoutedTurn('fix the login', { ...ROUTE2, chatNumber: 5 }, deps);
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.speakText).toHaveBeenCalledWith('There is no chat 5. Anita has chats 1 to 2.');
    expect(deps.onCancelled).toHaveBeenCalledWith('fix the login', 'unknown_chat',
      { workspaceId: 'fw-anita', phrase: 'agent anita' }, 'There is no chat 5. Anita has chats 1 to 2.');

    const view = makeDeps({ resolveChatNumber: vi.fn(async () => ({ error: 'out_of_range' as const, count: 1 })) });
    await deliverRoutedTurn('', { ...VIEW2, chatNumber: 3 }, view);
    expect(view.switchView).not.toHaveBeenCalled();
    expect(view.onCancelled).toHaveBeenCalledWith('', 'unknown_chat', expect.anything(), 'There is no chat 3. Anita has 1 chat.');
  });

  it('a number past nine reaches its chat; a refusal names the range (live: Church chat 38 of 44)', async () => {
    const deps = makeDeps({ resolveChatNumber: vi.fn(async () => ({ chatId: 'ac-38', number: 38 })) });
    await deliverRoutedTurn('', { type: 'view', workspaceId: 'fw-church', phrase: 'switch to agent church', chatNumber: 38 }, deps);
    expect(deps.resolveChatNumber).toHaveBeenCalledWith('fw-church', 38);
    expect(deps.switchView).toHaveBeenCalledWith('fw-church', 'ac-38');

    const none = makeDeps({ resolveChatNumber: vi.fn(async () => ({ error: 'out_of_range' as const, count: 44 })) });
    await deliverRoutedTurn('', { type: 'view', workspaceId: 'fw-church', phrase: 'switch to agent church', chatNumber: 50 }, none);
    expect(none.switchView).not.toHaveBeenCalled();
    expect(none.speakText).toHaveBeenCalledWith('There is no chat 50. Church has chats 1 to 44.');
  });

  it('an unreadable chat list is undeliverable, and a bare address never asks for a number', async () => {
    const deps = makeDeps({ resolveChatNumber: vi.fn(async () => { throw new Error('boom'); }) });
    await deliverRoutedTurn('hi', ROUTE2, deps);
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith('hi', 'undeliverable', expect.anything());

    const bare = makeDeps();
    await deliverRoutedTurn('hi', { type: 'route', workspaceId: 'fw-anita', phrase: 'agent anita' }, bare);
    expect(bare.resolveChatNumber).not.toHaveBeenCalled();
    expect(bare.deliverToAgent).toHaveBeenCalledWith('fw-anita', 'hi');
  });
});

describe('review fixes 2026-11-07', () => {
  it('the FINAL view after a voice switch to chat N names the chat (Layout order: switchView, then onDelivered)', async () => {
    let view: ChatView = { kind: 'main' };
    const deps = makeDeps({
      switchView: vi.fn((ws: string, chatId?: string) => { view = deliveredTurnView(ws, chatId); }),
      onDelivered: vi.fn((target, kind) => {
        // What Layout's onDelivered does: it asks viewAfterDelivery and applies a non-null answer.
        const next = viewAfterDelivery(target, kind, undefined);
        if (next) view = next;
      }),
    });
    await deliverRoutedTurn('', VIEW2, deps);
    expect(view).toEqual({ kind: 'agent', workspaceId: 'fw-anita', chatId: 'ac-2' });
  });

  it('a send still names the chat it went to, and a main-chat send reads as main', () => {
    const t = { workspaceId: 'fw-anita', phrase: 'agent anita' };
    expect(viewAfterDelivery(t, 'sent', 'ac-9')).toEqual({ kind: 'agent', workspaceId: 'fw-anita', chatId: 'ac-9' });
    expect(viewAfterDelivery(t, 'sentFallback', undefined)).toEqual({ kind: 'agent', workspaceId: 'fw-anita' });
    expect(viewAfterDelivery({ workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: '' }, 'sent', undefined)).toEqual({ kind: 'main' });
    expect(viewAfterDelivery(t, 'switched', undefined)).toBeNull();
  });

  it('a route with a number and NO message switches to that chat; an unknown number refuses aloud', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', ROUTE2, deps);
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.switchView).toHaveBeenCalledWith('fw-anita', 'ac-2');
    expect(deps.onDelivered).toHaveBeenCalledWith({ workspaceId: 'fw-anita', phrase: 'agent anita' }, 'switched');

    const none = makeDeps({ resolveChatNumber: vi.fn(async () => ({ error: 'out_of_range' as const, count: 2 })) });
    await deliverRoutedTurn('', { ...ROUTE2, chatNumber: 50 }, none);
    expect(none.switchView).not.toHaveBeenCalled();
    expect(none.speakText).toHaveBeenCalledWith('There is no chat 50. Anita has chats 1 to 2.');
    expect(none.onCancelled).toHaveBeenCalledWith('', 'unknown_chat', expect.anything(), 'There is no chat 50. Anita has chats 1 to 2.');
  });

  it('a route with a number and NO message and no switchView cancels no_host', async () => {
    const deps = makeDeps({ switchView: undefined });
    await deliverRoutedTurn('', ROUTE2, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('', 'no_host', expect.anything());
  });
});
