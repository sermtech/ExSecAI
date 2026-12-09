import { useState, useCallback } from 'react';

export type NoticeType = 'success' | 'error' | 'info' | 'warning';

/** One button on a notice; clicking it runs `onClick` and closes the notice. */
export interface NoticeAction {
  label: string;
  onClick: () => void;
}

export interface Notice {
  id: string;
  type: NoticeType;
  message: string;
  action?: NoticeAction;
}

/**
 * The short-lived message list behind BOTH notice surfaces: the app's toasts
 * (ToastProvider) and the chat panel's own notice line (ChatPanel). `show`
 * returns the id so a caller can close it early; `duration` 0 keeps it until
 * dismissed.
 */
export function useNoticeQueue() {
  const [notices, setNotices] = useState<Notice[]>([]);

  const hide = useCallback((id: string) => {
    setNotices(prev => prev.filter(n => n.id !== id));
  }, []);

  const show = useCallback((type: NoticeType, message: string, duration = 5000, action?: NoticeAction) => {
    const id = Math.random().toString(36).substring(7);
    setNotices(prev => [...prev, { id, type, message, action }]);
    if (duration > 0) setTimeout(() => hide(id), duration);
    return id;
  }, [hide]);

  return { notices, show, hide };
}

/**
 * Identical notices fired in a burst read as ONE message with a count. A bulk
 * action fires one toast per item (TASKS-13: "Task updated" stacked twice for a
 * two-task Pause); the stack said nothing the first one had not. A notice with
 * an action is never merged: each action is bound to its own item.
 */
export function groupNotices<T extends Notice>(notices: T[]): T[][] {
  const groups: T[][] = [];
  const byKey = new Map<string, T[]>();
  for (const n of notices) {
    if (n.action) { groups.push([n]); continue; }
    const key = `${n.type}\n${n.message}`;
    const existing = byKey.get(key);
    if (existing) { existing.push(n); continue; }
    const g = [n];
    byKey.set(key, g);
    groups.push(g);
  }
  return groups;
}
