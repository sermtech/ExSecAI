import { useId, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useChatVersesSetting } from '../../hooks/useSettings';
import { fetchRandomVerse } from '../../lib/api/verses';
import { TOUCH_HIT } from './touch';

/**
 * A random Bible verse under a new chat's prompt suggestions
 * (docs/plans/2026-10-29-chat-empty-state-verses.md). One fetch per mount (the
 * query key carries this instance's id), so re-renders keep the verse and the
 * next empty chat gets a new one. Decoration: while loading, when turned off,
 * or when the server could not get the chapter, it renders NOTHING -- the
 * server log has the reason. "Another verse" asks again, keeping the old verse
 * on screen until the new one arrives.
 */
export default function VerseOfTheMoment() {
  const { value } = useChatVersesSetting();
  const mount = useId();
  const [round, setRound] = useState(0);
  const enabled = value?.enabled === true;
  const books = value?.books ?? [];
  const translation = value?.translation ?? '';
  const q = useQuery({
    queryKey: ['verses', 'random', mount, round, books.join(','), translation],
    queryFn: () => fetchRandomVerse({ books, translation }),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: keepPreviousData,
  });
  if (!enabled || !q.data) return null;
  return (
    <figure className="max-w-md px-2 text-center">
      <blockquote className="text-body text-fg-2 leading-relaxed">{q.data.text}</blockquote>
      <figcaption className="mt-1 flex items-center justify-center gap-1 text-cap text-fg-muted">
        <span>{`${q.data.reference}, ${q.data.translation}`}</span>
        <button
          type="button"
          onClick={() => setRound((r) => r + 1)}
          aria-label="Another verse"
          title="Another verse"
          className={`${TOUCH_HIT} grid place-items-center rounded-md p-1 hover:text-fg-2 hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </figcaption>
    </figure>
  );
}
