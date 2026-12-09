import { useState, useCallback, useEffect, useMemo } from 'react';
import { usePanelRef, type PanelImperativeHandle, type PanelSize } from 'react-resizable-panels';
import {
  loadPanelPos, savePanelPos, loadPaneSize, savePaneSize,
  isTerminalFocusTarget, COLLAPSED_RAIL_PX,
  type PanelPos,
} from '../components/ide/ide-layout';

const DEFAULT_SIDEBAR_PX = 240;
const DEFAULT_TREE_PX = 240;
const DEFAULT_TERMS_BOTTOM_PX = 230;
const DEFAULT_TERMS_RIGHT_PX = 380;

export interface IdePane {
  /** Attach to the Panel's panelRef. */
  ref: React.RefObject<PanelImperativeHandle | null>;
  /** Attach to the Panel's onResize. */
  onResize: (size: PanelSize) => void;
  collapsed: boolean;
  toggle: () => void;
  expand: () => void;
}

/**
 * Owns the IDE page's layout chrome: which side of the editor the terminal
 * panel is on, and whether each of the three panes is collapsed to its rail.
 *
 * Collapse itself belongs to react-resizable-panels (Panel collapsible +
 * collapsedSize), so dragging a separator to the edge and pressing Ctrl+B are
 * the same operation and the library persists the resulting layout. What this
 * hook adds is the width to come BACK to: the library's expand() restores a
 * last-expanded size held in memory only, so after a reload it would snap a
 * pane to its minimum. Every non-collapsed resize is therefore recorded.
 *
 * Layout is app-level, not per workspace -- one shape you keep, like VSCode.
 */
export function useIdeLayout() {
  const [panelPos, setPanelPos] = useState<PanelPos>(loadPanelPos);

  const togglePanelPos = useCallback(() => {
    setPanelPos(prev => {
      const next: PanelPos = prev === 'bottom' ? 'right' : 'bottom';
      savePanelPos(next);
      return next;
    });
  }, []);

  const sidebar = usePane('ide-sidebar', DEFAULT_SIDEBAR_PX);
  const tree = usePane('ide-tree', DEFAULT_TREE_PX);
  // The terminal's size means a height at the bottom and a width on the right,
  // so each position remembers its own -- one number would restore a width as
  // a height after a move.
  const terminal = usePane(
    `ide-terms:${panelPos}`,
    panelPos === 'right' ? DEFAULT_TERMS_RIGHT_PX : DEFAULT_TERMS_BOTTOM_PX,
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.shiftKey) return;
      // Ctrl+B is the tmux prefix and Ctrl+J is a form feed: a live shell keeps
      // its own keys, and the rail plus the status bar remain the way in.
      if (isTerminalFocusTarget(e.target as Element | null)) return;
      const key = e.key.toLowerCase();
      if (key === 'b' && e.altKey) { e.preventDefault(); tree.toggle(); }
      else if (key === 'b') { e.preventDefault(); sidebar.toggle(); }
      else if (key === 'j' && !e.altKey) { e.preventDefault(); terminal.toggle(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebar, tree, terminal]);

  return { panelPos, togglePanelPos, sidebar, tree, terminal };
}

function usePane(paneId: string, defaultPx: number): IdePane {
  const ref = usePanelRef();
  const [collapsed, setCollapsed] = useState(false);

  const onResize = useCallback((size: PanelSize) => {
    const isCollapsed = size.inPixels <= COLLAPSED_RAIL_PX;
    setCollapsed(isCollapsed);
    if (!isCollapsed) savePaneSize(paneId, Math.round(size.inPixels));
  }, [paneId]);

  const expand = useCallback(() => {
    ref.current?.resize(loadPaneSize(paneId, defaultPx));
  }, [ref, paneId, defaultPx]);

  const toggle = useCallback(() => {
    const panel = ref.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.resize(loadPaneSize(paneId, defaultPx));
    else panel.collapse();
  }, [ref, paneId, defaultPx]);

  return useMemo(
    () => ({ ref, onResize, collapsed, toggle, expand }),
    [ref, onResize, collapsed, toggle, expand],
  );
}
