import { useState, useCallback, useEffect } from 'react';
import { useOpenFiles } from './useOpenFiles';
import {
  freshSplitState, splitLeaf, addTab, removeTab, setActive, focusLeaf, findLeaf,
  leafWithTab, leaves, syncTabs, isValidSplitState, removeTabEverywhere,
  type SplitState, type SplitLeaf, type SplitOrientation,
} from '../lib/split-tree';
import type { OpenFile } from '../lib/types';

/** One Monaco instance per group; three is already a lot of editor on a laptop. */
export const MAX_EDITOR_GROUPS = 3;

const storageKey = (workspaceId: string) => `ide.editors.${workspaceId}`;

/**
 * Editor groups for the IDE page: the arrangement of open files into split
 * views, over the ONE buffer store `useOpenFiles` already owns.
 *
 * The division of labour is the whole point. `useOpenFiles` keeps files keyed
 * by path -- content, dirty flag, session-storage backup -- and knows nothing
 * about groups; the split tree holds paths and knows nothing about content. So
 * a file open in two groups is one buffer seen twice: type in either view and
 * both show it, and closing one view does not throw away unsaved work that the
 * other still holds. `/files` calls `useOpenFiles` directly and is untouched.
 */
export function useIdeEditors(workspaceId: string) {
  const files = useOpenFiles(`ws:${workspaceId}`);

  const [layout, setLayout] = useState<SplitState<string>>(() => {
    const restored = loadLayout(workspaceId);
    // Whatever was stored, the arrangement may only name files that are open:
    // a group whose files all went away is pruned, and a restored tab the
    // arrangement never mentioned joins the focused group.
    return syncTabs(restored ?? freshSplitState<string>([]), openPathsFromStorage(workspaceId));
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(workspaceId), JSON.stringify(layout));
    } catch { /* quota -- ignore */ }
  }, [workspaceId, layout]);

  const focusedLeaf = findLeaf(layout, layout.focusedLeafId);
  const activeFilePath = focusedLeaf?.activeTabId ?? null;
  const activeFile = files.openFiles.find(f => f.path === activeFilePath) ?? null;

  /** The buffers a group is showing, in that group's tab order. */
  const filesFor = useCallback((leaf: SplitLeaf<string>): OpenFile[] => (
    leaf.tabIds
      .map(path => files.openFiles.find(f => f.path === path))
      .filter((f): f is OpenFile => !!f)
  ), [files.openFiles]);

  const openFile = useCallback((file: OpenFile) => {
    files.openFile(file);
    setLayout(prev => addTab(prev, prev.focusedLeafId, file.path));
  }, [files]);

  /**
   * Show a file the user picked somewhere else (the OPEN EDITORS list). If some
   * group already has it, go there instead of opening a second view of it.
   */
  const revealPath = useCallback((path: string) => {
    setLayout(prev => {
      const holder = leafWithTab(prev, path);
      return holder ? setActive(prev, holder.id, path) : addTab(prev, prev.focusedLeafId, path);
    });
  }, []);

  const setActiveInGroup = useCallback((leafId: string, path: string) => {
    setLayout(prev => setActive(prev, leafId, path));
  }, []);

  const focusGroup = useCallback((leafId: string) => {
    setLayout(prev => focusLeaf(prev, leafId));
  }, []);

  const closeInGroup = useCallback((leafId: string, path: string) => {
    // Computed OUTSIDE the updater: a state updater must stay pure, and React
    // calls it twice in development.
    const next = removeTab(layout, leafId, path);
    setLayout(next);
    // The buffer outlives the view -- drop it only when NO group still shows it.
    if (!leafWithTab(next, path)) files.closeFile(path);
  }, [layout, files]);

  /**
   * Close a file wherever it is showing -- what the OPEN EDITORS list means by
   * close. Going through the buffer store alone would leave the path in the
   * arrangement, and the group would keep a tab for a file that no longer
   * exists.
   */
  const closeEverywhere = useCallback((path: string) => {
    setLayout(prev => removeTabEverywhere(prev, path));
    files.closeFile(path);
  }, [files]);

  const canSplit = leaves(layout.root).length < MAX_EDITOR_GROUPS && activeFilePath !== null;

  const split = useCallback((orientation: SplitOrientation) => {
    setLayout(prev => {
      const leaf = findLeaf(prev, prev.focusedLeafId);
      const path = leaf?.activeTabId;
      // Splitting shows the SAME file twice, as VSCode does. With nothing open
      // there is nothing to show, and an empty group would just be a hole.
      if (!path || leaves(prev.root).length >= MAX_EDITOR_GROUPS) return prev;
      return splitLeaf(prev, prev.focusedLeafId, orientation, [path]);
    });
  }, []);

  return {
    ...files,
    layout,
    activeFile,
    activeFilePath,
    filesFor,
    openFile,
    revealPath,
    setActiveInGroup,
    focusGroup,
    closeInGroup,
    closeEverywhere,
    split,
    canSplit,
  };
}

function loadLayout(workspaceId: string): SplitState<string> | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(storageKey(workspaceId)); } catch { /* unavailable */ }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidSplitState(parsed) ? (parsed as SplitState<string>) : null;
  } catch {
    return null;
  }
}

/**
 * The paths useOpenFiles is about to restore. Read straight from its storage
 * because the layout's initializer runs in the same render as its own -- there
 * is no earlier moment at which to ask the hook.
 */
function openPathsFromStorage(workspaceId: string): string[] {
  try {
    const raw = localStorage.getItem(`files.openTabs.ws:${workspaceId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { tabs?: { path?: unknown }[] };
    if (!Array.isArray(parsed.tabs)) return [];
    return parsed.tabs.map(t => t.path).filter((p): p is string => typeof p === 'string');
  } catch {
    return [];
  }
}
