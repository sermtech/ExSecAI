import { useEffect, type ReactNode } from 'react';
import { MessageCircle, Loader2 } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useIsCompact } from '../../hooks/useIsMobile';
import { useChatPanelOpen } from '../../hooks/useChatPanelOpen';
import { useChatActivity } from '../../hooks/useChatActivity';
import { useNow } from '../../hooks/useNow';
import { toggleChatPanel } from '../../lib/chat-open';
import { elapsedLabel } from './nav/nav-model';
import { chatPillHiddenOn, chatPillName, chatPillState, newRepliesWord } from './chat-pill-model';

/** The pill's lane: bottom offset 20 + up to 44 tall + 24 of air = Layout's pb-22. */
const PILL_LANE_PX = 88;

/**
 * THE DESKTOP CHAT PILL (calm redesign D10, mock chat.html): bottom right on
 * every desktop page, neutral (C1 -- the page keeps its one accent fill), state
 * as a glyph plus a word: Chat (Ctrl J), Working m:ss, N new replies. It opens
 * the panel through `toggleChatPanel`, the header button's own function, and is
 * drawn only while the panel is closed -- so the toggle can only open.
 *
 * Not drawn below lg (a phone has its Chat tab, D10), while the panel is open,
 * or where it would cover a page's own controls (`chatPillHiddenOn`). Pages keep
 * an 88px lane at the bottom of their scroll so it never covers the last row
 * (Layout's content padding).
 */
export default function ChatPill() {
  const compact = useIsCompact();
  const open = useChatPanelOpen();
  const { pathname } = useLocation();
  const { activity } = useChatActivity();
  const shown = !compact && !open && !chatPillHiddenOn(pathname);
  // The lane at the END of a page (Layout's pb-22) cannot help mid-scroll, where
  // any floating control covers what passes under it. So while the pill shows,
  // the document's scroll-padding excludes the same 88px: keyboard focus and
  // scroll-into-view never park a control under the pill (WCAG 2.4.11).
  useEffect(() => {
    if (!shown) return;
    const root = document.documentElement;
    root.style.scrollPaddingBottom = `${PILL_LANE_PX}px`;
    return () => { root.style.scrollPaddingBottom = ''; };
  }, [shown]);
  if (!shown) return null;
  const state = chatPillState(activity);
  if (state.kind === 'working' && state.startedAt !== null) {
    return <WorkingPill count={state.count} startedAt={state.startedAt} />;
  }
  return (
    <PillButton name={chatPillName(state, '')}>
      {state.kind === 'unread' ? (
        <>
          <span data-pill-dot aria-hidden="true" className="w-[7px] h-[7px] rounded-full bg-fg shrink-0" />
          {newRepliesWord(state.count)}
        </>
      ) : state.kind === 'working' ? (
        <WorkingWord />
      ) : (
        <>
          <MessageCircle className="w-4 h-4 text-fg-2" aria-hidden="true" />
          Chat
          <kbd className="font-mono text-cap leading-4 text-fg-muted border border-line rounded px-1.5 bg-surface font-normal">Ctrl J</kbd>
        </>
      )}
    </PillButton>
  );
}

/** Its own component so only a working pill ticks once a second. */
function WorkingPill({ count, startedAt }: { count: number; startedAt: number }) {
  const now = useNow(1000);
  const elapsed = elapsedLabel(startedAt, now);
  return (
    <PillButton name={chatPillName({ kind: 'working', count, startedAt }, elapsed)}>
      <WorkingWord />
      <span className="font-mono text-cap tabular-nums text-fg-muted">{elapsed}</span>
    </PillButton>
  );
}

function WorkingWord() {
  return (
    <>
      {/* The view's one moving thing (C2); still under reduced motion. */}
      <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[var(--live-text)]" aria-hidden="true" />
      <span className="text-[var(--live-text)]">Working</span>
    </>
  );
}

function PillButton({ name, children }: { name: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={toggleChatPanel}
      aria-label={name}
      title={name}
      className="fixed bottom-5 right-5 z-popover inline-flex items-center gap-2 h-10 coarse:h-11 pl-3 pr-3.5 rounded-full bg-surface border border-line-strong shadow-lg text-body font-medium text-fg whitespace-nowrap hover:bg-surface-2 transition-press active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
    >
      {children}
    </button>
  );
}
