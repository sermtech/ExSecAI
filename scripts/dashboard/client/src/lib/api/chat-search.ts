import { fetchJSON, BASE } from './base';

/**
 * GET /api/chat-search (server: routes/workspace/chat-search.js, rules in
 * lib/chat-search.js): full-text search over every chat's messages.
 */

/** The shortest query the UI sends (the server's own floor is 2). */
export const MESSAGE_SEARCH_MIN_CHARS = 3;

/** The query's words, as the server splits them (whitespace); used to highlight hits. */
export const queryWords = (query: string) => query.trim().split(/\s+/).filter(Boolean);

export interface ChatSearchResult {
  /** `<projectId>/<chatId>` (`general/<chatId>` for General) -- the navigator's NavChat.key. */
  chatKey: string;
  projectId: string;
  projectName: string;
  chatId: string;
  /** Null for an untitled chat. */
  title: string | null;
  /** 'pi' | 'claude-code'. */
  harness: string;
  /** About 140 characters around the first hit; may start or end with "...". */
  snippet: string;
  /** ISO time of the matching message. */
  matchedAt: string;
  archived: boolean;
}

/** Newest match first. A failed request rejects (an error is not "no results"). */
export const fetchChatSearch = async (q: string, signal?: AbortSignal, limit?: number): Promise<ChatSearchResult[]> => {
  const params = new URLSearchParams({ q });
  if (limit !== undefined) params.set('limit', String(limit));
  const body = await fetchJSON<{ results: ChatSearchResult[] }>(`${BASE}/chat-search?${params}`, { signal });
  return body.results;
};
