import { useEffect, useState } from 'react';
import { allPages } from '../../lib/nav-groups';
import { toggleChatPanel } from '../../lib/chat-open';
import { usePageTitleOverride } from '../../hooks/usePageTitle';

/** The nav's name for a route: exact first, then the section a nested route sits in. */
export function routeTitle(pathname: string): string {
  if (pathname === '/more') return 'More';
  return allPages.find((p) => p.to === pathname)?.label
    ?? allPages.find((p) => p.to !== '/' && pathname.startsWith(`${p.to}/`))?.label
    ?? '';
}

/**
 * The shell's page title (calm fixes, 2026-10-27: SHELL-08, CROSS-11). A page
 * that knows its real title (a task, a workspace, a fullscreen chat) publishes
 * it with `usePageTitle`, and that wins over the route's nav name. The same
 * title becomes the document title, "<title> - ExSecAI" -- every route used to
 * read "ExSecAI Dashboard", so tabs, history and screen readers could not tell
 * pages apart.
 */
export function useShellTitle(pathname: string): string {
  const override = usePageTitleOverride();
  const title = override ?? routeTitle(pathname);
  useEffect(() => {
    document.title = title ? `${title} - ExSecAI` : 'ExSecAI';
  }, [title]);
  return title;
}

const onIde = (pathname: string) => pathname === '/ide' || pathname.startsWith('/ide/');

/**
 * Ctrl+J (Cmd+J) toggles the chat panel on every route except /ide, where the
 * IDE keeps the key for its own terminal panel (CHAT-09, decision D3). It also
 * stays out of the way while a terminal or code editor has focus: Ctrl+J is a
 * newline in a shell. That exception is why this is not `useHotkey`, which
 * prevents the default of a modifier shortcut before its callback can decline.
 */
export function useChatPanelHotkey(pathname: string): void {
  const disabled = onIde(pathname);
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'j') return;
      if ((document.activeElement as HTMLElement | null)?.closest('.xterm, .monaco-editor')) return;
      e.preventDefault();
      toggleChatPanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [disabled]);
}

/**
 * Give focus back to whatever had it when an overlay opened (SHELL-05, CROSS-05).
 * Closing the Quick menu, the palette or the cheat sheet used to drop focus on
 * <body>, so a keyboard user started again from the top of the page.
 *
 * The opener is read while RENDERING the open transition, before the commit in
 * which the overlay mounts and autofocuses its own input. Focus is restored only
 * when it fell to the body: if the user already put it somewhere real, that wins.
 */
export function useReturnFocus(open: boolean): void {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [seenOpen, setSeenOpen] = useState(open);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) setOpener(document.activeElement as HTMLElement | null);
  }
  useEffect(() => {
    if (open || !opener || opener === document.body || !opener.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body) opener.focus();
  }, [open, opener]);
}
