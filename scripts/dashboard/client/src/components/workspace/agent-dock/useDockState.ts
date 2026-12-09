import { useCallback, useEffect, useState } from 'react';

export type DockMode = 'docked' | 'floating';

export interface DockFloatGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DockState {
  open: boolean;
  collapsed: boolean;
  mode: DockMode;
  /** Expanded to a large centered overlay (desktop only; ignored on mobile). */
  maximized: boolean;
  width: number;
  float: DockFloatGeometry;
}

export interface UseDockStateOptions {
  minWidth?: number;
  maxWidth?: number;
}

const DEFAULT_MIN_WIDTH = 320;
const DEFAULT_MAX_WIDTH = 720;

export const DEFAULT_DOCK_STATE: DockState = {
  open: false,
  collapsed: false,
  mode: 'docked',
  maximized: false,
  width: 380,
  float: { x: 80, y: 80, w: 420, h: 520 },
};

function storageKey(workspaceId: string): string {
  return `agent-dock:${workspaceId}`;
}

function hasLocalStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage;
}

function clampWidth(width: number, minWidth: number, maxWidth: number): number {
  return Math.min(maxWidth, Math.max(minWidth, width));
}

function loadDockState(workspaceId: string, minWidth: number, maxWidth: number): DockState {
  if (!hasLocalStorage()) return DEFAULT_DOCK_STATE;
  try {
    const raw = window.localStorage.getItem(storageKey(workspaceId));
    if (!raw) return DEFAULT_DOCK_STATE;
    const parsed = JSON.parse(raw) as Partial<DockState>;
    return {
      open: typeof parsed.open === 'boolean' ? parsed.open : DEFAULT_DOCK_STATE.open,
      collapsed: typeof parsed.collapsed === 'boolean' ? parsed.collapsed : DEFAULT_DOCK_STATE.collapsed,
      mode: parsed.mode === 'floating' || parsed.mode === 'docked' ? parsed.mode : DEFAULT_DOCK_STATE.mode,
      maximized: typeof parsed.maximized === 'boolean' ? parsed.maximized : DEFAULT_DOCK_STATE.maximized,
      width: clampWidth(
        typeof parsed.width === 'number' ? parsed.width : DEFAULT_DOCK_STATE.width,
        minWidth,
        maxWidth,
      ),
      float: {
        ...DEFAULT_DOCK_STATE.float,
        ...(parsed.float ?? {}),
      },
    };
  } catch {
    return DEFAULT_DOCK_STATE;
  }
}

function saveDockState(workspaceId: string, state: DockState): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(state));
  } catch {
    // ignore quota/serialization errors
  }
}

/**
 * Persisted agent-dock geometry (open/collapsed/mode/maximized/width/float
 * position). Pure state + localStorage persistence, keyed per workspace.
 * SSR/headless safe: falls back to in-memory state when window/localStorage is
 * unavailable.
 */
export function useDockState(workspaceId: string, opts?: UseDockStateOptions) {
  const minWidth = opts?.minWidth ?? DEFAULT_MIN_WIDTH;
  const maxWidth = opts?.maxWidth ?? DEFAULT_MAX_WIDTH;

  const [state, setState] = useState<DockState>(() => loadDockState(workspaceId, minWidth, maxWidth));

  useEffect(() => {
    saveDockState(workspaceId, state);
  }, [workspaceId, state]);

  // Opening the dock reveals it: also un-collapse, so a seeded "Ask agent" is
  // visible instead of hiding behind a collapsed rail (reviewer-flagged gap).
  const openDock = useCallback(() => {
    setState(prev => ({ ...prev, open: true, collapsed: false }));
  }, []);

  const closeDock = useCallback(() => {
    setState(prev => ({ ...prev, open: false }));
  }, []);

  const toggleOpen = useCallback(() => {
    setState(prev => ({ ...prev, open: !prev.open }));
  }, []);

  const setCollapsed = useCallback((collapsed: boolean) => {
    setState(prev => ({ ...prev, collapsed }));
  }, []);

  const setMode = useCallback((mode: DockMode) => {
    setState(prev => ({ ...prev, mode }));
  }, []);

  const setWidth = useCallback(
    (width: number) => {
      setState(prev => ({ ...prev, width: clampWidth(width, minWidth, maxWidth) }));
    },
    [minWidth, maxWidth],
  );

  const setFloat = useCallback((partial: Partial<DockFloatGeometry>) => {
    setState(prev => ({ ...prev, float: { ...prev.float, ...partial } }));
  }, []);

  const setMaximized = useCallback((maximized: boolean) => {
    setState(prev => ({ ...prev, maximized }));
  }, []);

  const toggleMaximized = useCallback(() => {
    setState(prev => ({ ...prev, maximized: !prev.maximized }));
  }, []);

  return {
    ...state,
    openDock,
    closeDock,
    toggleOpen,
    setCollapsed,
    setMode,
    setWidth,
    setFloat,
    setMaximized,
    toggleMaximized,
  };
}
