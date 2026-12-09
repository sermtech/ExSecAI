import { useCallback, useState } from 'react';
import {
  loadRailOpen,
  saveRailOpen,
  loadRailWidth,
  saveRailWidth,
  clampRailWidth,
  type RailStore,
} from '../lib/agent-rail-state';

/**
 * Open/collapsed + width state for the Agent page's left file-tree rail, backed
 * by localStorage so the user's last layout is restored on reload. All the
 * persistence/clamping logic lives in lib/agent-rail-state (unit-tested); this
 * hook only binds it to React state and the real Storage.
 */

function railStore(): RailStore | null {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export interface AgentRailState {
  open: boolean;
  width: number;
  toggle: () => void;
  setOpen: (open: boolean) => void;
  setWidth: (width: number) => void;
}

export function useAgentRail(defaultOpen = true): AgentRailState {
  const [open, setOpenState] = useState<boolean>(() => loadRailOpen(railStore(), defaultOpen));
  const [width, setWidthState] = useState<number>(() => loadRailWidth(railStore()));

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    saveRailOpen(railStore(), next);
  }, []);

  const toggle = useCallback(() => {
    setOpenState((prev) => {
      const next = !prev;
      saveRailOpen(railStore(), next);
      return next;
    });
  }, []);

  const setWidth = useCallback((next: number) => {
    const clamped = clampRailWidth(next);
    setWidthState(clamped);
    saveRailWidth(railStore(), clamped);
  }, []);

  return { open, width, toggle, setOpen, setWidth };
}
