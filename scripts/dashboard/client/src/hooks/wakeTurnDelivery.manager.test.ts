/**
 * THE MANAGER TARGET ("Hey Chief", docs/plans/2026-11-01-hey-chief-manager.md).
 * `manager` is a reserved target like the main chat: a turn to it rides the CHAT
 * SOCKET (Layout opens the active General Manager chat on screen first), never the
 * workspace-agent seam, and every name a person hears or reads says "manager".
 */
import { describe, it, expect, vi } from 'vitest';
import {
  deliverRoutedTurn, voiceSendName, undoVoiceSend, bindingTargetPhrase, MANAGER_WAIT_MS, type RoutedTurnDeps,
} from './wakeTurnDelivery';
import { MANAGER_WORKSPACE_ID } from '../lib/voiceRouting';

const MANAGER_ROUTE = { type: 'route', workspaceId: MANAGER_WORKSPACE_ID, phrase: 'manager' } as const;

function makeDeps(overrides: Partial<RoutedTurnDeps> = {}) {
  return {
    sendToChat: vi.fn(() => true),
    isManagerOnScreen: vi.fn(() => true),
    deliverToAgent: vi.fn(async () => true),
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  } as RoutedTurnDeps & { sendToChat: ReturnType<typeof vi.fn>; deliverToAgent: ReturnType<typeof vi.fn> };
}

describe('a turn to the manager', () => {
  it('rides the chat socket, never the workspace-agent seam', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('show me the one that is waiting', MANAGER_ROUTE, deps);
    expect(deps.sendToChat).toHaveBeenCalledWith('show me the one that is waiting');
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith({ workspaceId: 'manager', phrase: 'manager' }, 'sent');
  });

  it('SENDS NOTHING unless a General Manager chat comes on screen within MANAGER_WAIT_MS', async () => {
    // A spoken "agent manager ..." row, or the owner clicking away between the wake
    // and the send: the words never land in an ordinary General chat. They come back
    // to the composer instead -- after the wait, not before it.
    vi.useFakeTimers();
    try {
      const deps = makeDeps({ isManagerOnScreen: vi.fn(() => false) });
      const done = deliverRoutedTurn('tell church to draft it', MANAGER_ROUTE, deps);
      await vi.advanceTimersByTimeAsync(MANAGER_WAIT_MS - 200);
      expect(deps.onCancelled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(400);
      await done;
      expect(deps.sendToChat).not.toHaveBeenCalled();
      expect(deps.onCancelled).toHaveBeenCalledWith('tell church to draft it', 'manager_not_on_screen', { workspaceId: 'manager', phrase: 'manager' });
    } finally { vi.useRealTimers(); }
  });

  it('WAITS for a GM still being made (the first "Hey Chief, ..."), then sends to it', async () => {
    // askManager makes the GM chat (new_session + set_agent); it comes on screen a
    // moment after the wake. The sentence must reach it, not the composer.
    vi.useFakeTimers();
    try {
      let onScreen = false;
      const deps = makeDeps({ isManagerOnScreen: vi.fn(() => onScreen) });
      const done = deliverRoutedTurn('what is everyone doing', MANAGER_ROUTE, deps);
      await vi.advanceTimersByTimeAsync(1500);
      expect(deps.sendToChat).not.toHaveBeenCalled();
      onScreen = true;
      await vi.advanceTimersByTimeAsync(200);
      await done;
      expect(deps.sendToChat).toHaveBeenCalledWith('what is everyone doing');
      expect(deps.onCancelled).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('fails CLOSED with no isManagerOnScreen seam', async () => {
    const deps = makeDeps({ isManagerOnScreen: undefined });
    await deliverRoutedTurn('status', MANAGER_ROUTE, deps);
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith('status', 'manager_not_on_screen', { workspaceId: 'manager', phrase: 'manager' });
  });

  it('a refused chat-socket send cancels as undeliverable', async () => {
    const deps = makeDeps({ sendToChat: vi.fn(() => false) });
    await deliverRoutedTurn('status', MANAGER_ROUTE, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('status', 'undeliverable', { workspaceId: 'manager', phrase: 'manager' });
  });

  it('is named "Chief" in the Sent toast and "chief" as a binding target', () => {
    expect(voiceSendName({ workspaceId: MANAGER_WORKSPACE_ID, phrase: '' }, null)).toBe('Chief');
    expect(bindingTargetPhrase([], MANAGER_WORKSPACE_ID)).toBe('chief');
  });

  it('Undo rewinds it on the chat socket, like a main-chat send', () => {
    const d = { mainChatOnScreen: vi.fn(() => 'gm-1'), rewindMain: vi.fn(), undoAgentSend: vi.fn(() => true) };
    expect(undoVoiceSend({ workspaceId: MANAGER_WORKSPACE_ID, chatId: 'gm-1', messageId: 'msg-1' }, d)).toBeNull();
    expect(d.rewindMain).toHaveBeenCalledWith('msg-1');
    expect(d.undoAgentSend).not.toHaveBeenCalled();
  });
});
