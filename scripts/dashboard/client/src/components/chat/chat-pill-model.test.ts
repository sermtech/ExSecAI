import { describe, it, expect } from 'vitest';
import { chatPillState, chatPillHiddenOn, chatPillName, chatTabLabel } from './chat-pill-model';
import type { ChatActivityMap, ChatActivityRow } from '../../hooks/useChatActivity';

function row(workspaceId: string, chatId: string, state: ChatActivityRow['state'], startedAt: number | null = null): [string, ChatActivityRow] {
  return [`${workspaceId}/${chatId}`, {
    workspaceId, chatId, state, startedAt, lastAction: null, harness: 'pi', title: null, errorText: null,
  }];
}

const map = (...rows: [string, ChatActivityRow][]): ChatActivityMap => Object.fromEntries(rows);

describe('chatPillState (the desktop pill and the phone Chat tab read the SAME rule)', () => {
  it('is idle when no chat is running or unread (an absent chat is idle)', () => {
    expect(chatPillState({})).toEqual({ kind: 'idle' });
    expect(chatPillState(map(row('general', 'a', 'queued')))).toEqual({ kind: 'idle' });
  });

  it('is working while any chat runs, timed from the LONGEST-running one', () => {
    const s = chatPillState(map(row('general', 'a', 'running', 5000), row('w1', 'b', 'running', 2000)));
    expect(s).toEqual({ kind: 'working', count: 2, startedAt: 2000 });
  });

  it('a running chat with no start time is still working, untimed', () => {
    expect(chatPillState(map(row('w1', 'b', 'running', null)))).toEqual({ kind: 'working', count: 1, startedAt: null });
  });

  it('unread outranks working: a reply waiting for the owner is the thing to act on', () => {
    const s = chatPillState(map(row('general', 'a', 'running', 1), row('w1', 'b', 'unread'), row('w2', 'c', 'unread')));
    expect(s).toEqual({ kind: 'unread', count: 2 });
  });

  it('never invents a "needs you" state: error is not mapped to anything new', () => {
    expect(chatPillState(map(row('w1', 'b', 'error')))).toEqual({ kind: 'idle' });
  });
});

describe('chatPillName (the accessible name says what the glyph and word say)', () => {
  it('names each state and the shortcut', () => {
    expect(chatPillName({ kind: 'idle' }, '')).toBe('Open chat (Ctrl+J)');
    expect(chatPillName({ kind: 'working', count: 1, startedAt: 0 }, '0:42')).toBe('Open chat. A chat is working, 0:42 (Ctrl+J)');
    expect(chatPillName({ kind: 'working', count: 3, startedAt: null }, '')).toBe('Open chat. 3 chats are working (Ctrl+J)');
    expect(chatPillName({ kind: 'unread', count: 1 }, '')).toBe('Open chat. 1 new reply (Ctrl+J)');
    expect(chatPillName({ kind: 'unread', count: 2 }, '')).toBe('Open chat. 2 new replies (Ctrl+J)');
  });
});

describe('chatTabLabel (the phone Chat tab: a dot and a count while replies wait)', () => {
  it('reads "Chat N" only for unread', () => {
    expect(chatTabLabel({ kind: 'idle' })).toBe('Chat');
    expect(chatTabLabel({ kind: 'working', count: 1, startedAt: 1 })).toBe('Chat');
    expect(chatTabLabel({ kind: 'unread', count: 2 })).toBe('Chat 2');
  });
});

describe('chatPillHiddenOn (pages whose own controls sit where the pill would)', () => {
  it('shows on ordinary pages', () => {
    for (const p of ['/', '/tasks', '/settings', '/workspaces', '/automations/x']) expect(chatPillHiddenOn(p)).toBe(false);
  });

  it('hides on a workspace page (its composer Send is bottom right) and the full-bleed routes', () => {
    for (const p of ['/workspaces/fw-1', '/workspaces/fw-1/threads/t', '/ide', '/ide/x', '/files', '/files/a/b']) {
      expect(chatPillHiddenOn(p)).toBe(true);
    }
    expect(chatPillHiddenOn('/filesystem')).toBe(false);
    expect(chatPillHiddenOn('/ideas')).toBe(false);
  });
});
