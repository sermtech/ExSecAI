import { describe, it, expect } from 'vitest';
import { DOT, sidebarChatLabel, shortWhen, threadNeedsYou } from './shell-model';

describe('shell-model', () => {
  it('DOT is a spaced middle dot built at runtime (source stays ASCII)', () => {
    expect(DOT).toBe(` ${String.fromCharCode(183)} `);
  });

  describe('sidebarChatLabel', () => {
    const chat = (title: string | null, preview: string | null) => ({ title, preview });
    it('uses a real title', () => {
      expect(sidebarChatLabel(chat('Boston events this weekend', 'find events'))).toBe('Boston events this weekend');
    });
    it('falls back to the first message when the title is generic or empty', () => {
      expect(sidebarChatLabel(chat('Agent chat', 'Call Letha urgently'))).toBe('Call Letha urgently');
      expect(sidebarChatLabel(chat('Branch from Branch from Agent chat', 'Please leave my memories'))).toBe('Please leave my memories');
      expect(sidebarChatLabel(chat(null, 'Daily Zelle limit'))).toBe('Daily Zelle limit');
      expect(sidebarChatLabel(chat('New chat', '  '))).toBe('New chat');
    });
    it('says New chat -- the ONE empty-chat name -- when there is nothing to show (chat UX F)', () => {
      expect(sidebarChatLabel(chat(null, null))).toBe('New chat');
      expect(sidebarChatLabel(chat('Agent chat', null))).toBe('New chat');
      expect(sidebarChatLabel(chat('Untitled chat', ''))).toBe('New chat');
    });
    it('keeps a generic but meaningful title (a branch) when there is no first message', () => {
      expect(sidebarChatLabel(chat('Branch from Trip plan', null))).toBe('Branch from Trip plan');
    });
  });

  describe('shortWhen', () => {
    const now = new Date(2026, 9, 27, 15, 0);
    it('today: HH:MM', () => {
      expect(shortWhen(new Date(2026, 9, 27, 9, 5).toISOString(), now)).toBe('09:05');
    });
    it('within the week: weekday', () => {
      expect(shortWhen(new Date(2026, 9, 25, 9, 5).toISOString(), now)).toBe('Sun');
    });
    it('older: month and day', () => {
      expect(shortWhen(new Date(2026, 9, 1, 9, 5).toISOString(), now)).toBe('Oct 1');
    });
    it('missing or invalid: empty', () => {
      expect(shortWhen(undefined, now)).toBe('');
      expect(shortWhen('not a date', now)).toBe('');
    });
  });

  it('threadNeedsYou is true only for threads waiting on the owner', () => {
    expect(threadNeedsYou({ status: 'needs_review' })).toBe(true);
    expect(threadNeedsYou({ status: 'awaiting_approval' })).toBe(true);
    expect(threadNeedsYou({ status: 'running' })).toBe(false);
    expect(threadNeedsYou({ status: 'done' })).toBe(false);
  });
});
