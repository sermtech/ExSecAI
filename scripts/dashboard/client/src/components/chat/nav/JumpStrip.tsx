import { ArrowDown } from 'lucide-react';
import type { AttentionCounts } from './nav-model';
import { StateGlyph, type AttentionState } from './StateGlyph';

/** What a jump asks for: the next row of one state, or of any state that needs you. */
export type JumpKind = AttentionState | 'any';

const ORDER: AttentionState[] = ['unread', 'running', 'error'];

/**
 * The navigator's jump strip (docs/plans/2026-11-06-chat-nav-findability.md AC8): it
 * sits between the filters and the list, OUTSIDE the scroll, so it is on screen however
 * far the list is scrolled. One button per state that needs you -- glyph, count, word --
 * each jumping to the next such row in its project; Next takes any of them. Below 250px
 * of pane the words go screen-reader-only (they stay the accessible name). The running
 * ring here is the view's ONE moving thing (C2); rows never spin.
 */
export default function JumpStrip({ counts, onJump }: { counts: AttentionCounts; onJump: (kind: JumpKind) => void }) {
  const shown = ORDER.filter((k) => counts[k] > 0);
  return (
    <div role="toolbar" aria-label="Chats that need you" className="@container flex items-center gap-0.5 min-h-8 px-2 border-y border-line">
      {shown.length === 0 ? (
        <span className="px-1 text-cap text-fg-muted">Nothing needs you</span>
      ) : (
        <>
          {shown.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => onJump(k)}
              aria-label={`${counts[k]} ${k}`}
              title={`Jump to the next ${k} chat`}
              className="touch-compact relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-1 h-6 px-1.5 rounded-md text-cap text-fg-2 whitespace-nowrap hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
            >
              <StateGlyph state={k} spin={k === 'running'} />
              <b className="font-mono tabular-nums font-semibold text-fg">{counts[k]}</b>
              <span className="@max-[250px]:sr-only">{k}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => onJump('any')}
            aria-label="Next chat that needs you"
            aria-keyshortcuts="Alt+Shift+ArrowDown"
            title="Next chat that needs you (Alt+Shift+Down)"
            className="touch-compact relative before:absolute before:content-[''] before:-inset-px ml-auto grid place-items-center w-6 h-6 rounded-md border border-line-strong text-fg hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
