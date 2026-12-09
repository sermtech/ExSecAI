import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * A page's own title for the shell header and the document title (calm fixes,
 * 2026-10-27: CROSS-11, SHELL-08, CHAT-10, TASKS-37, CODE-09, LIBB-33).
 *
 * The header derives a title from the route (`lib/nav-groups#allPages`), which
 * can only say "Tasks" on a task page or nothing on a page that is not in the
 * nav. A page that knows better calls `usePageTitle(name)`; the header prefers
 * it while that page is mounted. A module store rather than context, the same
 * pattern as `lib/chat-open.ts`, so a page need not be threaded a setter.
 *
 * Titles NEST, so the store is a stack: a task page titles itself and a
 * maximized chat over it titles itself too. The last mounted title wins and
 * unmounting it restores the one below -- with a single value, closing the chat
 * cleared the task's title back to the route's "Tasks". A title change updates
 * its entry in place, so an outer page renaming itself never jumps above an
 * inner one. `null` or an empty string means "no override" at that level.
 */
type Entry = { title: string | null };
const stack: Entry[] = [];
let current: string | null = null;
const listeners = new Set<() => void>();

function recompute(): void {
  let next: string | null = null;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].title) { next = stack[i].title; break; }
  }
  if (next === current) return;
  current = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Pages call this. The entry leaves the stack when the page unmounts. */
export function usePageTitle(title: string | null | undefined): void {
  const value = title && title.trim() ? title.trim() : null;
  const entryRef = useRef<Entry>({ title: null });
  useEffect(() => {
    const entry = entryRef.current;
    stack.push(entry);
    recompute();
    return () => {
      const i = stack.lastIndexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      recompute();
    };
  }, []);
  useEffect(() => {
    entryRef.current.title = value;
    recompute();
  }, [value]);
}

/** The shell reads this. */
export function usePageTitleOverride(): string | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}
