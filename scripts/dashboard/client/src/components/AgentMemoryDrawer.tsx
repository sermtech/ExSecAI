import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Lock, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { fetchAgentMemory } from '../lib/api';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { IconButton } from './ui/IconButton';
import MarkdownView from './markdown/MarkdownView';

/**
 * "Open memory": an agent's MEMORY.md, rendered, and the names of the files under its MEMORY/
 * folder. READ ONLY -- the agent writes its own memory (memory_write); there is no save here.
 * The same side drawer as Edit persona (full screen on a phone). The text is held in memory
 * only (`gcTime: 0`): a private agent's memory is not kept in the query cache after closing.
 */
export default function AgentMemoryDrawer({ agentName, onClose }: { agentName: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true);
  const { data, error, isLoading } = useQuery({
    queryKey: ['agent-memory', agentName],
    queryFn: () => fetchAgentMemory(agentName),
    gcTime: 0,
    staleTime: 0,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={`Memory of ${agentName}`}
      data-testid="agent-memory-drawer"
      className="fixed inset-0 z-modal flex flex-col bg-surface lg:left-auto lg:w-[28rem] lg:border-l lg:border-line lg:shadow-2xl"
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b border-line shrink-0">
        <span className="min-w-0 flex-1 truncate text-note font-semibold text-fg" title={agentName}>Memory: {agentName}</span>
        {data?.private && (
          <span className="inline-flex items-center gap-1 text-cap font-medium text-fg-2" title="This agent is private: its memory is not in the search index">
            <Lock aria-hidden="true" className="w-3.5 h-3.5" /> Private
          </span>
        )}
        <span className="text-cap text-fg-muted">Read only</span>
        <IconButton icon={X} label="Close memory" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-4">
        {isLoading && <p className="text-body text-fg-muted">Loading...</p>}
        {error && <p role="alert" className="text-body text-err">{(error as Error).message || 'Could not read the memory'}</p>}
        {data && (
          <>
            <MarkdownView>{data.memory}</MarkdownView>
            <section aria-label="Topic files" className="flex flex-col gap-1 border-t border-line pt-3">
              <h3 className="text-cap font-semibold uppercase tracking-wide text-fg-muted">Topic files (MEMORY/)</h3>
              {data.topics.length === 0
                ? <p className="text-cap text-fg-muted">None yet.</p>
                : (
                  <ul className="flex flex-col gap-0.5">
                    {data.topics.map((t) => <li key={t} className="font-mono text-cap text-fg-2 break-all">{t}</li>)}
                  </ul>
                )}
            </section>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
