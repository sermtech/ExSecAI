import { MessageSquare, ListTodo, FileText, AppWindow, Link2, type LucideIcon } from 'lucide-react';
import type { Favorite, FavoriteType } from './types/favorite';

/**
 * Pure rules behind the Quick menu, the Ctrl+K favorites group and the global
 * number-key shortcuts, kept in one place so the three surfaces cannot disagree
 * about which favorite a key fires or which tab a favorite belongs to.
 */

export const FAVORITE_TYPE_ICON: Record<FavoriteType, LucideIcon> = {
  prompt: MessageSquare,
  task: ListTodo,
  file: FileText,
  page: AppWindow,
  url: Link2,
};

/** Longest group name the server accepts (scripts/core/favorites.js MAX_GROUP); inputs cap at it. */
export const GROUP_MAX = 40;

/**
 * True when a page ref is a path inside this app. Same rule as the server's page-ref check:
 * a browser resolves "/\\evil.com" and "/<TAB>/evil.com" to another origin, so those fail.
 */
export function isInAppRoute(ref: string): boolean {
  if (!ref.startsWith('/') || ref.startsWith('//')) return false;
  // eslint-disable-next-line no-control-regex
  if (ref.includes('\\') || /[\x00-\x1f\x7f]/.test(ref)) return false;
  try {
    return new URL(ref, 'http://app.invalid').origin === 'http://app.invalid';
  } catch {
    return false;
  }
}

/** Keys 1-9 then 0: ten slots, in the order a keyboard reads them. */
export const HOTKEY_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const;

/** The tab that shows every favorite, grouped or not. */
export const ALL_TAB = 'all';

/** The key label for a list position, or null past the tenth slot. */
export function hotkeyFor(index: number): string | null {
  return index >= 0 && index < HOTKEY_KEYS.length ? HOTKEY_KEYS[index] : null;
}

/** The list position a key fires, or -1 when the key is not a slot key. */
export function slotForKey(key: string): number {
  return (HOTKEY_KEYS as readonly string[]).indexOf(key);
}

/** Distinct group names, in the order their first member appears in the list. */
export function groupsOf(favorites: Favorite[]): string[] {
  const seen: string[] = [];
  for (const f of favorites) {
    if (f.group && !seen.includes(f.group)) seen.push(f.group);
  }
  return seen;
}

/** The favorites a tab shows, narrowed by a search over label, ref and group. */
export function visibleFavorites(favorites: Favorite[], tab: string, query: string): Favorite[] {
  const inTab = tab === ALL_TAB ? favorites : favorites.filter((f) => f.group === tab);
  const q = query.trim().toLowerCase();
  if (!q) return inTab;
  return inTab.filter((f) =>
    f.label.toLowerCase().includes(q)
    || f.ref.toLowerCase().includes(q)
    || (f.group ?? '').toLowerCase().includes(q));
}

/**
 * Move one item inside a FILTERED view and return the full ordered id list.
 *
 * A group tab shows a subset of the global list. Moving within it must not
 * disturb favorites outside the tab, so the visible items are permuted among
 * the positions they already occupy in the full list and everything else stays
 * where it was.
 */
export function reorderWithin(all: Favorite[], visibleIds: string[], from: number, to: number): string[] {
  const ids = all.map((f) => f.id);
  if (from === to || from < 0 || to < 0 || from >= visibleIds.length || to >= visibleIds.length) return ids;
  const moved = visibleIds.slice();
  const [item] = moved.splice(from, 1);
  moved.splice(to, 0, item);
  const visible = new Set(visibleIds);
  let next = 0;
  return ids.map((id) => (visible.has(id) ? moved[next++] : id));
}

/** A label for pinning the current route: the nav page's name, plus the rest of the path. */
export function suggestPageLabel(pathname: string, pages: { to: string; label: string }[]): string {
  const exact = pages.find((p) => p.to === pathname);
  if (exact) return exact.label;
  const parent = pages
    .filter((p) => p.to !== '/' && pathname.startsWith(`${p.to}/`))
    .sort((a, b) => b.to.length - a.to.length)[0];
  const lastSegment = pathname.split('/').filter(Boolean).pop() ?? '';
  let tail = lastSegment;
  try {
    tail = decodeURIComponent(lastSegment);
  } catch {
    // A lone "%" is not valid percent-encoding. This is only a display label, so the raw text is the right label.
  }
  return parent ? `${parent.label}: ${tail}` : tail || pathname;
}

/** Accept "example.com" as https://example.com; anything with a scheme passes through for the server to judge. */
export function normalizeUrlInput(raw: string): string {
  const v = raw.trim();
  return /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
}
