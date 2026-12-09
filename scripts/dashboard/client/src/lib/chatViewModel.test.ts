// @vitest-environment node
/**
 * The chat window's view ring: main chat plus every rostered voice agent.
 *
 * Pure, because the arrows have to behave the same whether the user clicked
 * them or a spoken turn moved the view, and because "which sockets should be
 * open" is a rule worth testing without a WebSocket.
 */
import { describe, it, expect } from 'vitest';
import {
  buildChatViews,
  deliveredTurnView,
  nextChatView,
  prevChatView,
  isSameChatView,
  socketsToHold,
  chatViewKey,
  MAIN_CHAT_VIEW_KEY,
  type ChatView,
} from './chatViewModel';
import { MAIN_CHAT_WORKSPACE_ID } from './voiceRouting';

const ROSTER = [
  { phrase: 'agent work', workspaceId: 'fw-work' },
  { phrase: 'agent personal', workspaceId: 'fw-personal' },
];

const MAIN: ChatView = { kind: 'main' };
const WORK: ChatView = { kind: 'agent', workspaceId: 'fw-work' };
const PERSONAL: ChatView = { kind: 'agent', workspaceId: 'fw-personal' };

describe('buildChatViews', () => {
  it('is main chat alone in single mode -- the arrows have nothing to cycle', () => {
    expect(buildChatViews({ mode: 'single', agents: ROSTER })).toEqual([MAIN]);
  });

  it('is main chat followed by the roster IN ORDER in multi mode', () => {
    expect(buildChatViews({ mode: 'multi', agents: ROSTER })).toEqual([MAIN, WORK, PERSONAL]);
  });

  it('is main chat alone when routing is absent', () => {
    expect(buildChatViews(undefined)).toEqual([MAIN]);
  });

  it('does NOT add a second main entry for the main-chat sentinel -- main is already index 0', () => {
    // A rostered sentinel gives the main chat a spoken address; the ring
    // already starts at home, and a second "home" would make the arrows visit
    // it twice per cycle.
    const withMain = [...ROSTER, { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }];
    const views = buildChatViews({ mode: 'multi', agents: withMain });
    expect(views).toEqual([MAIN, WORK, PERSONAL]);
    expect(views.filter((v) => v.kind === 'main')).toHaveLength(1);
  });

  it('lists each workspace ONCE when several roster rows address it, in first-seen order (CHAT-04)', () => {
    // A roster carries one row per CALL PHRASE, so one agent with three
    // phrases is three rows -- the live config listed each agent three times
    // in the chat menu. A stop is a workspace, not a phrase.
    const aliased = [
      { phrase: 'agent work', workspaceId: 'fw-work' },
      { phrase: 'agent personal', workspaceId: 'fw-personal' },
      { phrase: 'hey work', workspaceId: 'fw-work' },
      { phrase: 'personal please', workspaceId: 'fw-personal' },
      { phrase: 'work work', workspaceId: 'fw-work' },
    ];
    expect(buildChatViews({ mode: 'multi', agents: aliased })).toEqual([MAIN, WORK, PERSONAL]);
  });
});

describe('deliveredTurnView', () => {
  it('moves the view HOME for a sentinel delivery and to the agent for a real id', () => {
    expect(deliveredTurnView(MAIN_CHAT_WORKSPACE_ID)).toEqual(MAIN);
    expect(deliveredTurnView('fw-work')).toEqual(WORK);
  });

  it('names THE chat a turn went to, so the window opens that chat (2026-10-29)', () => {
    expect(deliveredTurnView('fw-work', 'ac-1')).toEqual({ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1' });
    // The sentinel is the main chat: it never carries a workspace chat id.
    expect(deliveredTurnView(MAIN_CHAT_WORKSPACE_ID, 'gc-1')).toEqual(MAIN);
  });
});

describe('cycling', () => {
  const views = buildChatViews({ mode: 'multi', agents: ROSTER });

  it('moves forward through the ring and WRAPS', () => {
    expect(nextChatView(views, MAIN)).toEqual(WORK);
    expect(nextChatView(views, WORK)).toEqual(PERSONAL);
    expect(nextChatView(views, PERSONAL)).toEqual(MAIN);
  });

  it('moves backward through the ring and wraps', () => {
    expect(prevChatView(views, MAIN)).toEqual(PERSONAL);
    expect(prevChatView(views, PERSONAL)).toEqual(WORK);
  });

  it('returns to main chat when the current view was removed from the roster', () => {
    // The roster is editable while the view is open. Landing on a view that no
    // longer exists would render an agent panel wired to nothing.
    const shrunk = buildChatViews({ mode: 'multi', agents: [ROSTER[0]] });
    expect(nextChatView(shrunk, PERSONAL)).toEqual(MAIN);
  });

  it('steps from a view naming a chat as from its workspace', () => {
    expect(nextChatView(views, { kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-a' })).toEqual(PERSONAL);
  });

  it('stays on main chat when there is nowhere else to go', () => {
    expect(nextChatView([MAIN], MAIN)).toEqual(MAIN);
    expect(prevChatView([MAIN], MAIN)).toEqual(MAIN);
  });
});

describe('isSameChatView', () => {
  it('compares by kind and workspace, not identity', () => {
    expect(isSameChatView(WORK, { kind: 'agent', workspaceId: 'fw-work' })).toBe(true);
    expect(isSameChatView(WORK, PERSONAL)).toBe(false);
    expect(isSameChatView(MAIN, WORK)).toBe(false);
  });

  it('a different CHAT of the same workspace is a different view; a view naming no chat matches any', () => {
    const a = { kind: 'agent' as const, workspaceId: 'fw-work', chatId: 'ac-a' };
    const b = { kind: 'agent' as const, workspaceId: 'fw-work', chatId: 'ac-b' };
    expect(isSameChatView(a, b)).toBe(false);
    expect(isSameChatView(a, { ...a })).toBe(true);
    expect(isSameChatView(a, WORK)).toBe(true);
    expect(isSameChatView(WORK, b)).toBe(true);
  });
});

describe('chatViewKey', () => {
  it('files the main chat under the shared constant', () => {
    expect(chatViewKey(MAIN)).toBe(MAIN_CHAT_VIEW_KEY);
  });

  it('files an agent view under its workspace id', () => {
    expect(chatViewKey(WORK)).toBe('fw-work');
  });

  it('files every chat of a workspace under one key -- the badges are per agent', () => {
    expect(chatViewKey({ kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-a' })).toBe('fw-work');
  });

  it('agrees with isSameChatView: equal keys, same view', () => {
    // The key is the identity rule flattened to a string; if these two ever
    // disagree, badge bookkeeping and the ring walk different views.
    const views = [MAIN, WORK, PERSONAL];
    for (const a of views) {
      for (const b of views) {
        expect(chatViewKey(a) === chatViewKey(b)).toBe(isSameChatView(a, b));
      }
    }
  });
});

describe('socketsToHold', () => {
  it('holds the DISPLAYED agent only, when nothing is settling', () => {
    expect(socketsToHold(WORK, new Set())).toEqual(['fw-work']);
  });

  it('holds nothing extra while main chat is displayed', () => {
    // The main chat socket is always mounted by the provider; it is not ours.
    expect(socketsToHold(MAIN, new Set())).toEqual([]);
  });

  it('KEEPS a socket that is still finishing a turn after the view moved away', () => {
    // Closing it mid-turn would drop the reply the user asked for -- and its
    // audio, which the reply gate is counting on to stay closed.
    expect(socketsToHold(PERSONAL, new Set(['fw-work'])).sort())
      .toEqual(['fw-personal', 'fw-work']);
  });

  it('does not duplicate the displayed agent when it is also settling', () => {
    expect(socketsToHold(WORK, new Set(['fw-work']))).toEqual(['fw-work']);
  });

  it('holds settling sockets even while main chat is displayed', () => {
    expect(socketsToHold(MAIN, new Set(['fw-work']))).toEqual(['fw-work']);
  });
});
