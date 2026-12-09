import { Fragment, useMemo } from 'react';
import type { NavChat, NavProject } from './types';
import { EMPTY_CHAT_TITLE } from './nav-model';
import { MESSAGE_SEARCH_MIN_CHARS, queryWords, type ChatSearchResult } from '../../../lib/api/chat-search';
import { useChatMessageSearch } from '../../../hooks/useChatMessageSearch';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` with every occurrence of a query word wrapped in <mark>. */
export function HighlightedSnippet({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return <>{text}</>;
  // One capture group, so split() keeps the matches at the odd indexes.
  const parts = text.split(new RegExp(`(${words.map(escapeRegExp).join('|')})`, 'i'));
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i % 2 === 1 ? <mark className="bg-accent/20 text-fg rounded-sm px-px">{part}</mark> : part}
        </Fragment>
      ))}
    </>
  );
}

export interface MessageSearchResultsProps {
  query: string;
  projects: NavProject[];
  selectedChatKey?: string;
  onSelectChat: (chat: NavChat) => void;
}

const ROW = "w-full text-left grid gap-0.5 rounded-md px-3.5 py-1.5 coarse:min-h-11 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]";

/**
 * The navigator's "In messages" section: full-text hits below the instant title filter.
 * Shown from 3 characters; a hit opens through the navigator's own select path, mapped
 * from the chatKey to the NavChat the navigator already holds.
 */
export default function MessageSearchResults({ query, projects, selectedChatKey, onSelectChat }: MessageSearchResultsProps) {
  const search = useChatMessageSearch(query);
  const chatsByKey = useMemo(() => new Map(projects.flatMap((p) => p.chats).map((c) => [c.key, c])), [projects]);
  if (query.trim().length < MESSAGE_SEARCH_MIN_CHARS) return null;
  const words = queryWords(query);

  return (
    <section aria-label="Messages matching the search" className="mt-2">
      <h3 className="px-3.5 py-1 text-cap font-medium text-fg-muted">In messages</h3>
      {search.status === 'error' && (
        <p role="alert" className="px-3.5 py-1 text-cap text-err">Message search failed: {search.message}</p>
      )}
      {(search.status === 'loading' || search.status === 'idle') && (
        <p role="status" className="px-3.5 py-1 text-cap text-fg-muted">Searching messages...</p>
      )}
      {search.status === 'ready' && search.results.length === 0 && (
        <p className="px-3.5 py-1 text-cap text-fg-muted">No messages match &quot;{query.trim()}&quot;</p>
      )}
      {search.status === 'ready' && search.results.map((r: ChatSearchResult) => {
        const navChat = chatsByKey.get(r.chatKey);
        const title = navChat?.title ?? r.title ?? EMPTY_CHAT_TITLE;
        const body = (
          <>
            <span className="flex items-center gap-1.5 min-w-0 text-body">
              <span className="text-mini text-fg-muted truncate shrink-0 max-w-[40%]">{r.projectName}</span>
              <span className="truncate text-fg-2">{title}</span>
              {r.archived && <span className="shrink-0 text-mini text-fg-muted">archived</span>}
              {!navChat && <span className="shrink-0 text-mini text-fg-muted">not in the list</span>}
            </span>
            <span className="text-mini text-fg-muted line-clamp-2">
              <HighlightedSnippet text={r.snippet} words={words} />
            </span>
          </>
        );
        return navChat ? (
          <button
            key={r.chatKey}
            type="button"
            data-chat-key={r.chatKey}
            aria-current={selectedChatKey === r.chatKey ? 'true' : undefined}
            onClick={() => onSelectChat(navChat)}
            className={`${ROW} ${selectedChatKey === r.chatKey ? 'bg-surface-2' : 'hover:bg-surface-2'}`}
          >
            {body}
          </button>
        ) : (
          <button key={r.chatKey} type="button" disabled className={`${ROW} opacity-60 cursor-not-allowed`}>
            {body}
          </button>
        );
      })}
    </section>
  );
}
