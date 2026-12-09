import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import MarkdownView from './markdown/MarkdownView';
import { X, ChevronRight, ChevronLeft, FileText, Loader2, History } from 'lucide-react';
import { getPromptRuns, getPromptRunFile } from '../lib/api/prompts';
import RevealButton from './RevealButton';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useIsMobile } from '../hooks/useIsMobile';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Icon } from './ui/Icon';
import type { Prompt } from '../lib/types';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

interface SelectedFile {
  date: string;
  name: string;
}

interface PromptRunsDrawerProps {
  prompt: Prompt;
  open: boolean;
  onClose: () => void;
}

export default function PromptRunsDrawer({ prompt, open, onClose }: PromptRunsDrawerProps) {
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<SelectedFile | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  // A phone shows ONE pane at a time: the run list, or the picked file. Split
  // in two, half the screen was an empty "Select a file" pane and the list
  // fit six rows (LIBA-22).
  const isMobile = useIsMobile();
  const showList = !isMobile || !selected;
  const showPreview = !isMobile || !!selected;

  const runsQuery = useQuery({
    queryKey: ['promptRuns', prompt.id],
    queryFn: () => getPromptRuns(prompt.id),
    enabled: open,
    staleTime: 30000,
  });

  const fileQuery = useQuery({
    queryKey: ['promptRunFile', prompt.id, selected?.date, selected?.name],
    queryFn: () => getPromptRunFile(prompt.id, selected!.date, selected!.name),
    enabled: open && !!selected,
    staleTime: 60000,
  });

  const runs = runsQuery.data;

  const toggleDate = (date: string) => {
    setExpandedDates((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };

  const runCount = runs?.length ?? 0;
  const isMarkdown = !!selected && selected.name.toLowerCase().endsWith('.md');

  // A modal slide-over: the scrim below covers the page while it is open.
  useFocusTrap(drawerRef, open);

  // Escape closes, matching the scrim. This drawer only reads run artifacts.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // On document.body: an ancestor with a transform or `container-type` is the
  // containing block of `fixed` descendants, and the scrim measured 884px in a
  // 900px viewport, leaving the page's bottom strip clickable (LIBA-07).
  return createPortal(
    <>
      {open && (
        <button
          type="button"
          aria-label="Close prompt runs"
          className="fixed inset-0 z-overlay bg-scrim"
          onClick={onClose}
        />
      )}
      {/* Full height, over the shell header: it is modal, and a phone header's
          height is not this component's to guess. Full width below 520px. */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal={open || undefined}
        aria-labelledby="prompt-runs-drawer-title"
        className={`fixed inset-y-0 right-0 w-[520px] max-w-full z-modal bg-surface border-l border-line shadow-2xl flex flex-col pt-[env(safe-area-inset-top)] transition-transform duration-200 ${open ? 'translate-x-0' : 'translate-x-full'}`}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line shrink-0">
          <div className="min-w-0">
            <div id="prompt-runs-drawer-title" className="text-note font-semibold text-fg truncate">{prompt.title}</div>
            <div className="text-cap text-fg-muted">
              {runsQuery.isLoading ? 'Loading runs...' : <><span className="font-mono tabular-nums">{runCount}</span> run{runCount === 1 ? '' : 's'}</>}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {/* No runs means no output folder: Explorer only said "That folder
                does not exist on disk" (LIBA-23). */}
            {runCount > 0 && (
              <RevealButton
                outputs={{ kind: 'prompt', name: prompt.id }}
                title="Open this prompt's output folder in Windows Explorer"
              />
            )}
            <IconButton icon={X} label="Close" onClick={onClose} />
          </div>
        </div>

        {/* Body: run list (top) + file preview (bottom); one at a time on a phone. */}
        <div className="flex-1 min-h-0 flex flex-col">
          {showList && (
          <div className={isMobile ? 'flex-1 min-h-0 overflow-y-auto' : 'max-h-[45%] overflow-y-auto border-b border-line shrink-0'}>
            {runsQuery.isError ? (
              <div role="alert" className="p-4 text-body text-err">{(runsQuery.error as Error).message}</div>
            ) : runsQuery.isLoading ? (
              <div className="flex items-center justify-center h-24 text-fg-muted">
                <Icon icon={Loader2} size="sm" className="animate-spin" label="Loading runs" />
              </div>
            ) : !runs || runs.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
                <Icon icon={History} size="lg" className="text-fg-muted" />
                <p className="text-body text-fg-2">
                  No recorded runs. Scheduled prompts write their output here each run.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {runs.map((run) => {
                  const expanded = expandedDates.has(run.date);
                  return (
                    <li key={run.date}>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleDate(run.date)}
                        className="flex w-full items-center gap-2 px-3 min-h-9 coarse:min-h-11 text-left hover:bg-surface-2 transition-colors"
                      >
                        <Icon icon={ChevronRight} size="xs" className={`text-fg-muted transition-transform ${expanded ? 'rotate-90' : ''}`} />
                        <span className="font-mono tabular-nums text-body text-fg">{run.date}</span>
                        <span className="ml-auto text-cap text-fg-muted">
                          <span className="font-mono tabular-nums">{run.files.length}</span> file{run.files.length === 1 ? '' : 's'}
                        </span>
                      </button>
                      {expanded && (
                        <div className="pb-1">
                          {run.files.map((f) => {
                            const active = selected?.date === run.date && selected?.name === f.name;
                            return (
                              <button
                                type="button"
                                key={f.name}
                                aria-pressed={active}
                                onClick={() => setSelected({ date: run.date, name: f.name })}
                                className={`flex w-full items-center gap-2 pl-8 pr-3 min-h-8 coarse:min-h-11 text-left transition-colors ${active ? 'bg-surface-2 text-fg' : 'text-fg-2 hover:bg-surface-2'}`}
                              >
                                <Icon icon={FileText} size="xs" className="shrink-0 text-fg-muted" />
                                <span className="text-cap truncate flex-1 min-w-0" title={f.name}>{f.name}</span>
                                <span className="font-mono tabular-nums text-cap text-fg-muted shrink-0">{formatBytes(f.size)}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          )}

          {/* File preview */}
          {showPreview && (
          <div className="flex-1 min-h-0 overflow-y-auto">
            {isMobile && selected && (
              <div className="flex items-center gap-2 px-2 py-1 border-b border-line">
                <Button variant="ghost" size="sm" icon={ChevronLeft} onClick={() => setSelected(null)}>
                  Back to runs
                </Button>
                <span className="min-w-0 truncate text-cap text-fg-muted" title={selected.name}>{selected.name}</span>
              </div>
            )}
            {!selected ? (
              <div className="flex items-center justify-center h-full px-4 text-center text-body text-fg-muted">
                Select a file to preview its content.
              </div>
            ) : fileQuery.isLoading ? (
              <div className="flex items-center justify-center h-24 text-fg-muted">
                <Icon icon={Loader2} size="sm" className="animate-spin" label="Loading file" />
              </div>
            ) : fileQuery.isError ? (
              <div role="alert" className="p-4 text-body text-err">{(fileQuery.error as Error).message}</div>
            ) : fileQuery.data !== undefined && isMarkdown ? (
              <MarkdownView className="p-3 text-body">{fileQuery.data}</MarkdownView>
            ) : fileQuery.data !== undefined ? (
              <pre className="p-3 text-cap font-mono text-fg-2 whitespace-pre-wrap break-words">
                {fileQuery.data}
              </pre>
            ) : null}
          </div>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
