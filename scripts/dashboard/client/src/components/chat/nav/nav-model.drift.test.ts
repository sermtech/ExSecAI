// @vitest-environment node
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- untyped server module, imported for comparison only
import { RECENT_ACTIVE_WINDOW_MS as SERVER_WINDOW } from '../../../../../../core/chat-activity-window.js';
// @ts-expect-error -- untyped server module, imported for comparison only
import { GENERAL_MANAGER_AGENT as SERVER_GM, activeGeneralManagerOf, generalChatsOf } from '../../../../../server/lib/general-manager.js';
import { RECENT_ACTIVE_WINDOW_MS, GENERAL_MANAGER_AGENT, managerChatOf, generalChatOf } from './nav-model';
import type { NavChat, NavProject } from './types';

/**
 * `nav-model.ts` hand-mirrors the server's recent-activity window (the client
 * cannot import `scripts/core`), and the server-side fleet view uses the same
 * number to decide what is "active". Importing both, like
 * `chatProactiveDefaults.drift.test.ts`, keeps the two from drifting silently.
 */
describe('the recent-active window does not drift from the server constant', () => {
  it('matches the server RECENT_ACTIVE_WINDOW_MS', () => {
    expect(RECENT_ACTIVE_WINDOW_MS).toBe(SERVER_WINDOW);
  });

  it('the General Manager role name matches the server rule (lib/general-manager.js)', () => {
    expect(GENERAL_MANAGER_AGENT).toBe(SERVER_GM);
  });

  it('"Ask manager" opens the chat the server calls the ACTIVE General Manager (lib/general-manager.js)', () => {
    const rows = [
      { id: 'coder', agent: 'coder', archived: false, updatedAt: 9 },
      { id: 'old', agent: GENERAL_MANAGER_AGENT, archived: false, updatedAt: 1 },
      { id: 'new', agent: GENERAL_MANAGER_AGENT, archived: false, updatedAt: 5 },
      { id: 'put-away', agent: GENERAL_MANAGER_AGENT, archived: true, updatedAt: 8 },
    ];
    const chats = rows.map((r) => ({ key: r.id, chatId: r.id, agent: r.agent, archived: r.archived, updatedAt: r.updatedAt }) as unknown as NavChat);
    const projects = [{ id: 'general', name: 'General', kind: 'general', chats } as unknown as NavProject];
    expect(managerChatOf(projects)?.chatId).toBe(activeGeneralManagerOf(rows)?.id);
    expect(activeGeneralManagerOf(rows)?.id).toBe('new');
    expect(managerChatOf([])).toBeNull();
    expect(activeGeneralManagerOf([])).toBeNull();
  });

  it('a General voice turn opens the chat the server would pick for General (lib/general-manager.js)', () => {
    const rows = [
      { id: 'chief', agent: GENERAL_MANAGER_AGENT, archived: false, updatedAt: 9 },
      { id: 'put-away', agent: null, archived: true, updatedAt: 8 },
      { id: 'coder', agent: 'coder', archived: false, updatedAt: 5 },
      { id: 'old', agent: null, archived: false, updatedAt: 1 },
    ];
    const chats = rows.map((r) => ({ key: r.id, chatId: r.id, agent: r.agent, archived: r.archived, updatedAt: r.updatedAt }) as unknown as NavChat);
    const projects = [{ id: 'general', name: 'General', kind: 'general', chats } as unknown as NavProject];
    // The server reads chat-store's list, newest first; its first General chat is its pick.
    expect(generalChatOf(projects)?.chatId).toBe(generalChatsOf(rows)[0]?.id);
    expect(generalChatsOf(rows)[0]?.id).toBe('coder');
  });

  it('the server constant is a positive number', () => {
    expect(typeof SERVER_WINDOW).toBe('number');
    expect(SERVER_WINDOW).toBeGreaterThan(0);
  });
});
