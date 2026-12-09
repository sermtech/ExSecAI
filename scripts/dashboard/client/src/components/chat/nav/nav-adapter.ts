// Server data -> the navigator's view-model (types.ts). Pure, so the one place
// that decides a row's state, harness and name is testable without React.
// The ONLY adapter: ChatPanel's navigator, its tabs, Open chats and its Agents
// pane all read the NavProject[] built here.
import { GENERAL_PROJECT_ID, type ChatProject } from '../../../lib/api/chat-projects';
import type { ChatActivityMap } from '../../../hooks/useChatActivity';
import type { TerminalActivity } from '../../../lib/api/terminal';
import type { Harness, NavChat, NavProject } from './types';
import { EMPTY_CHAT_TITLE, GENERAL_MANAGER_AGENT, MANAGER_GROUP_ID, MANAGER_NAME } from './nav-model';

/** A terminal row as the terminal row actions take it (useTerminalRowActions).
 *  Fails fast on a chat row: a chat's id sent as a terminal's would DELETE nothing
 *  that exists, or worse, something that does. */
export function terminalTargetOf(chat: NavChat): { id: string; name: string; color: string | null; activity: TerminalActivity } {
  if (chat.harness !== 'terminal' || !chat.terminal) throw new Error(`nav: "${chat.key}" is not a terminal row`);
  return { id: chat.chatId, name: chat.title, color: chat.terminal.color, activity: chat.terminal.activity };
}

/** `<projectId>/<chatId>` -- identical to the chat-activity topic's key. */
export const chatNavKey = (projectId: string, chatId: string) => `${projectId}/${chatId}`;

/**
 * The project id a project's CHATS carry (their key's first segment, the chat-activity
 * key). An agent's chats run on the main chat pool, so they are General chats to every
 * action (open, rename, pin, archive, delete, live state): they keep projectId 'general'
 * and only the GROUP is the agent's, as the Chief group does.
 */
const chatProjectIdOf = (p: { id: string; kind: string }) => (p.kind === 'agent' ? GENERAL_PROJECT_ID : p.id);

/** A terminal row's key; `terminal:` keeps it from ever colliding with a chat id. */
export const terminalNavKey = (projectId: string, terminalId: string) => `${projectId}/terminal:${terminalId}`;

function harnessOf(backend: string): Harness {
  if (backend === 'pi' || backend === 'claude-code') return backend;
  // Fail fast: a row drawn with a guessed harness would send its New-chat and
  // backend controls to the wrong engine.
  throw new Error(`chat-projects: unknown chat backend "${backend}"`);
}

/**
 * An untitled chat is named by its first user message. "Untitled" is decided
 * by the SERVER: GET /api/chat-projects reports a workspace chat still carrying
 * agent-store's default title as `title: null`, so no copy of that string
 * lives here.
 */
function displayTitle(title: string | null, preview: string | null | undefined): string {
  return title || preview || EMPTY_CHAT_TITLE;
}

/**
 * Merge the project list (GET /api/chat-projects) with the activity topics.
 * A chat's state comes from `chat-activity`, else 'idle' (the topic omits idle
 * chats). Terminals follow the chats as harness 'terminal' rows; their status
 * is the `terminal-activity` topic's, else the one the list carried.
 */
export function toNavProjects(
  projects: ChatProject[],
  activity: ChatActivityMap,
  terminalActivity: Readonly<Record<string, TerminalActivity>> = {},
): NavProject[] {
  const list = projects.map((p) => {
    const chats: NavChat[] = p.chats.map((c) => {
      const key = chatNavKey(chatProjectIdOf(p), c.id);
      const row = activity[key];
      return {
        key,
        projectId: chatProjectIdOf(p),
        chatId: c.id,
        title: displayTitle(c.title, c.preview),
        harness: harnessOf(c.backend),
        state: row?.state ?? 'idle',
        startedAt: row?.startedAt ?? undefined,
        lastAction: row?.lastAction ?? null,
        errorText: row?.errorText ?? null,
        updatedAt: Date.parse(c.updatedAt),
        pinned: c.pinned,
        archived: c.archived,
        branch: !!c.parentChatId,
        preview: c.preview,
        agent: c.agent,
        model: c.model,
        messageCount: c.messageCount,
        costUsd: c.costUsd,
      };
    });
    for (const t of p.terminals) {
      chats.push({
        key: terminalNavKey(p.id, t.id),
        projectId: p.id,
        chatId: t.id,
        title: t.name,
        harness: 'terminal',
        state: 'idle',
        terminal: { alive: t.alive, color: t.color, activity: terminalActivity[t.id] ?? t.activity },
      });
    }
    return { id: p.id, name: p.name, directory: p.directory, kind: p.kind, color: p.color ?? null, agentError: p.agentError ?? null, chats };
  });
  return withManagerGroup(list);
}

/**
 * General's General Manager chats moved into their own group (MANAGER_GROUP_ID), placed
 * just before General; the agent groups (kind 'agent') follow it, between Chief and the
 * projects. The Chief group is an AGENT group too, and its id is Chief's pack slug, so the
 * Agents tab lists it and the agent menu, wake button and persona reach its pack; only its
 * chats stay General's (the server lists no project for Chief, chat-kinds.js). Both listed even when empty: their + is where a new chat starts.
 */
function withManagerGroup(all: NavProject[]): NavProject[] {
  const agents = all.filter((p) => p.kind === 'agent');
  const list = all.filter((p) => p.kind !== 'agent');
  const at = list.findIndex((p) => p.id === GENERAL_PROJECT_ID);
  if (at < 0) return all;
  const general = list[at];
  const isManager = (c: NavChat) => c.agent === GENERAL_MANAGER_AGENT;
  const manager: NavProject = {
    id: MANAGER_GROUP_ID, name: MANAGER_NAME, kind: 'agent', color: null, chats: general.chats.filter(isManager),
  };
  return [...list.slice(0, at), manager, ...agents, { ...general, chats: general.chats.filter((c) => !isManager(c)) }, ...list.slice(at + 1)];
}

/**
 * Activity keys whose chat the list does not contain -- a chat created by
 * another tab, a voice turn, or a fork. The caller refetches the list.
 */
export function unknownActivityKeys(projects: ChatProject[], activity: ChatActivityMap): string[] {
  const known = new Set<string>();
  for (const p of projects) for (const c of p.chats) known.add(chatNavKey(chatProjectIdOf(p), c.id));
  return Object.keys(activity).filter((key) => !known.has(key));
}

/**
 * The workspace's DEFAULT chat as the server picks it
 * (WorkspaceAgentManager#defaultChatId): of the non-archived chats, a pinned
 * one first, then the most recently UPDATED -- the chat in use, not the newest
 * created (2026-10-29, chat UX finding V1). Ties keep server order. Null when
 * there is none yet -- the server creates one on first use, and the caller
 * waits for the list to show it rather than guessing an id.
 */
export function defaultChatIdOf(project: ChatProject | undefined): string | null {
  return mostRecentChatOf(project?.chats.filter((c) => !c.archived) ?? [])?.id ?? null;
}

/**
 * The chat of `chats` that ranks first as a default: pinned, then the latest
 * `updatedAt`, ties to the earlier entry. The one ranking `defaultChatIdOf` and
 * `lib/workspace-chat.ts#pickWorkspaceChat` (several open tabs of one
 * workspace) share.
 */
export function mostRecentChatOf<C extends { pinned: boolean; updatedAt: string }>(chats: C[]): C | null {
  let best: C | null = null;
  for (const c of chats) {
    if (!best) { best = c; continue; }
    if (c.pinned !== best.pinned) { if (c.pinned) best = c; continue; }
    if (c.updatedAt > best.updatedAt) best = c;
  }
  return best;
}
