import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, CornerDownLeft, Clock, X } from 'lucide-react';
import { iconForName } from '../../../lib/file-types';
import { useFocusTrap } from '../../../hooks/useFocusTrap';
import { IconButton } from '../../ui/IconButton';
import { useWorkspaceFileList, type WorkspaceFileEntry } from '../../../hooks/useWorkspaceFileList';

/**
 * Cmd/Ctrl+P fuzzy file finder of the workspace explorer (WorkspaceExplorer,
 * shared by the Agent and Terminal surfaces).
 * A centered command-palette that fuzzy-matches the workspace file list and
 * opens the chosen file in the editor modal. The file list is lazy (only
 * crawled while the palette is open). Recent picks persist per workspace.
 */

/** Subsequence fuzzy match: returns matched indices + a score, or null. Earlier
 *  and consecutive matches (and basename matches) score higher. */
function fuzzy(text: string, q: string): { score: number; idx: number[] } | null {
  if (!q) return { score: 0, idx: [] };
  const t = text.toLowerCase();
  const query = q.toLowerCase();
  const idx: number[] = [];
  let ti = 0;
  let score = 0;
  let prev = -2;
  for (let qi = 0; qi < query.length; qi++) {
    const c = query[qi];
    let found = -1;
    for (let k = ti; k < t.length; k++) {
      if (t[k] === c) { found = k; break; }
    }
    if (found === -1) return null;
    idx.push(found);
    if (found === prev + 1) score += 6; else score += 1; // reward consecutive
    if (found < 12) score += 2;                           // reward early
    prev = found;
    ti = found + 1;
  }
  // Reward matches landing in the basename (after the last slash).
  const slash = text.lastIndexOf('/');
  if (idx[0] > slash) score += 8;
  return { score, idx };
}

function recentKey(wsId: string) { return `agent.recentFiles.${wsId}`; }
function loadRecent(wsId: string): string[] {
  try {
    const raw = localStorage.getItem(recentKey(wsId));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 8) : [];
  } catch { return []; }
}

interface WorkspaceFilePaletteProps {
  workspaceId: string;
  /** Mounted == open: the parent conditionally renders this. */
  onClose: () => void;
  onPick: (path: string) => void;
}

export default function WorkspaceFilePalette({ workspaceId, onClose, onPick }: WorkspaceFilePaletteProps) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  // Loaded once on mount (the component is remounted fresh each time it opens).
  const [recent] = useState<string[]>(() => loadRecent(workspaceId));
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const files = useWorkspaceFileList(workspaceId, true);

  // The search field keeps the caret: the deferred focus below fires long after
  // this trap's initial focus, so the trap only adds the wrap and the give-back.
  useFocusTrap(dialogRef);

  // Focus the input on open (DOM side-effect only).
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, []);

  const results = useMemo(() => {
    if (!query.trim()) {
      // No query: recent files first (in order), then the rest.
      const recentSet = new Set(recent);
      const byPath = new Map(files.map((f) => [f.path, f]));
      const head = recent
        .map((p) => byPath.get(p))
        .filter((f): f is WorkspaceFileEntry => !!f);
      const tail = files.filter((f) => !recentSet.has(f.path)).slice(0, 40);
      return [...head, ...tail].slice(0, 50).map((f) => ({ file: f, idx: [] as number[], recent: recentSet.has(f.path) }));
    }
    const scored: { file: WorkspaceFileEntry; idx: number[]; score: number }[] = [];
    for (const f of files) {
      const m = fuzzy(f.path, query.trim());
      if (m) scored.push({ file: f, idx: m.idx, score: m.score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 50).map((s) => ({ file: s.file, idx: s.idx, recent: false }));
  }, [query, files, recent]);

  // Keep the highlighted row scrolled into view (DOM side-effect only).
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${highlight}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  const pick = useCallback((path: string) => {
    try {
      const next = [path, ...loadRecent(workspaceId).filter((p) => p !== path)].slice(0, 8);
      localStorage.setItem(recentKey(workspaceId), JSON.stringify(next));
    } catch { /* ignore */ }
    onPick(path);
    onClose();
  }, [workspaceId, onPick, onClose]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(h + 1, results.length - 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      const r = results[highlight];
      if (r) pick(r.file.path);
    }
  }, [results, highlight, pick, onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-start justify-center pt-[12vh] px-4 bg-scrim"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search workspace files"
        className="w-[min(640px,94vw)] rounded-xl border border-line-strong bg-surface shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search row */}
        <div className="flex items-center gap-2.5 pl-4 pr-2 h-13 coarse:h-14 border-b border-line">
          <Search className="w-4 h-4 shrink-0 text-fg-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setHighlight(0); }}
            onKeyDown={onKeyDown}
            placeholder="Search files..."
            aria-label="Search files"
            className="flex-1 min-w-0 bg-transparent outline-none text-note coarse:text-lead text-fg placeholder:text-fg-muted"
          />
          <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-2">
          {files.length === 0 && (
            <div className="px-4 py-6 text-center text-cap text-fg-muted">Indexing workspace files...</div>
          )}
          {files.length > 0 && results.length === 0 && (
            <div className="px-4 py-6 text-center text-cap text-fg-muted">No files match &ldquo;{query}&rdquo;</div>
          )}
          {!query.trim() && results.some((r) => r.recent) && (
            <div className="px-2.5 pt-1.5 pb-1 text-cap text-fg-muted">Recent</div>
          )}
          {results.map((r, i) => {
            const Icon = iconForName(r.file.name);
            const active = i === highlight;
            return (
              <button
                key={r.file.path}
                type="button"
                data-row={i}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(r.file.path)}
                className={`group w-full flex items-center gap-2.5 min-h-9 coarse:min-h-11 px-2.5 py-1 rounded-lg text-left transition-transform duration-100 active:scale-[0.97] ${active ? 'bg-surface-2' : 'hover:bg-surface-2'}`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-fg-2' : 'text-fg-muted'}`} />
                <span className="min-w-0 flex-1 flex flex-col leading-tight">
                  <span className="text-body text-fg truncate">
                    <Highlighted text={r.file.name} base={r.file.path.length - r.file.name.length} idx={r.idx} />
                  </span>
                  {r.file.path !== r.file.name && (
                    <span className="text-mini font-mono text-fg-muted truncate">{r.file.path}</span>
                  )}
                </span>
                {r.recent && !query.trim() && <Clock className="w-3 h-3 shrink-0 text-fg-muted" />}
                {active && <CornerDownLeft className="w-3.5 h-3.5 shrink-0 text-fg-muted" />}
              </button>
            );
          })}
        </div>

        {/* Footer hint */}
        <div className="h-8 flex items-center gap-3 px-4 border-t border-line text-mini text-fg-muted coarse:hidden">
          <span><Kbd>up</Kbd><Kbd>down</Kbd> navigate</span>
          <span><Kbd>enter</Kbd> open</span>
          <span><Kbd>esc</Kbd> close</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Render the basename with fuzzy-matched chars emphasized in the accent color.
 *  `base` is the index offset of the basename within the full path. */
function Highlighted({ text, base, idx }: { text: string; base: number; idx: number[] }) {
  if (idx.length === 0) return <>{text}</>;
  const local = new Set(idx.map((i) => i - base).filter((i) => i >= 0 && i < text.length));
  if (local.size === 0) return <>{text}</>;
  return (
    <>
      {text.split('').map((ch, i) =>
        local.has(i)
          ? <mark key={i} className="bg-transparent text-fg font-semibold underline decoration-fg-muted underline-offset-2">{ch}</mark>
          : <span key={i}>{ch}</span>,
      )}
    </>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex items-center px-1 mx-0.5 rounded border border-line bg-surface-2 text-micro font-mono text-fg-muted">
      {children}
    </kbd>
  );
}
