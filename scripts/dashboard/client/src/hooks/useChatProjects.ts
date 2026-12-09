import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchChatProjects, type ChatProject } from '../lib/api/chat-projects';
import { unknownActivityKeys } from '../components/chat/nav/nav-adapter';
import type { ChatActivityMap } from './useChatActivity';

export const CHAT_PROJECTS_QUERY_KEY = ['chat-projects'] as const;

/** The ONE chat-projects query. ChatPanel (through useChatProjects) and the
 *  Ctrl+K palette both read it, so they share one cache entry and one list. */
export const chatProjectsQuery = { queryKey: CHAT_PROJECTS_QUERY_KEY, queryFn: fetchChatProjects };

export interface UseChatProjectsOptions {
  /** The chat-activity topic. A row for a chat the list lacks triggers a refetch. */
  activity: ChatActivityMap;
  /** The main chat socket's `chatListVersion` (bumps on every chat_list_updated). */
  chatListVersion: number;
}

export interface UseChatProjectsResult {
  projects: ChatProject[];
  isLoading: boolean;
  /** The list has arrived at least once. Until then `projects` is empty and
   *  says nothing about which chats exist (useChatTabsSync prunes only after). */
  loaded: boolean;
  error: Error | null;
  /** Refetch now. Workspace sockets call it on chat_created / chat_deleted / a new chats[]. */
  refresh: () => void;
}

/**
 * The chat panel's project list (GET /api/chat-projects) as a TanStack query.
 *
 * The list is a READ of two stores that change elsewhere, so it is invalidated
 * by every signal that says a chat appeared, vanished or was renamed:
 *  - the main socket's `chat_list_updated` (General's CHAT-SESSIONS), via
 *    `chatListVersion`;
 *  - the workspace sockets' `chat_created` / `chat_deleted` / a fresh chats[],
 *    via `refresh` (their owner calls it);
 *  - the activity topic naming a chat the list does not contain (a voice turn,
 *    another browser, a fork). Each unknown key refetches ONCE: a row the list
 *    can never contain (a lane reporting a chat id the store has not written
 *    yet) must not become a refetch loop on every snapshot.
 */
export function useChatProjects({ activity, chatListVersion }: UseChatProjectsOptions): UseChatProjectsResult {
  const qc = useQueryClient();
  const query = useQuery(chatProjectsQuery);
  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: CHAT_PROJECTS_QUERY_KEY });
  }, [qc]);

  const seenVersion = useRef(chatListVersion);
  useEffect(() => {
    if (chatListVersion === seenVersion.current) return;
    seenVersion.current = chatListVersion;
    refresh();
  }, [chatListVersion, refresh]);

  const asked = useRef(new Set<string>());
  const projects = query.data?.projects;
  useEffect(() => {
    if (!projects) return;
    const fresh = unknownActivityKeys(projects, activity).filter((k) => !asked.current.has(k));
    if (fresh.length === 0) return;
    for (const k of fresh) asked.current.add(k);
    refresh();
  }, [projects, activity, refresh]);

  return {
    projects: projects ?? EMPTY,
    isLoading: query.isLoading,
    loaded: projects !== undefined,
    error: query.error,
    refresh,
  };
}

const EMPTY: ChatProject[] = [];
