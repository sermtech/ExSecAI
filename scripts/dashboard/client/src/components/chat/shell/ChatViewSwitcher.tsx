import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react';
import { useVoiceConfig } from '../../../hooks/useVoiceConfig';
import { useChatView } from '../../../hooks/useChatView';
import {
  buildChatViews,
  nextChatView,
  prevChatView,
  isSameChatView,
  chatViewKey,
  type ChatView,
} from '../../../lib/chatViewModel';

/**
 * The chat header's view switcher: arrows walking the ring
 * [main chat, ...roster in roster order], one dot per entry.
 *
 * Rendered through the header's `headerExtras` slot by BOTH the main chat and
 * the agent view, so the ring is walkable from either side. All movement goes
 * through `chatViewModel` -- the same rule a spoken address uses -- so the
 * arrows and voice can never disagree about what "next" means.
 *
 * IN SINGLE MODE IT RENDERS NOTHING. The chat-surface-model rule: a control
 * whose capability is false is absent, never disabled -- and a one-view ring
 * has nothing to cycle. This is also what keeps criterion 1 (absence of
 * routing is today's behavior) true for the header.
 *
 * Switching the view changes NOTHING but the view. In multi mode there is no
 * persistent voice target -- every turn names its own agent -- so there is
 * nothing here for a switch to steer, by construction.
 *
 * TWO FORMS, chosen by the caller via the header's showCollapsed:
 *  - `ChatViewSwitcher` -- the inline arrows + dots + label, for WIDE headers
 *    only (headerExtras when !showCollapsed), and only up to
 *    INLINE_SWITCHER_MAX_VIEWS stops.
 *  - `ChatViewSwitcherMenu` -- rows at the top of the kebab overflow menu. It
 *    is the form that always fits, so it is where the ring lives whenever the
 *    inline form declines. See its comment for why the inline form must never
 *    render in a collapsed header.
 */

/**
 * How many stops the INLINE form will draw before it declines entirely.
 *
 * The inline form's width is proportional to the roster, and it sits in a
 * fixed-width clipped row -- so without a ceiling its width is set by the
 * user's data, which is not a width any layout can be designed against.
 * Measured 2026-09-18 against the owner's live config: 38 rostered agents drew
 * 39 dots at ~18px each, making the switcher 785px inside a 774px action group.
 * It overflowed the group's START edge (x = -212) and was clipped unreachable,
 * taking the voice, settings and chime buttons with it. Because the overflow
 * was off the start edge, `scrollWidth === clientWidth` and nothing detected it.
 *
 * Six is where a dot strip stops earning its place rather than a width budget:
 * past a handful, identical dots no longer say which stop is current, and the
 * menu form -- which names every view and scrolls -- is the better control at
 * that size regardless of how much room the header has.
 */
export const INLINE_SWITCHER_MAX_VIEWS = 6;

/** The shared model behind both forms; null-signalled via views.length <= 1. */
function useSwitcherModel() {
  const { routing } = useVoiceConfig();
  const { view, setView, workingKeys, unreadKeys } = useChatView();

  const views = useMemo(() => buildChatViews(routing), [routing]);

  const labelOf = (v: ChatView): string => {
    if (v.kind === 'main') return 'Chat';
    // The CALL PHRASE, not the workspace name: it is the word the user speaks,
    // so it is the word the switcher should answer with.
    const entry = (routing?.agents ?? []).find((a) => a.workspaceId === v.workspaceId);
    return entry?.phrase ?? v.workspaceId;
  };

  const badgeOf = (v: ChatView): 'working' | 'unread' | null => {
    const key = chatViewKey(v);
    if (workingKeys.has(key)) return 'working';
    if (unreadKeys.has(key)) return 'unread';
    return null;
  };

  return { views, view, setView, labelOf, badgeOf };
}

const badgeDotCls = (badge: 'working' | 'unread' | null, current: boolean): string =>
  badge === 'working'
    ? 'bg-accent animate-pulse'
    : badge === 'unread'
    ? 'bg-warn'
    : current
    ? 'bg-fg'
    : 'bg-fg-muted';

export default function ChatViewSwitcher() {
  const { views, view, setView, labelOf, badgeOf } = useSwitcherModel();

  if (views.length <= 1) return null;
  // Past the ceiling the ring rides the kebab menu instead. Returning null
  // rather than a scroller is deliberate: an inner scroller does NOT rescue
  // content from the header's own overflow-hidden, and the header's kebab is
  // rendered at every width, so there is always somewhere for the ring to be.
  if (views.length > INLINE_SWITCHER_MAX_VIEWS) return null;

  const arrowCls =
    'touch-compact p-1 flex items-center justify-center rounded text-fg-2 hover:text-fg transition-press duration-100 active:scale-[0.97]';

  return (
    <div data-testid="chat-view-switcher" className="flex items-center gap-1 shrink-0 mr-1">
      <button
        type="button"
        aria-label="Previous chat view"
        title="Previous chat view"
        className={arrowCls}
        onClick={() => setView(prevChatView(views, view))}
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      <div className="flex items-center gap-1">
        {views.map((v) => {
          const current = isSameChatView(v, view);
          const badge = badgeOf(v);
          const label = labelOf(v) + (badge ? ` -- ${badge}` : '');
          return (
            <button
              key={chatViewKey(v)}
              type="button"
              aria-label={label}
              title={label}
              aria-current={current || undefined}
              onClick={() => setView(v)}
              className="p-1 flex items-center justify-center"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${badgeDotCls(badge, current)}`} />
            </button>
          );
        })}
      </div>
      <span
        data-testid="chat-view-label"
        className="text-cap font-medium text-fg-2 max-w-[96px] truncate"
        title={labelOf(view)}
      >
        {labelOf(view)}
      </span>
      <button
        type="button"
        aria-label="Next chat view"
        title="Next chat view"
        className={arrowCls}
        onClick={() => setView(nextChatView(views, view))}
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
}

/**
 * The switcher's COLLAPSED form: one row per view at the top of the header's
 * kebab overflow menu, via ChatSurfaceHeader's `overflowExtras` slot.
 *
 * WHY THIS SHAPE and not a slimmer inline strip: at the docked panel width the
 * header has ZERO spare pixels -- measured in a real browser at 399px, the
 * tabs (157px) + the action group (174px) + close (36px) + gaps fill the
 * content box exactly -- so ANY always-inline switcher lands inside the action
 * group's justify-end overflow-hidden, gets pushed off its left edge and
 * clipped, and the clipping container swallows its pointer events (a shipped
 * bug: computed style said visible, elementFromPoint said otherwise). The
 * kebab overflow menu is already where every other control folds when the
 * header is collapsed, so the ring rides there too; the inline arrows keep
 * wide headers, which can afford them UP TO INLINE_SWITCHER_MAX_VIEWS.
 * Verified by test/manual/_switcher-e2e.mjs, which asserts hittability with
 * elementFromPoint -- jsdom cannot see clipping.
 *
 * SO THIS FORM IS NO LONGER "the collapsed form" -- it is the form that always
 * fits, and it is reachable at every width because the header's kebab is. It
 * is also the better control for a large roster on its own merits: it names
 * each view and scrolls, where 39 identical dots name nothing.
 *
 * Same absence rule as the inline form: nothing in single mode.
 */
export function ChatViewSwitcherMenu({ close }: { close: () => void }) {
  const { views, view, setView, labelOf, badgeOf } = useSwitcherModel();
  // COLLAPSED by default (CHAT-04, 2026-10-27): with a large roster this list
  // was dozens of rows above the menu's real controls -- Voice settings was
  // item 47 of 56 on a phone. One summary row names the current view; it opens
  // the list in place. The kebab draws it LAST, after its own controls.
  const [expanded, setExpanded] = useState(false);

  if (views.length <= 1) return null;

  const anyBadge = views.some((v) => badgeOf(v) !== null && !isSameChatView(v, view));

  return (
    <div data-testid="chat-view-switcher-menu">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center gap-3 px-3 py-2.5 coarse:min-h-11 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
      >
        <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${expanded ? '' : '-rotate-90'}`} />
        <span>Chat view</span>
        {anyBadge && <span aria-label="Another view has news" className="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />}
        <span className="ml-auto truncate text-mini text-fg-muted">{labelOf(view)}</span>
      </button>
      {expanded && views.map((v) => {
        const current = isSameChatView(v, view);
        const badge = badgeOf(v);
        const label = labelOf(v) + (badge ? ` -- ${badge}` : '');
        return (
          <button
            key={chatViewKey(v)}
            type="button"
            aria-label={label}
            aria-current={current || undefined}
            onClick={() => { setView(v); close(); }}
            className="w-full flex items-center gap-3 pl-10 pr-3 py-2.5 coarse:min-h-11 text-body text-fg-2 hover:bg-[var(--nav-hover-bg)] transition-press duration-100 active:scale-[0.97]"
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${badgeDotCls(badge, current)}`} />
            <span className="truncate">{labelOf(v)}</span>
            {badge
              ? <span className="ml-auto text-mini text-fg-2 font-medium capitalize">{badge}</span>
              : current
              ? <span className="ml-auto text-mini text-fg-muted">Current</span>
              : null}
          </button>
        );
      })}
    </div>
  );
}
