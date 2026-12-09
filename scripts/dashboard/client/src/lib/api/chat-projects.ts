import { fetchJSON, BASE, JSON_HEADERS, ApiError } from './base';
import type { TerminalActivity } from './terminal';

/**
 * GET /api/chat-projects and the workspace-chat CRUD beside it
 * (server: routes/workspace/chat-projects.js). General (`id: 'general'`) is the
 * data root; its chats are the main chat's CHAT-SESSIONS and are managed over
 * the main chat socket, so the three mutations refuse it server-side.
 */
export const GENERAL_PROJECT_ID = 'general';

export interface ChatProjectChat {
  id: string;
  title: string | null;
  /** 'pi' | 'claude-code'; anything else is a server bug the adapter refuses. */
  backend: string;
  /** ISO string for both stores. */
  updatedAt: string;
  pinned: boolean;
  archived: boolean;
  /** The first user message (both stores; the server derives it), which names an untitled chat. */
  preview: string | null;
  parentChatId: string | null;
  /** Workspace chats only -- General's chat-store record carries no model field. */
  model: string | null;
  /** The chat's agent role (`set_agent`; General chats only), else null -- e.g. the General Manager's. */
  agent: string | null;
  /** User + assistant messages. */
  messageCount: number | null;
  /** Sum of banked spend for this chat; null when nothing was ever banked (never 0). */
  costUsd: number | null;
}

/** One project terminal as the project list carries it (server: chat-projects.js#terminalRow). */
export interface ChatProjectTerminal {
  id: string;
  name: string;
  /** A shell runs for it now; a stopped terminal is listed too. */
  alive: boolean;
  color: string | null;
  activity: TerminalActivity;
}

export interface ChatProject {
  id: string;
  name: string;
  directory: string;
  /** 'agent': one non-Chief agent pack (id = its slug); its chats open on the MAIN chat
   *  socket and their live state and cost are General's (`general/<chatId>`). */
  kind: 'general' | 'workspace' | 'agent';
  /** The workspace's or agent's saved colour (`#rrggbb`), else null; General is always null.
   *  Optional: a bundle can meet a server started before the field existed. */
  color?: string | null;
  chats: ChatProjectChat[];
  terminals: ChatProjectTerminal[];
  /** Set when a workspace's chats could not be read; `chats` is then empty. */
  error?: string;
  /** Agent projects only: why the pack does not load (the panel marks it red). */
  agentError?: string;
}

const chatUrl = (projectId: string, chatId?: string) =>
  `${BASE}/chat-projects/${encodeURIComponent(projectId)}/chats${chatId ? `/${encodeURIComponent(chatId)}` : ''}`;

export const fetchChatProjects = () =>
  fetchJSON<{ projects: ChatProject[] }>(`${BASE}/chat-projects`);

export const createProjectChat = (projectId: string, backend: 'pi' | 'claude-code') =>
  fetchJSON<{ chat: ChatProjectChat }>(chatUrl(projectId), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ backend }),
  });

export const updateProjectChat = (
  projectId: string,
  chatId: string,
  patch: { title?: string; pinned?: boolean; archived?: boolean },
) =>
  fetchJSON<{ ok: true }>(chatUrl(projectId, chatId), {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(patch),
  });

/** Move a WORKSPACE chat to another workspace (its id stays; its cost and trigger subscriptions follow it). The server refuses General and agent chats (400) and a chat that is answering or already being moved (409). */
export const moveProjectChat = (projectId: string, chatId: string, to: string) =>
  fetchJSON<{ projectId: string; chat: ChatProjectChat }>(`${chatUrl(projectId, chatId)}/move`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ to }),
  });

/**
 * Did a FAILED move still move the chat? The server marks such an answer `moved: true` (a
 * cross-drive move whose original could not be deleted; a trigger-subscription rewrite that
 * failed). The caller then treats the chat as moved and still shows the error.
 */
export const chatDidMove = (err: unknown): boolean => err instanceof ApiError && err.body?.moved === true;

/** An agent's "Mark all read": clears the unread and error marks of every chat of that agent. */
export const markProjectRead = (projectId: string) =>
  fetchJSON<{ ok: boolean; cleared: number }>(`${BASE}/chat-projects/${encodeURIComponent(projectId)}/read`, { method: 'POST' });

export const deleteProjectChat = (projectId: string, chatId: string) =>
  fetchJSON<{ removed: boolean }>(chatUrl(projectId, chatId), { method: 'DELETE' });
