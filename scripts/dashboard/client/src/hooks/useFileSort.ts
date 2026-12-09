import { useState, useCallback } from 'react';
import { DEFAULT_SORT, type FileSort } from '../components/files/file-utils';

const SORT_KEY = 'files.sort';
const VALID_KEYS = new Set(['name', 'modified', 'size', 'type']);
const VALID_DIRS = new Set(['asc', 'desc']);

function loadSort(): FileSort {
  try {
    const raw = localStorage.getItem(SORT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && VALID_KEYS.has(parsed.key) && VALID_DIRS.has(parsed.dir)) {
        return parsed as FileSort;
      }
    }
  } catch { /* ignore */ }
  return DEFAULT_SORT;
}

/** Shared, persisted sort preference for the file browser (tree + columns). */
export function useFileSort(): [FileSort, (sort: FileSort) => void] {
  const [sort, setSortState] = useState<FileSort>(loadSort);
  const setSort = useCallback((next: FileSort) => {
    setSortState(next);
    try { localStorage.setItem(SORT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }, []);
  return [sort, setSort];
}
