import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import type { DiffCommentSide, ThreadDiffFile } from '../../lib/types/thread';
import DiffLine from './DiffLine';
import DiffFileStat from './DiffFileStat';
import { parsePatch } from './diff-line-numbers';
import { noPatchNote } from '../../lib/diff-file';
import { Button } from '../ui/Button';
import { Textarea } from '../ui/Field';
import { Icon } from '../ui/Icon';

/**
 * The files-then-patch body of a thread review (calm redesign 2026-10-27),
 * shared by ThreadDiffView (live thread, with inline comments and the review
 * bar) and PersistedDiffView (a settled thread's captured diff, read-only).
 * Before it the two each carried their own copy of the file list and the patch
 * pane.
 *
 * Stacked, as in the approved prototype's review pane: the changed files (path
 * in mono, +/- on the right), then the selected file's header with "Open in
 * editor", then its unified diff with a line-number gutter. A long file list
 * shows its first rows and a "N more files" row, so the diff stays on screen.
 */
export interface DiffReviewComments {
  pending: boolean;
  /**
   * `line` is the FILE line number the gutter shows (new side for an added or
   * context line, old side for a removed one) -- what the agent receives as
   * `path:line`. It used to be the index in the patch text, which pointed the
   * agent at hello.txt:6 for a comment on line 1 (CODE-02). `side` names which
   * file that number counts in: 'old' for a removed line, 'new' otherwise.
   */
  onSubmit: (path: string, line: number, side: DiffCommentSide, body: string, done: () => void) => void;
  /** Fires when a comment box opens or closes, so a host can clear room for it. */
  onOpenChange?: (open: boolean) => void;
  /** Named in the comment box ("sent to <agent> as steering"). */
  agent?: string | null;
}

interface DiffReviewProps {
  files: ThreadDiffFile[];
  onOpenInEditor?: (path: string) => void;
  comments?: DiffReviewComments;
}

const COLLAPSE_OVER = 7;
const COLLAPSED_ROWS = 5;

/** Inline comment box rendered under a diff line. */
function InlineCommentBox({
  label, onSubmit, onCancel, pending,
}: {
  label: string; onSubmit: (body: string) => void; onCancel: () => void; pending: boolean;
}) {
  const [body, setBody] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  // On a phone the keyboard and the review bar leave little room: bring the
  // box's own buttons into view when it opens.
  useEffect(() => { boxRef.current?.scrollIntoView?.({ block: 'nearest' }); }, []);
  return (
    <div ref={boxRef} className="mx-3 my-1.5 ml-14 coarse:ml-3 p-3 rounded-md border border-line-strong bg-surface-2 font-sans whitespace-normal">
      <div className="text-cap text-fg-muted mb-2">{label}</div>
      <Textarea
        autoFocus
        rows={2}
        value={body}
        onChange={e => setBody(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}
        aria-label="Comment on this line"
        placeholder="Write a comment"
        className="w-full resize-none"
      />
      <div className="flex justify-end gap-2 mt-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || !body.trim()}
          onClick={() => onSubmit(body.trim())}
        >
          Send to agent
        </Button>
      </div>
    </div>
  );
}

export default function DiffReview({ files, onOpenInEditor, comments }: DiffReviewProps) {
  // chosenPath is the user's explicit pick (null = none yet). The effective
  // selection is derived: chosen-if-still-present, else the first file.
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  // commentLine = the patch-text row a comment box is open under (or null).
  const [commentLine, setCommentLineState] = useState<number | null>(null);
  const onOpenChange = comments?.onOpenChange;
  const setCommentLine = (row: number | null) => {
    setCommentLineState(row);
    onOpenChange?.(row !== null);
  };
  const [showAll, setShowAll] = useState(false);

  const selectedFile =
    (chosenPath && files.find(f => f.path === chosenPath)) || files[0] || null;

  function selectFile(path: string) {
    setChosenPath(path);
    setCommentLine(null); // close any open comment box when switching files
  }

  const collapsible = files.length > COLLAPSE_OVER;
  const shown = collapsible && !showAll
    ? files.slice(0, COLLAPSED_ROWS)
    : files;
  // Keep the selected file visible even when it is past the collapsed rows.
  const visibleFiles = selectedFile && !shown.includes(selectedFile) ? [...shown, selectedFile] : shown;
  const hiddenCount = files.length - visibleFiles.length;

  const patchLines = selectedFile && selectedFile.patch ? parsePatch(selectedFile.patch) : [];
  const steering = comments?.agent ? `sent to ${comments.agent} as steering` : 'sent to the agent as steering';

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className={`shrink-0 px-2 py-1.5 border-b border-line overflow-y-auto ${showAll ? 'max-h-[45%]' : ''}`}>
        {visibleFiles.map(f => {
          const selected = selectedFile?.path === f.path;
          return (
            <button
              key={f.path}
              type="button"
              onClick={() => selectFile(f.path)}
              aria-current={selected || undefined}
              title={f.path}
              className={`w-full flex items-center gap-2 h-[30px] coarse:min-h-11 px-2.5 rounded-md text-left transition-colors ${
                selected ? 'bg-surface-2' : 'hover:bg-surface-2'
              }`}
            >
              <span className="flex-1 min-w-0 truncate font-mono text-cap text-fg">{f.path}</span>
              <DiffFileStat file={f} />
            </button>
          );
        })}
        {collapsible && (hiddenCount > 0 || showAll) && (
          <button
            type="button"
            onClick={() => setShowAll(v => !v)}
            aria-expanded={showAll}
            className="w-full flex items-center justify-between gap-2 h-[30px] coarse:min-h-11 px-2.5 rounded-md text-left text-cap text-fg-muted hover:bg-surface-2 hover:text-fg-2 transition-colors"
          >
            {showAll ? 'Show fewer files' : `${hiddenCount} more file${hiddenCount === 1 ? '' : 's'}`}
            <Icon icon={ChevronDown} size="xs" className={showAll ? 'rotate-180' : ''} />
          </button>
        )}
      </div>

      {selectedFile && (
        <div className="shrink-0 flex items-center justify-between gap-2 min-h-10 px-4 border-b border-line">
          <span className="min-w-0 truncate font-mono text-cap font-semibold text-fg" title={selectedFile.path}>{selectedFile.path}</span>
          <span className="shrink-0 flex items-center gap-2">
            {comments && <span className="fine:hidden text-cap text-fg-muted">Tap a line to comment</span>}
            {onOpenInEditor && (
              // The editor opens on the PC that runs the dashboard. With a
              // finger that is usually not the screen in hand, so say so (CODE-26).
              <Button
                variant="ghost"
                size="sm"
                icon={ExternalLink}
                title="Open in the editor on the PC running the dashboard"
                onClick={() => onOpenInEditor(selectedFile.path)}
              >
                <span className="coarse:hidden">Open in editor</span>
                <span className="fine:hidden">Open on PC</span>
              </Button>
            )}
          </span>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto font-mono text-cap leading-5 py-1 pb-2">
        {selectedFile && !selectedFile.patch ? (
          <div className="px-4 py-3 text-cap text-fg-muted font-sans">
            {noPatchNote(selectedFile)}
          </div>
        ) : (
          patchLines.map((line, i) => {
            // Only a numbered line (added, removed, context) has a file line to
            // point the agent at; headers, hunks and notes take no comment.
            const fileLine = line.num;
            return (
              <div key={i}>
                <DiffLine
                  line={line}
                  onComment={comments && fileLine !== null ? () => setCommentLine(i) : undefined}
                />
                {comments && selectedFile && fileLine !== null && commentLine === i && (
                  <InlineCommentBox
                    label={`Comment on line ${fileLine} - ${steering}`}
                    pending={comments.pending}
                    onSubmit={(body) => comments.onSubmit(
                      selectedFile.path, fileLine, line.kind === 'del' ? 'old' : 'new', body, () => setCommentLine(null),
                    )}
                    onCancel={() => setCommentLine(null)}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
