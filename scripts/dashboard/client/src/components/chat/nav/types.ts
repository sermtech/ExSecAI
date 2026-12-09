// View-model for the chat navigator (Projects > Chats). NOT server types --
// these describe what the presentational nav components render, independent
// of how a General chat and a workspace chat happen to be fetched. See
// nav-model.ts for the pure helpers that operate on them, and
// components/chat/AGENTS.md for the "presentational until wired" note.

import type { TerminalActivity } from '../../../lib/api/terminal';

export type Harness = 'pi' | 'claude-code' | 'terminal';

export type ChatState = 'running' | 'queued' | 'error' | 'unread' | 'idle';

export interface NavChat {
  key: string;
  projectId: string;
  chatId: string;
  title: string;
  harness: Harness;
  state: ChatState;
  startedAt?: number;
  lastAction?: string | null;
  errorText?: string | null;
  updatedAt?: number;
  pinned?: boolean;
  archived?: boolean;
  /** First user message (General chats); searched alongside the title. */
  preview?: string | null;
  /** Made by a fork or rewind (the chat has a parent). */
  branch?: boolean;
  /** The chat's agent role (General chats; null when none) -- nav-model#managerChatOf reads it. */
  agent?: string | null;
  /** Terminal rows only: whether its shell runs, its colour, and its live status. */
  terminal?: { alive: boolean; color: string | null; activity: TerminalActivity };
  /** Detailed rows only. Null is "unknown" (workspace) or "not applicable" (General). */
  model?: string | null;
  messageCount?: number | null;
  /** Null means nothing was ever banked for this chat -- never treat as 0. */
  costUsd?: number | null;
}

export interface NavProject {
  id: string;
  name: string;
  directory?: string;
  kind: 'general' | 'workspace' | 'agent';
  /** Agent groups only: why the agent's pack does not load (a red mark on the header). */
  agentError?: string | null;
  /** `#rrggbb` the project header band is tinted with; null = the neutral band. */
  color?: string | null;
  chats: NavChat[];
}

/** 'open' = chats open in a chat-panel tab (ChatPanel passes the keys). */
export type NavFilter = 'all' | 'running' | 'unread' | 'pinned' | 'open' | 'archived';

/** The navigator's list density (the View menu's three radio items). */
export type NavDetail = 'compact' | 'standard' | 'detailed';

/** A row pick. `toSide` is a Ctrl/Cmd+click: open the chat in the OTHER pane of
 *  the split view (docs/plans/2026-10-30-chat-split-view.md). */
export type NavSelectChat = (chat: NavChat, opts?: { toSide: boolean }) => void;
