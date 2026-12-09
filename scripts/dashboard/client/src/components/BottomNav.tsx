import { useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Home, ListTodo, MessageCircle, Radio, MoreHorizontal } from 'lucide-react';
import { closeChatPanel, openChatsSheet, toggleChatPanel } from '../lib/chat-open';
import { useChatPanelOpen } from '../hooks/useChatPanelOpen';
import { onPhonePageTab } from '../lib/nav-groups';
import { useChatActivity } from '../hooks/useChatActivity';
import { useLastMorePage } from '../hooks/useLastMorePage';
import { routeTitle } from './shell/shell-hooks';
import { chatPillState, chatTabLabel, newRepliesWord } from './chat/chat-pill-model';

const TAB = 'flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[44px] pt-1.5 pb-1 transition-colors active:scale-[0.97]';
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;
/** How long after a long-press's release its click is caught (see below). */
const CLICK_CATCH_MS = 350;
const tone = (active: boolean) => (active ? 'text-fg' : 'text-fg-muted');

/**
 * THE PHONE TAB BAR (calm redesign, 2026-10-27): Home, Tasks, Chat, Assist, More.
 * It replaces both the old five page tabs and the hamburger drawer: every other
 * destination is one tap away on /more. Chat is not a route -- the global chat
 * panel is always mounted (its terminal session must survive) -- so its tab
 * toggles the panel and reads the panel's published open state; while the chat
 * covers the page, no page tab claims to be current.
 *
 * More is current on /more AND on every page that is not a tab of its own: those
 * pages are reached through More, so it is where the user is (SHELL-08).
 *
 * TABS SWITCH BACK AND FORTH (owner request, 2026-10-29). Every page tab and More
 * close the chat on tap: the panel yields to a pathname change by itself, but the
 * tab of the page already under the chat changed nothing and the chat stayed on
 * top. And More REMEMBERS the last page reached through it (`useLastMorePage`,
 * per window): from anywhere else -- another tab, or the chat over that page --
 * More returns there; tapped while already on a More page, it opens the /more
 * list, the "tap the current tab for its root" rule, so the list is always one
 * tap away.
 *
 * HOLD CHAT FOR THE OPEN CHATS: a touch or pen press held LONG_PRESS_MS opens the
 * "Open chats" sheet, one gesture to any open chat. The click that follows the
 * release is swallowed, or the toggle would close the panel just opened. A move
 * past the slop, a lift or a cancel before the time is up leaves a plain tap.
 *
 * The width is `w-screen` (100vw) and NOT `right-0`, and that is a correctness
 * fix, not a style choice. A fixed element resolves right-0 against the initial
 * containing block, which a mobile browser WIDENS to the overflowing document:
 * measured on an iPhone 13 viewport with an 87px-too-wide document, `left-0
 * right-0` gave the nav 477px inside a 390px screen and pushed the fifth tab
 * permanently out of reach. 100vw resolves against the LAYOUT viewport instead.
 */
export default function BottomNav() {
  const chatOpen = useChatPanelOpen();
  const { pathname } = useLocation();
  // Replies waiting show as a dot and a count ("Chat 2") -- the desktop pill's
  // own rule (chat-pill-model), since a phone has the tab and no pill (D10).
  const { activity } = useChatActivity();
  const chatState = chatPillState(activity);
  const unread = chatState.kind === 'unread' ? chatState.count : 0;
  const moreCurrent = !chatOpen && !onPhonePageTab(pathname);
  const lastMore = useLastMorePage();
  const moreTarget = moreCurrent || lastMore === null ? '/more' : lastMore;
  const moreLabel = moreTarget === '/more' ? 'More' : `More, back to ${routeTitle(moreTarget.split('?')[0])}`;
  const holdTimer = useRef<number | null>(null);
  const holdStart = useRef({ x: 0, y: 0 });
  // The hold fired and its finger is still down.
  const held = useRef(false);
  // Removes a pending click catcher (armClickCatch), if one is armed.
  const releaseCatch = useRef<(() => void) | null>(null);
  const cancelHold = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };
  // THE CLICK THAT ENDS A LONG-PRESS IS CAUGHT WHEREVER IT LANDS, ONCE, BRIEFLY.
  // The sheet opens UNDER the finger, so on WebKit that click can hit its backdrop
  // (closing it) rather than this button; a window capture listener takes the
  // first click within CLICK_CATCH_MS of the release and nothing after, so a
  // hold with no click (Android) never eats a later Enter or screen-reader click.
  const armClickCatch = () => {
    releaseCatch.current?.();
    const swallow = (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); release(); };
    const timer = window.setTimeout(() => release(), CLICK_CATCH_MS);
    function release() {
      window.removeEventListener('click', swallow, true);
      window.clearTimeout(timer);
      releaseCatch.current = null;
    }
    window.addEventListener('click', swallow, true);
    releaseCatch.current = release;
  };
  useEffect(() => () => { cancelHold(); releaseCatch.current?.(); }, []);
  const onChatDown = (e: PointerEvent<HTMLButtonElement>) => {
    held.current = false;
    if (e.pointerType === 'mouse') return;
    cancelHold();
    holdStart.current = { x: e.clientX, y: e.clientY };
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null;
      held.current = true;
      openChatsSheet();
    }, LONG_PRESS_MS);
  };
  const onChatMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (holdTimer.current === null) return;
    if (Math.hypot(e.clientX - holdStart.current.x, e.clientY - holdStart.current.y) > LONG_PRESS_SLOP_PX) cancelHold();
  };
  const onChatUp = () => {
    cancelHold();
    if (held.current) { held.current = false; armClickCatch(); }
  };
  const onChatCancel = () => { cancelHold(); held.current = false; };
  const pageTab = (to: string, label: string, Glyph: typeof Home, end = false) => (
    <NavLink
      to={to}
      end={end}
      onClick={closeChatPanel}
      // NavLink writes aria-current when its route matches; while the chat
      // covers the page, the page is not what the user is looking at.
      aria-current={chatOpen ? 'false' : 'page'}
      className={({ isActive }) => `${TAB} ${tone(isActive && !chatOpen)}`}
    >
      {({ isActive }) => (
        <>
          <Glyph className="w-6 h-6" strokeWidth={isActive && !chatOpen ? 2 : 1.6} />
          <span className="text-micro font-medium">{label}</span>
        </>
      )}
    </NavLink>
  );

  return (
    <div
      className="fixed bottom-0 left-0 w-screen z-30 bg-surface border-t border-line flex items-stretch px-1"
      // One height token (index.css --tabbar-height) shared with the chat
      // panel, which docks above this bar on a phone.
      style={{ height: 'calc(var(--tabbar-height) + env(safe-area-inset-bottom))', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      {pageTab('/', 'Home', Home, true)}
      {pageTab('/tasks', 'Tasks', ListTodo)}
      <button
        type="button"
        onClick={toggleChatPanel}
        onPointerDown={onChatDown}
        onPointerMove={onChatMove}
        onPointerUp={onChatUp}
        onPointerCancel={onChatCancel}
        onContextMenu={(e) => e.preventDefault()}
        aria-pressed={chatOpen}
        aria-label={`${chatOpen ? 'Chat (open) - tap to close' : 'Chat'}${unread ? `, ${newRepliesWord(unread)}` : ''}, hold for open chats`}
        className={`${TAB} ${tone(chatOpen)} relative select-none [-webkit-touch-callout:none]`}
      >
        <MessageCircle className="w-6 h-6" strokeWidth={chatOpen ? 2 : 1.6} />
        {unread > 0 && (
          <span data-tab-dot aria-hidden="true" className="absolute top-1.5 left-[calc(50%+7px)] w-[7px] h-[7px] rounded-full bg-fg ring-2 ring-surface" />
        )}
        <span className="text-micro font-medium">{chatTabLabel(chatState)}</span>
      </button>
      {pageTab('/live-assist', 'Assist', Radio)}
      <Link to={moreTarget} onClick={closeChatPanel} aria-label={moreLabel} aria-current={moreCurrent ? 'page' : undefined} className={`${TAB} ${tone(moreCurrent)}`}>
        <MoreHorizontal className="w-6 h-6" strokeWidth={moreCurrent ? 2 : 1.6} />
        <span className="text-micro font-medium">More</span>
      </Link>
    </div>
  );
}
