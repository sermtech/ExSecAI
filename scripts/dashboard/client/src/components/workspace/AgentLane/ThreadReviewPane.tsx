import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import ThreadDiffView from '../ThreadDiffView';
import PersistedDiffView from '../PersistedDiffView';
import ThreadStatusLabel from '../ThreadStatusLabel';
import ThreadConversation from './ThreadConversation';
import { useThreadDiff } from '../../../hooks/useThreadDiff';
import { useFocusTrap } from '../../../hooks/useFocusTrap';
import type { useThreadCommands } from '../../../hooks/useThreads';
import type { Thread, ThreadDiffFile } from '../../../lib/types/thread';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';

/**
 * One thread's review (calm redesign 2026-10-27). On desktop it is a pane
 * BESIDE the transcript: header (title, status, files and +/-), the changed
 * files, the patch with inline comments, and the review bar with one primary
 * action. On a compact width the same content is a PUSHED SCREEN over the page,
 * with a "Thread" back button. A settled thread shows its persisted merged diff.
 *
 * It replaces the in-place expansion of AgentTaskCard, which squeezed the diff
 * into a 420px-tall box inside the composer's stack.
 *
 * Two views (CODE-03, 2026-10-27): Changes (the diff) and Conversation (the
 * thread's own prompt, replies and steering), a neutral toggle pair under the
 * header. The thread's replies used to be shown nowhere.
 */

type PaneView = 'changes' | 'conversation';

const VIEW_BTN =
  "relative inline-flex items-center h-7 px-2.5 rounded-md text-cap font-medium border " +
  "before:absolute before:content-[''] before:-inset-px coarse:min-h-11 transition-press duration-100 active:scale-[0.97]";

function ViewToggle({ view, onChange }: { view: PaneView; onChange: (v: PaneView) => void }) {
  return (
    <div className="flex items-center gap-1 mt-2" role="group" aria-label="Review view">
      {(['changes', 'conversation'] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          onClick={() => onChange(v)}
          className={`${VIEW_BTN} ${view === v ? 'bg-surface-2 text-fg border-line-strong' : 'border-transparent text-fg-2 hover:bg-surface-2 hover:text-fg'}`}
        >
          {v === 'changes' ? 'Changes' : 'Conversation'}
        </button>
      ))}
    </div>
  );
}

const TERMINAL_STATUSES = new Set(['merged', 'done', 'failed', 'stopped']);

type Commands = ReturnType<typeof useThreadCommands>;

function totals(files: ThreadDiffFile[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const f of files) {
    added += f.added ?? 0;
    removed += f.removed ?? 0;
  }
  return { added, removed };
}

export default function ThreadReviewPane({ wsId, thread, commands, compact, onClose }: {
  wsId: string;
  thread: Thread;
  commands: Commands;
  compact: boolean;
  onClose: () => void;
}) {
  const isLive = !TERMINAL_STATUSES.has(thread.status);
  const diffQuery = useThreadDiff(wsId, thread.id, isLive);
  const files = isLive ? (diffQuery.data?.files ?? []) : (thread.mergedDiff?.files ?? []);
  const sum = files.length > 0 ? totals(files) : (thread.result ?? { added: 0, removed: 0 });
  const fileCount = files.length || thread.result?.files || 0;

  const [view, setView] = useState<PaneView>('changes');
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusTrap(rootRef, compact);
  useEffect(() => {
    if (!compact) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [compact, onClose]);

  const title = thread.title || thread.id;
  const cost = thread.cost && thread.cost.turns > 0
    ? `$${thread.cost.totalUsd.toFixed(thread.cost.totalUsd < 0.1 ? 3 : 2)}, ${thread.cost.input.toLocaleString()} in / ${thread.cost.output.toLocaleString()} out over ${thread.cost.turns} turn(s)`
    : null;

  const summary = (
    <div className="text-cap text-fg-muted min-w-0">
      <span className="font-mono tabular-nums">{fileCount}</span> file{fileCount === 1 ? '' : 's'}
      {(sum.added > 0 || sum.removed > 0) && (
        <>
          {' - '}
          <span className="font-mono tabular-nums text-ok">+{sum.added}</span>{' '}
          <span className="font-mono tabular-nums text-err">-{sum.removed}</span>
        </>
      )}
      {' - '}{thread.mode === 'worktree' ? 'worktree thread' : 'local-mode thread'}
      {cost && <> - <span className="font-mono tabular-nums">{cost}</span></>}
    </div>
  );

  const body = view === 'conversation' ? (
    <ThreadConversation wsId={wsId} thread={thread} live={isLive} />
  ) : isLive ? (
    <ThreadDiffView
      wsId={wsId}
      thread={thread}
      commands={commands}
      diff={diffQuery.data}
      isError={diffQuery.isError}
      error={diffQuery.error}
      onCommentSent={() => { /* the comment is steering; nothing to refresh here */ }}
    />
  ) : (
    <div className="flex-1 min-h-0 flex flex-col">
      <PersistedDiffView diff={thread.mergedDiff ?? { base: null, files: [] }} />
      <div className="shrink-0 border-t border-line px-4 py-3 text-cap text-fg-muted">Reviewed - {thread.status}</div>
    </div>
  );

  if (compact) {
    return (
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-label="Review changes"
        className="fixed inset-x-0 bottom-0 top-[calc(3.25rem+env(safe-area-inset-top))] z-modal bg-bg flex flex-col min-h-0"
      >
        <div className="shrink-0 px-1 pt-1">
          <Button variant="ghost" icon={ChevronLeft} onClick={onClose} aria-label="Back to thread">Thread</Button>
        </div>
        <div className="shrink-0 px-4 pb-3">
          <h2 className="text-heading font-semibold text-fg">Review changes</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <ThreadStatusLabel status={thread.status} />
            {summary}
          </div>
          <div className="mt-0.5 text-cap text-fg-2 truncate" title={title}>{title}</div>
          <ViewToggle view={view} onChange={setView} />
        </div>
        <div className="flex-1 min-h-0 flex flex-col border-t border-line">{body}</div>
      </div>
    );
  }

  return (
    <aside
      aria-label="Review changes"
      className="w-[520px] max-w-[55%] shrink-0 self-stretch border-l border-line bg-surface flex flex-col min-h-0"
    >
      <div className="shrink-0 px-4 pt-3 pb-2.5 border-b border-line">
        <div className="flex items-center gap-2">
          <h2 className="text-body font-semibold text-fg">Review changes</h2>
          <ThreadStatusLabel status={thread.status} className="ml-auto" />
          <IconButton icon={X} label="Close review" size="sm" onClick={onClose} />
        </div>
        <div className="mt-0.5 text-cap text-fg-2 truncate" title={title}>{title}</div>
        {summary}
        <ViewToggle view={view} onChange={setView} />
      </div>
      {body}
    </aside>
  );
}
