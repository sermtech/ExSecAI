import { Plus } from 'lucide-react';
import type { PatchLine } from './diff-line-numbers';

/**
 * One rendered line of a unified diff, shared by every diff view (the thread
 * review, the settled-thread view and the live Changes panel) so the diff
 * styling lives in exactly one place. Calm redesign (2026-10-27): a muted
 * line-number gutter, a sign column, and add/remove rows tinted with the
 * status tokens at 10%.
 *
 * `onComment` turns on inline comments (C-225). A mouse gets the "+" on row
 * hover or keyboard focus; a finger TAPS THE LINE, because a hover-only "+" is
 * unreachable on touch. The tap is honoured only on a coarse pointer so a
 * desktop click or double-click keeps selecting code text.
 */
export interface DiffLineProps {
  /** One parsed patch line (diff-line-numbers.ts#parsePatch): its kind and gutter number. */
  line: PatchLine;
  onComment?: () => void;
}

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;
}

export default function DiffLine({ line, onComment }: DiffLineProps) {
  const { text, kind, num } = line;
  const gutter = (
    <span className="w-11 shrink-0 pr-2.5 text-right text-fg-muted select-none tabular-nums">{num ?? ''}</span>
  );

  if (kind === 'hunk') {
    return (
      <div data-diff-line className="flex text-info bg-surface-2">
        {gutter}
        <span className="whitespace-pre overflow-hidden pl-3.5 pr-3">{text}</span>
      </div>
    );
  }
  if (kind === 'header' || kind === 'note') {
    return (
      <div data-diff-line className="px-3.5 text-fg-muted whitespace-pre overflow-hidden">
        {text}
      </div>
    );
  }

  const bg = kind === 'add' ? 'bg-ok/10' : kind === 'del' ? 'bg-err/10' : '';
  const signColor = kind === 'add' ? 'text-ok' : kind === 'del' ? 'text-err' : 'text-fg-muted';
  const codeColor = kind === 'ctx' ? 'text-fg-2' : 'text-fg';
  const sign = kind === 'add' ? '+' : kind === 'del' ? '-' : '';

  const tap = onComment
    ? () => {
      if (!isCoarsePointer()) return;
      onComment();
    }
    : undefined;

  return (
    <div data-diff-line onClick={tap} className={`group relative flex items-stretch ${bg} ${onComment ? 'fine:hover:bg-surface-2' : ''}`}>
      {onComment && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onComment(); }}
          title="Comment on this line"
          aria-label="Add comment on this line"
          className="absolute left-1 top-0.5 z-sticky grid place-items-center w-4 h-4 rounded bg-fg text-bg opacity-0 fine:group-hover:opacity-100 focus-visible:opacity-100 coarse:hidden before:absolute before:content-[''] before:-inset-1 transition-opacity active:opacity-70"
        >
          <Plus className="w-3 h-3" aria-hidden />
        </button>
      )}
      {gutter}
      <span className={`w-3.5 shrink-0 text-center select-none ${signColor}`}>{sign}</span>
      {/* The first column is the patch's sign (or the context space); the rest is code. */}
      <span className={`flex-1 whitespace-pre overflow-hidden pr-3 ${codeColor}`}>{text.slice(1)}</span>
    </div>
  );
}
