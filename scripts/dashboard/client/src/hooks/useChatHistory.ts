import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BASE, fetchJSON } from '../lib/api/base';

export interface ChatSessionSummary {
  id: string;
  title: string | null;
  titleSource: 'user' | 'auto-llm' | 'placeholder' | string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  archived: boolean;
  parentChatId: string | null;
  parentMessageId: string | null;
  messageCount: number;
  preview: string;
}

interface ListResponse {
  chats: ChatSessionSummary[];
}

export type HistoryFilter = 'all' | 'pinned' | 'archived';

export interface HistoryBuckets {
  pinned: ChatSessionSummary[];
  today: ChatSessionSummary[];
  yesterday: ChatSessionSummary[];
  last7: ChatSessionSummary[];
  last30: ChatSessionSummary[];
  older: ChatSessionSummary[];
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function bucketize(chats: ChatSessionSummary[]): HistoryBuckets {
  const now = Date.now();
  const todayStart = startOfDay(now);
  const yesterdayStart = todayStart - 24 * 3600 * 1000;
  const sevenDaysAgo = todayStart - 7 * 24 * 3600 * 1000;
  const thirtyDaysAgo = todayStart - 30 * 24 * 3600 * 1000;

  const pinned: ChatSessionSummary[] = [];
  const today: ChatSessionSummary[] = [];
  const yesterday: ChatSessionSummary[] = [];
  const last7: ChatSessionSummary[] = [];
  const last30: ChatSessionSummary[] = [];
  const older: ChatSessionSummary[] = [];

  for (const c of chats) {
    if (c.pinned) {
      pinned.push(c);
      continue;
    }
    const t = c.updatedAt;
    if (t >= todayStart) today.push(c);
    else if (t >= yesterdayStart) yesterday.push(c);
    else if (t >= sevenDaysAgo) last7.push(c);
    else if (t >= thirtyDaysAgo) last30.push(c);
    else older.push(c);
  }
  return { pinned, today, yesterday, last7, last30, older };
}

export interface UseChatHistoryReturn {
  chats: ChatSessionSummary[];
  filteredChats: ChatSessionSummary[];
  buckets: HistoryBuckets;
  isLoading: boolean;
  error: string | null;
  search: string;
  setSearch: (s: string) => void;
  filter: HistoryFilter;
  setFilter: (f: HistoryFilter) => void;
  refetch: () => void;
}

/**
 * Fetches the chat session list from REST, invalidating on every
 * chatListVersion bump (which useChatSocket ticks in response to the
 * server's `chat_list_updated` broadcast).
 *
 * Filter/search state is local to the panel -- it doesn't round-trip.
 */
export function useChatHistory(
  chatListVersion: number,
  /**
   * Sessions supplied by the caller instead of fetched.
   *
   * The main chat's sessions live behind `GET /chat/sessions`; the workspace
   * agent's arrive over its own socket as `agent_history`. Rather than teach
   * the panel about two transports, the caller hands in a list and the REST
   * query is switched OFF -- `undefined` keeps the original behaviour exactly,
   * so the main chat is untouched.
   */
  externalChats?: ChatSessionSummary[],
): UseChatHistoryReturn {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const usingExternal = externalChats !== undefined;

  const query = useQuery<ListResponse, Error>({
    queryKey: ['chatSessions'],
    queryFn: () => fetchJSON<ListResponse>(`${BASE}/chat/sessions`),
    staleTime: 1000,
    // Not merely unused when a list is supplied -- ACTIVELY WRONG. A workspace
    // agent panel firing this would show the main chat's sessions while its own
    // list sat in the prop, and clicking one would ask the workspace socket to
    // open a chat id it has never heard of.
    enabled: !usingExternal,
  });

  // Bump -> invalidate. Done via effect rather than baking the version into
  // the queryKey so that identical versions (e.g. remount) don't triple-fetch.
  useEffect(() => {
    if (!usingExternal && chatListVersion > 0) {
      qc.invalidateQueries({ queryKey: ['chatSessions'] });
    }
  }, [chatListVersion, qc, usingExternal]);

  const chats = useMemo(
    () => externalChats ?? query.data?.chats ?? [],
    [externalChats, query.data],
  );

  const filteredChats = useMemo(() => {
    let out = chats;
    if (filter === 'pinned') out = out.filter(c => c.pinned);
    else if (filter === 'archived') out = out.filter(c => c.archived);
    else out = out.filter(c => !c.archived);

    const q = search.trim().toLowerCase();
    if (q) {
      out = out.filter(c =>
        (c.title || '').toLowerCase().includes(q) ||
        (c.preview || '').toLowerCase().includes(q)
      );
    }
    return out;
  }, [chats, filter, search]);

  const buckets = useMemo(() => bucketize(filteredChats), [filteredChats]);

  return {
    chats,
    filteredChats,
    buckets,
    // A disabled query reports isLoading true forever, which would leave the
    // panel showing a spinner over a list it already has.
    isLoading: usingExternal ? false : query.isLoading,
    error: usingExternal ? null : (query.error ? query.error.message : null),
    search,
    setSearch,
    filter,
    setFilter,
    refetch: () => qc.invalidateQueries({ queryKey: ['chatSessions'] }),
  };
}
