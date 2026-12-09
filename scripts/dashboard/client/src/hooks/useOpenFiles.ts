import { useState, useCallback, useEffect, useRef } from 'react';
import type { OpenFile } from '../lib/types';

const TABS_KEY = 'files.openTabs';
const DIRTY_KEY = 'files.dirtyContent';

/**
 * How long the session backup may lag behind the buffer.
 *
 * It used to be zero: every keystroke re-serialised every open draft inside
 * the state updater, synchronously, in the same commit that re-rendered the
 * editor. On a 110 KB file that is part of what made the render round trip
 * slower than typing, which let a stale value reach Monaco and threw the caret
 * to the end of the document. This is a crash backup, not a save -- the real
 * save is FileViewerPanel's auto-save -- so a short lag costs nothing, and
 * every point where the data must be durable flushes explicitly.
 */
const DIRTY_FLUSH_MS = 500;

/**
 * Storage keys are per scope so a workspace's editor tabs never bleed into the
 * global /files page (or another workspace). The default 'global' scope keeps
 * the legacy BARE keys so existing /files users lose nothing.
 */
function storageKeys(scopeKey: string): { tabsKey: string; dirtyKey: string } {
  if (scopeKey === 'global') return { tabsKey: TABS_KEY, dirtyKey: DIRTY_KEY };
  return { tabsKey: `${TABS_KEY}.${scopeKey}`, dirtyKey: `${DIRTY_KEY}.${scopeKey}` };
}

interface PersistedTabs {
  /** A tab is its path and name. Its kind is the server's answer when the file
   *  loads, so it is not stored (tabs saved before 2026-10-01 carry a
   *  `viewType`, which hydration drops). */
  tabs: { path: string; name: string }[];
  activePath: string | null;
  version: number;
}

function loadPersistedTabs(tabsKey: string): PersistedTabs {
  try {
    const raw = localStorage.getItem(tabsKey);
    if (!raw) return { tabs: [], activePath: null, version: 1 };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.tabs)) return { tabs: [], activePath: null, version: 1 };
    return { tabs: parsed.tabs, activePath: parsed.activePath ?? null, version: parsed.version ?? 1 };
  } catch {
    return { tabs: [], activePath: null, version: 1 };
  }
}

function loadDirtyContent(dirtyKey: string): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(dirtyKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    return parsed;
  } catch {
    return {};
  }
}

function saveDirtyContent(dirtyKey: string, dirty: Record<string, string>): void {
  try {
    sessionStorage.setItem(dirtyKey, JSON.stringify(dirty));
  } catch { /* quota exceeded -- ignore */ }
}

export function useOpenFiles(scopeKey = 'global') {
  const { tabsKey, dirtyKey } = storageKeys(scopeKey);

  const [openFiles, setOpenFiles] = useState<OpenFile[]>(() => {
    const persisted = loadPersistedTabs(tabsKey);
    if (persisted.tabs.length === 0) return [];
    const dirty = loadDirtyContent(dirtyKey);
    return persisted.tabs.map(({ path, name }) => {
      const dirtyContent = dirty[path];
      if (dirtyContent !== undefined) {
        return { path, name, content: dirtyContent, isDirty: true };
      }
      return { path, name };
    });
  });

  const [activeFilePath, setActiveFilePath] = useState<string | null>(() => {
    const persisted = loadPersistedTabs(tabsKey);
    if (persisted.activePath && persisted.tabs.some(t => t.path === persisted.activePath)) {
      return persisted.activePath;
    }
    return persisted.tabs.length > 0 ? persisted.tabs[0].path : null;
  });

  // Persist tab metadata + activePath to localStorage
  useEffect(() => {
    const tabs = openFiles.map(f => ({ path: f.path, name: f.name }));
    try {
      localStorage.setItem(tabsKey, JSON.stringify({ tabs, activePath: activeFilePath, version: 1 }));
    } catch { /* ignore */ }
  }, [openFiles, activeFilePath, tabsKey]);

  /* ---- session backup: derived from the open tabs, written on a delay ---- */
  const flushNextRef = useRef(false);          // set by closeFile: write now, not in 500ms
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => void>(() => {});

  useEffect(() => {
    const backup: Record<string, string> = {};
    for (const f of openFiles) {
      if (f.isDirty && f.content !== undefined) backup[f.path] = f.content;
    }
    const write = () => {
      timerRef.current = null;
      saveDirtyContent(dirtyKey, backup);
    };
    flushRef.current = () => {
      if (timerRef.current) { clearTimeout(timerRef.current); }
      write();
    };

    if (timerRef.current) clearTimeout(timerRef.current);
    if (flushNextRef.current) {
      flushNextRef.current = false;
      write();
    } else {
      timerRef.current = setTimeout(write, DIRTY_FLUSH_MS);
    }
  }, [openFiles, dirtyKey]);

  // A pending backup must survive the tab going away -- that is the only
  // situation it exists for.
  useEffect(() => {
    const onLeave = () => flushRef.current();
    window.addEventListener('pagehide', onLeave);
    return () => {
      window.removeEventListener('pagehide', onLeave);
      flushRef.current();
    };
  }, []);

  const openFile = useCallback((file: OpenFile) => {
    setOpenFiles(prev => {
      const exists = prev.find(f => f.path === file.path);
      if (exists) return prev;
      return [...prev, file];
    });
    setActiveFilePath(file.path);
  }, []);

  const closeFile = useCallback((filePath: string) => {
    // The backup is derived from the open tabs, so dropping the tab drops the
    // draft. Flush without waiting: a close is a decision, not a keystroke.
    flushNextRef.current = true;

    setOpenFiles(prev => {
      const filtered = prev.filter(f => f.path !== filePath);
      setActiveFilePath(current => {
        if (current === filePath) {
          return filtered[filtered.length - 1]?.path ?? null;
        }
        return current;
      });
      return filtered;
    });
  }, []);

  const updateFile = useCallback((filePath: string, updates: Partial<OpenFile>) => {
    setOpenFiles(prev => prev.map(f => (f.path === filePath ? { ...f, ...updates } : f)));
  }, []);

  const setActiveFile = useCallback((filePath: string) => {
    setActiveFilePath(filePath);
  }, []);

  const activeFile = openFiles.find(f => f.path === activeFilePath) ?? null;

  return {
    openFiles,
    activeFile,
    activeFilePath,
    openFile,
    closeFile,
    updateFile,
    setActiveFile,
  };
}
