import { useState, useCallback, useEffect, useRef, lazy, Suspense } from 'react';
import { Pencil, FileText, Save, AlertTriangle } from 'lucide-react';
import MarkdownView from './MarkdownView';
import { roundTrips } from '../../lib/markdown-source';
import { createEchoLog } from '../files/editor-echo';
import { FormattingToolbar, ROW_ONLY_CLASS } from './FormattingToolbar';
import type { ProseEditorHandle } from './ProseEditor';
import type { ActiveFormat } from '../../lib/markdown-commands';

const SimpleMonacoEditor = lazy(() => import('../files/SimpleMonacoEditor'));
const ProseEditor = lazy(() => import('./ProseEditor'));

export type MarkdownMode = 'prose' | 'source';

const MODE_STORAGE_PREFIX = 'markdown.mode.';

/**
 * How long Source (Monaco) may take to appear before the editor says it failed.
 * @monaco-editor/react fetches Monaco from cdn.jsdelivr.net, so with no route
 * to it the editor showed "Loading..." forever, and the remembered choice
 * opened the next editor stuck too (TASKS-27).
 */
const SOURCE_LOAD_TIMEOUT_MS = 15_000;

interface MarkdownEditorProps {
  content: string;
  onChange: (content: string) => void;
  /**
   * Called by the toolbar Save and Ctrl+S, and ONLY when the text is dirty.
   * Return the save's promise: resolving marks the text clean, resolving
   * `false` (a failure the caller has already shown) or rejecting leaves it
   * dirty. A void return is taken as saved at once.
   */
  onSave?: () => void | Promise<unknown>;
  /**
   * The caller's own dirty state, when it keeps one; it then decides alone.
   * Omitted, the editor works it out: dirty means the text differs from what
   * it was last given from OUTSIDE (a load, a server refresh) or last saved.
   */
  dirty?: boolean;
  /**
   * Hide the toolbar Save on a surface that already has its own Save button
   * (a modal header, a section bar). Ctrl+S still saves, gated the same way.
   */
  hideToolbarSave?: boolean;
  /** Shown in an empty prose document. */
  placeholder?: string;
  readOnly?: boolean;
  height?: number;
  className?: string;
  /** Names the buffer: Monaco takes its language and its identity from this. */
  filePath?: string;
  /**
   * Where this surface's chosen mode is remembered. Per surface on purpose --
   * choosing source for a PRD should not change how every agent persona opens.
   * Omit for a one-off that should always start in prose.
   */
  modeKey?: string;
}

function loadMode(modeKey: string | undefined): MarkdownMode {
  if (!modeKey) return 'prose';
  try {
    const stored = localStorage.getItem(MODE_STORAGE_PREFIX + modeKey);
    if (stored === 'prose' || stored === 'source') return stored;
    // 'preview' and 'split' are what this stored before prose mode existed.
    // Both meant "not the raw editor", which is now prose.
  } catch { /* private mode, quota, whatever -- the default is fine */ }
  return 'prose';
}

/**
 * THE ONE MARKDOWN EDITOR.
 *
 * Every surface that lets a user edit markdown comes through here, so they
 * cannot drift apart. Before this there were three experiences for the same
 * `.md` file depending on which door you came through: a preview/source toggle
 * on most surfaces, a hand-rolled copy of that toggle inside FilePreviewModal,
 * and a bare Monaco with NO preview at all on six ralph surfaces.
 *
 * TWO MODES. PROSE is the default: the document renders as you type into it,
 * and only the line under the caret shows its markdown. SOURCE is the raw
 * editor, kept because sometimes you want to see exactly what is there.
 *
 * PROSE IS REFUSED for a document it cannot return unchanged. The files this
 * app edits are machine-read, so a file with mixed line endings -- 161 of the
 * 4303 on this machine -- opens in source, which preserves bytes exactly, with
 * the reason on screen. See lib/markdown-source.ts and the corpus gate.
 *
 * A read-only document is simply rendered; there is nothing to switch between
 * and nothing to save.
 *
 * ONE TOOLBAR ROW above the document (2026-10-28, spec
 * docs/plans/2026-10-28-prose-editor-formatting-spec.md D2): in prose, the
 * formatting buttons on the left and Save / Prose / Source on the right; on a
 * narrow row the mode switch moves into More as "Edit as source". In source,
 * Save and the modes only -- Monaco is the raw bytes, with no formatting.
 *
 * SAVE ACTS ONLY ON A REAL CHANGE (2026-10-27). The toolbar Save and Ctrl+S
 * were always live, which is what made two P0 data losses possible: a task
 * editor still holding its text from before a run wrote "Status: Paused" back
 * over the server's "Completed" (TASKS-01), and a memory file restored as ""
 * wrote "" over the real file (LIBB-01). Text the editor did not author --
 * content arriving from the caller -- becomes the clean state; text it did
 * author is dirty until saved or typed back. The echo log is the same one the
 * two editors use to tell their own late echoes from external changes.
 */
export default function MarkdownEditor({
  content,
  onChange,
  onSave,
  dirty: dirtyProp,
  hideToolbarSave = false,
  placeholder = 'Start writing...',
  readOnly = false,
  height,
  className = '',
  filePath = 'content.md',
  modeKey,
}: MarkdownEditorProps) {
  const [chosen, setChosen] = useState<MarkdownMode>(() => loadMode(modeKey));
  const proseRef = useRef<ProseEditorHandle>(null);
  const [active, setActive] = useState<ReadonlySet<ActiveFormat>>(() => new Set());

  // Whether prose can hand this document back byte-for-byte. Not a preference.
  const proseSafe = roundTrips(content);
  const mode: MarkdownMode = proseSafe ? chosen : 'source';

  // --- dirty tracking -------------------------------------------------------
  const [echo] = useState(createEchoLog);
  const [clean, setClean] = useState(content);
  const [seen, setSeen] = useState(content);
  if (content !== seen) {
    // Adjusting state while rendering, React's documented form for "a prop
    // changed": no effect, so no frame where outside text reads as an edit.
    setSeen(content);
    if (!echo.authored(content)) setClean(content);
  }
  const isDirty = dirtyProp ?? content !== clean;

  const handleChange = useCallback((value: string) => {
    echo.remember(value);
    onChange(value);
  }, [echo, onChange]);

  const save = useCallback(() => {
    if (!onSave || !isDirty) return;
    const saved = content;
    const result = onSave();
    // `false` = the caller handled a failure: stay dirty so Save is there for
    // the retry. No catch: an unexpected rejection surfaces, and stays dirty.
    if (result instanceof Promise) void result.then(ok => { if (ok !== false) setClean(saved); });
    else setClean(saved);
  }, [onSave, isDirty, content]);

  // --- source (Monaco) load watchdog ----------------------------------------
  const [sourceStalled, setSourceStalled] = useState(false);
  const sourceMounted = useRef(false);
  const onSourceMount = useCallback(() => {
    sourceMounted.current = true;
    setSourceStalled(false);
  }, []);

  const changeMode = useCallback((next: MarkdownMode) => {
    setChosen(next);
    setSourceStalled(false);
    if (modeKey) {
      try { localStorage.setItem(MODE_STORAGE_PREFIX + modeKey, next); } catch { /* ignore */ }
    }
  }, [modeKey]);

  useEffect(() => {
    if (readOnly || mode !== 'source') return;
    sourceMounted.current = false;
    const id = setTimeout(() => { if (!sourceMounted.current) setSourceStalled(true); }, SOURCE_LOAD_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [mode, readOnly]);

  const loading = (
    <div className="h-full flex items-center justify-center text-[var(--text-muted)] text-cap">
      Loading editor...
    </div>
  );

  if (readOnly) {
    return (
      <div
        className={`glass rounded-lg overflow-hidden relative ${className}`}
        style={height !== undefined ? { height } : undefined}
      >
        <MarkdownView className="h-full overflow-auto p-4">
          {content}
        </MarkdownView>
      </div>
    );
  }

  const saveButton = onSave && !hideToolbarSave && (
    <button
      onClick={save}
      disabled={!isDirty}
      title={isDirty ? 'Save (Ctrl+S)' : 'No changes to save'}
      className="relative before:absolute before:content-[''] before:-inset-px coarse:min-h-11 active:opacity-70 flex items-center gap-1.5 px-2.5 py-1 text-mini font-medium rounded-md
                 bg-[var(--accent-primary)]/20 hover:bg-[var(--accent-primary)]/30
                 text-[var(--accent-primary)] transition-colors backdrop-blur-sm
                 disabled:opacity-40 disabled:cursor-not-allowed"
    >
      <Save className="w-3 h-3" /> Save
    </button>
  );

  const modeButton = (target: MarkdownMode, label: string, Icon: typeof Pencil) => {
    const disabled = target === 'prose' && !proseSafe;
    return (
      <button
        onClick={() => changeMode(target)}
        aria-pressed={mode === target}
        disabled={disabled}
        title={disabled ? 'This file mixes line endings, so it opens as source to stay byte-identical' : undefined}
        className={`relative before:absolute before:content-[''] before:-inset-px coarse:min-h-11 active:opacity-70 flex items-center gap-1.5 px-2.5 py-1 text-mini font-medium rounded-md
                    transition-colors backdrop-blur-sm disabled:opacity-40 disabled:cursor-not-allowed ${
          mode === target
            ? 'bg-[var(--surface-strong)] text-[var(--text-primary)]'
            : 'bg-[var(--surface-strong)] hover:bg-[var(--surface-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        }`}
      >
        <Icon className="w-3 h-3" /> {label}
      </button>
    );
  };

  return (
    <div
      className={`glass rounded-lg overflow-hidden relative flex flex-col ${className}`}
      style={height !== undefined ? { height } : undefined}
    >
      <div className="shrink-0 border-b border-line px-1.5 py-1">
        {mode === 'prose' ? (
          <FormattingToolbar
            active={active}
            onCommand={cmd => proseRef.current?.run(cmd)}
            trailing={<>
              {saveButton}
              <span data-row-only className={`flex items-center gap-1.5 ${ROW_ONLY_CLASS}`}>
                {modeButton('prose', 'Prose', FileText)}
                {modeButton('source', 'Source', Pencil)}
              </span>
            </>}
            moreExtras={[{ label: 'Edit as source', onSelect: () => changeMode('source') }]}
          />
        ) : (
          <div role="toolbar" aria-label="Editor" className="flex items-center justify-end gap-1.5">
            {saveButton}
            {modeButton('prose', 'Prose', FileText)}
            {modeButton('source', 'Source', Pencil)}
          </div>
        )}
      </div>

      {!proseSafe && (
        <div
          role="status"
          className="flex items-center gap-2 px-3 py-1.5 shrink-0 text-mini
                     border-b border-[var(--status-warning)]/30 bg-[var(--status-warning)]/10
                     text-[var(--text-secondary)]"
        >
          <AlertTriangle className="w-3 h-3 shrink-0 text-[var(--status-warning)]" />
          This file mixes line endings, so it opens as source to stay byte-identical.
        </div>
      )}

      {sourceStalled && mode === 'source' && (
        <div
          role="alert"
          className="flex items-center gap-2 px-3 py-1.5 shrink-0 text-mini border-b border-line bg-surface text-fg-2"
        >
          <AlertTriangle className="w-3 h-3 shrink-0 text-err" aria-hidden="true" />
          <span className="flex-1">
            The source editor did not load. It is fetched from cdn.jsdelivr.net, which this device cannot reach.
          </span>
          {proseSafe && (
            <button
              type="button"
              onClick={() => changeMode('prose')}
              className="shrink-0 px-2 py-0.5 coarse:min-h-11 rounded-md border border-line text-fg hover:bg-surface-2"
            >
              Use prose
            </button>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0">
        <Suspense fallback={loading}>
          {mode === 'prose' ? (
            <ProseEditor
              ref={proseRef}
              onActiveFormats={setActive}
              content={content}
              onChange={handleChange}
              onSave={save}
              identity={filePath}
              placeholder={placeholder}
            />
          ) : (
            <SimpleMonacoEditor
              content={content}
              filePath={filePath}
              onChange={handleChange}
              onSave={save}
              onMount={onSourceMount}
            />
          )}
        </Suspense>
      </div>
    </div>
  );
}
