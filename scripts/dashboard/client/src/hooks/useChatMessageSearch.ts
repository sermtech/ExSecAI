import { useEffect, useState } from 'react';
import { fetchChatSearch, MESSAGE_SEARCH_MIN_CHARS, type ChatSearchResult } from '../lib/api/chat-search';

/** Quiet time after the last keystroke before a search is sent. */
export const MESSAGE_SEARCH_DEBOUNCE_MS = 250;

export type MessageSearch =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; results: ChatSearchResult[] };

const IDLE: MessageSearch = { status: 'idle' };
const LOADING: MessageSearch = { status: 'loading' };

/**
 * Full-text message search for a typed query (the navigator's "In messages" section and
 * Ctrl+K). Idle below 3 characters or when `enabled` is false; otherwise debounced, with
 * the previous request aborted. Plain effect, not react-query: the navigator is rendered
 * without a QueryClient in its tests and stays presentational.
 */
export function useChatMessageSearch(query: string, enabled = true): MessageSearch {
  const term = query.trim();
  const active = enabled && term.length >= MESSAGE_SEARCH_MIN_CHARS;
  const [state, setState] = useState<{ term: string; search: MessageSearch }>({ term: '', search: IDLE });

  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      fetchChatSearch(term, ctl.signal).then(
        (results) => { if (!ctl.signal.aborted) setState({ term, search: { status: 'ready', results } }); },
        (err: unknown) => {
          if (ctl.signal.aborted) return;
          setState({ term, search: { status: 'error', message: err instanceof Error ? err.message : String(err) } });
        },
      );
    }, MESSAGE_SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [active, term]);

  if (!active) return IDLE;
  // The answer on hand is for an older query (or none yet): searching, not stale rows.
  return state.term === term ? state.search : LOADING;
}
