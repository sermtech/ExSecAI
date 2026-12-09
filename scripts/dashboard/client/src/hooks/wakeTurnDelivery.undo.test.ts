/**
 * UNDO FOR A VOICE SEND (chat UX C, 2026-10-29). Every voice send -- route,
 * fallback, the main-chat sentinel -- offers "Sent to <name>" with Undo, and
 * Undo rewinds THAT message in THAT chat. These are the two decisions Layout
 * delegates: what the toast calls the destination, and whether the rewind can
 * honestly be sent.
 */
import { describe, it, expect, vi } from 'vitest';
import { voiceSendName, undoVoiceSend } from './wakeTurnDelivery';
import { MAIN_CHAT_WORKSPACE_ID } from '../lib/voiceRouting';

describe('voiceSendName', () => {
  it('the main chat is "General", whatever its row is called', () => {
    expect(voiceSendName({ workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat' }, null)).toBe('General');
  });

  it('an agent is its roster phrase, else its workspace name', () => {
    expect(voiceSendName({ workspaceId: 'fw-w', phrase: 'agent work' }, 'Work')).toBe('agent work');
    // A fallback target's phrase is '' when no row names the displayed agent.
    expect(voiceSendName({ workspaceId: 'fw-w', phrase: '' }, 'Work')).toBe('Work');
  });

  it('names the chat on screen when neither is known yet', () => {
    expect(voiceSendName({ workspaceId: 'fw-w', phrase: '' }, null)).toBe('the chat on screen');
  });
});

describe('undoVoiceSend', () => {
  const deps = () => ({
    mainChatOnScreen: vi.fn(() => 'gc-1' as string | null),
    rewindMain: vi.fn(),
    undoAgentSend: vi.fn(() => true),
  });

  it('rewinds a main-chat send on the chat socket when that chat is still on screen', () => {
    const d = deps();
    expect(undoVoiceSend({ workspaceId: MAIN_CHAT_WORKSPACE_ID, chatId: 'gc-1', messageId: 'msg-1' }, d)).toBeNull();
    expect(d.rewindMain).toHaveBeenCalledWith('msg-1');
    expect(d.undoAgentSend).not.toHaveBeenCalled();
  });

  it('REFUSES a main-chat Undo once General shows another chat -- the socket rewinds the chat on screen', () => {
    const d = deps();
    d.mainChatOnScreen.mockReturnValue('gc-2');
    expect(undoVoiceSend({ workspaceId: MAIN_CHAT_WORKSPACE_ID, chatId: 'gc-1', messageId: 'msg-1' }, d))
      .toMatch(/another chat/);
    expect(d.rewindMain).not.toHaveBeenCalled();
  });

  it('rewinds an agent send through the roster host', () => {
    const d = deps();
    const sent = { workspaceId: 'fw-w', chatId: 'ac-1', messageId: 'msg-2' };
    expect(undoVoiceSend(sent, d)).toBeNull();
    expect(d.undoAgentSend).toHaveBeenCalledWith(sent);
  });

  it('says so when the agent chat\'s socket is gone', () => {
    const d = deps();
    d.undoAgentSend.mockReturnValue(false);
    expect(undoVoiceSend({ workspaceId: 'fw-w', chatId: 'ac-1', messageId: 'msg-2' }, d)).toMatch(/connection/);
  });
});
