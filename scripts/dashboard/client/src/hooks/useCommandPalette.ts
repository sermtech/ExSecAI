import { useState, useCallback } from 'react';

const STORAGE_KEY = 'exsecai-recent-commands';
const MAX_RECENT = 5;

export interface RecentItem {
  type: 'page' | 'task' | 'agent' | 'skill';
  id: string;
  label: string;
  ts: number;
}

function loadRecent(): RecentItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as RecentItem[];
  } catch {
    return [];
  }
}

function saveRecent(items: RecentItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch { /* ignore */ }
}

export function useCommandPalette() {
  const [isOpen, setIsOpen] = useState(false);
  // What the palette opens with: /more's search hands over its text (SHELL-09).
  const [initialQuery, setInitialQuery] = useState('');
  const [recentItems, setRecentItems] = useState<RecentItem[]>(loadRecent);

  const open = useCallback((query?: string) => {
    setInitialQuery(query ?? '');
    setIsOpen(true);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);
  const toggle = useCallback(() => {
    setInitialQuery('');
    setIsOpen(prev => !prev);
  }, []);

  const addRecent = useCallback((item: Omit<RecentItem, 'ts'>) => {
    setRecentItems(prev => {
      const filtered = prev.filter(r => !(r.type === item.type && r.id === item.id));
      const next = [{ ...item, ts: Date.now() }, ...filtered].slice(0, MAX_RECENT);
      saveRecent(next);
      return next;
    });
  }, []);

  return { isOpen, initialQuery, open, close, toggle, recentItems, addRecent };
}
