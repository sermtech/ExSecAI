/**
 * Which terminals are ON SCREEN, which are UNREAD, and the finish notice that
 * connects the two (spec "Done when" 7).
 *
 * A module store because the surfaces that show terminals do not share a tree
 * (chat panel, Workspace page, IDE) and a notice must ask all of them whether
 * the finished terminal is being looked at. Unread lives here, in memory, per
 * browser tab -- deliberately NOT persisted or synced (the contract's one gap:
 * two open browsers both toast).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useToast } from '../../hooks/useToast';
import { playChime } from '../../lib/chime';
import { useTerminalActivity } from './useTerminalActivity';
import { useTerminalFeed } from './terminal-feed';
import { finishMessage, newLongFinishes, type SeenFinishes } from './project-terminals';

/** Per mounted surface, the terminal ids it shows right now. */
const onScreen = new Map<object, string[]>();
let unread: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function setUnread(next: ReadonlySet<string>): void {
  unread = next;
  for (const fn of listeners) fn();
}

/** A surface reports what it shows; showing a terminal reads it. */
export function setOnScreen(owner: object, ids: string[]): void {
  onScreen.set(owner, ids);
  if (ids.some(id => unread.has(id))) setUnread(new Set([...unread].filter(id => !ids.includes(id))));
}

export function clearOnScreen(owner: object): void {
  onScreen.delete(owner);
}

export function isOnScreen(id: string): boolean {
  for (const ids of onScreen.values()) if (ids.includes(id)) return true;
  return false;
}

function markUnread(id: string): void {
  if (unread.has(id)) return;
  setUnread(new Set([...unread, id]));
}

/** For tests: forget every surface and every unread mark. */
export function resetTerminalAttention(): void {
  onScreen.clear();
  setUnread(new Set());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const getUnread = () => unread;

/** Terminal ids with a long finish nobody has looked at yet. */
export function useTerminalUnread(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getUnread);
}

/**
 * Toast + chime for every NEW finish of 30 s or more on a terminal no surface
 * shows, and mark it unread. Mount ONCE per page (ChatPanel, which is never
 * unmounted): a second mount would toast every finish twice.
 */
export function useTerminalFinishNotices(): void {
  const activity = useTerminalActivity();
  const rows = useTerminalFeed();
  const { showToast } = useToast();
  const seenRef = useRef<SeenFinishes | null>(null);
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; });

  useEffect(() => {
    const { seen, finished } = newLongFinishes(seenRef.current, activity);
    seenRef.current = seen;
    for (const { id, lastFinish } of finished) {
      if (isOnScreen(id)) continue;
      markUnread(id);
      // The name is display only; the id IS the terminal when the list has not
      // named it yet.
      const name = rowsRef.current?.find(r => r.id === id)?.name ?? id;
      showToast(lastFinish.exitCode === 0 ? 'success' : 'error', finishMessage(name, lastFinish));
      playChime();
    }
  }, [activity, showToast]);
}
