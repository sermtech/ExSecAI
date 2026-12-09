import { describe, it, expect } from 'vitest';
import { voiceChatNumbers } from './nav-model';
import type { NavChat, NavProject } from './types';

const chat = (projectId: string, chatId: string, extra: Partial<NavChat> = {}): NavChat => ({
  key: `${projectId}:${chatId}`, projectId, chatId, title: 't', harness: 'pi', state: 'idle', ...extra,
});

describe('voiceChatNumbers (the "chat N" badge)', () => {
  it('numbers a workspace\'s unarchived chats newest id first, Pi and Claude Code together', () => {
    const p: NavProject = { id: 'fw-a', name: 'Anita', kind: 'workspace', chats: [
      chat('fw-a', 'ac-3', { harness: 'claude-code' }), chat('fw-a', 'ac-1'),
      chat('fw-a', 'ac-2', { archived: true }), chat('fw-a', 'term-1', { harness: 'terminal' }),
    ] };
    expect([...voiceChatNumbers([p])]).toEqual([['fw-a:ac-3', 1], ['fw-a:ac-1', 2]]);
  });

  it('draws nothing for a single chat', () => {
    const one: NavProject = { id: 'fw-b', name: 'B', kind: 'workspace', chats: [chat('fw-b', 'ac-1'), chat('fw-b', 'ac-2', { archived: true })] };
    expect(voiceChatNumbers([one]).size).toBe(0);
  });

  it('numbers General like a project ("agent chat, chat two"); Chief and its group never get a number', () => {
    const general: NavProject = { id: 'general', name: 'General', kind: 'general', chats: [
      chat('general', 'chat-1'), chat('general', 'chat-3'), chat('general', 'chat-2', { agent: 'general-manager' }),
    ] };
    const chief: NavProject = { id: ':manager', name: 'Chief', kind: 'general', chats: [chat('general', 'chat-9', { agent: 'general-manager' }), chat('general', 'chat-8', { agent: 'general-manager' })] };
    expect([...voiceChatNumbers([chief, general])]).toEqual([['general:chat-3', 1], ['general:chat-1', 2]]);
  });
});
