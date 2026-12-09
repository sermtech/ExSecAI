import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSettings } from './useSettings';
import { useToast } from './useToast';
import { updateSettings } from '../lib/api';
import type { SettingsConfig } from '../lib/types';
import {
  normalizeSidebarLayout, resolveSidebar, workspacesShown, DEFAULT_HIDDEN_PAGES,
  type SidebarState,
} from '../lib/sidebar-layout';

const SETTINGS_KEY = ['settings'] as const;
/** The Undo toast stays at least 6 s (plan, Settings > Sidebar UX point 5). */
export const SIDEBAR_UNDO_MS = 8000;
/** How long a changed item stays highlighted in the real sidebar. */
export const SIDEBAR_FLASH_MS = 1600;

/*
 * The flashed item: the route (or key such as 'workspaces') a change just
 * touched, so the REAL sidebar highlights it while Settings is open beside it.
 * A module store, like lib/chat-open.ts, so neither surface threads a setter.
 */
let flashed: string | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function setFlash(key: string | null) {
  flashed = key;
  clearTimeout(flashTimer);
  if (key) flashTimer = setTimeout(() => setFlash(null), SIDEBAR_FLASH_MS);
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/*
 * ONE Undo at a time. Undo writes the whole previous state back, so an older
 * Undo left on screen would also revert every change made after it (seen live
 * with three stacked toasts, 2026-10-27). Every change -- the silent divider
 * write included -- closes the previous Undo toast, so the Undo on screen
 * always belongs to the latest change and the state it restores is current.
 */
let undoToastId: string | null = null;
/** The item a sidebar change just touched, for the brief highlight; null when none. */
export function useSidebarFlash(): string | null {
  return useSyncExternalStore(subscribe, () => flashed, () => null);
}

export interface ApplyOptions {
  /** Toast text, e.g. "Tasks moved to the grid." -- shown with Undo. Omit for a silent write (the divider). */
  message?: string;
  /** The item to highlight in the sidebar. */
  flash?: string | null;
  /** Runs after Undo restored the previous state (e.g. return focus to the control that made the change). */
  onUndo?: () => void;
}

/**
 * The sidebar layout + the hidden-pages list, read from the shared ['settings']
 * cache and written OPTIMISTICALLY in ONE `PUT /api/settings` (rolled back on
 * error), so the sidebar, its context menu and Settings > Sidebar always show
 * one state. Every change is pure (`lib/sidebar-layout.ts`); `apply(next)`
 * writes it, highlights the item and offers Undo, which writes the previous
 * state back. Nothing is written before the settings have loaded, or a click in
 * the loading window would save the default over the owner's layout.
 */
export function useSidebarLayout() {
  const qc = useQueryClient();
  const { showToast, hideToast } = useToast();
  const { data: settings } = useSettings();
  const ready = Boolean(settings);

  const state: SidebarState = useMemo(() => ({
    layout: normalizeSidebarLayout(settings?.sidebar_layout),
    hidden: settings?.hidden_pages ?? [...DEFAULT_HIDDEN_PAGES],
  }), [settings?.sidebar_layout, settings?.hidden_pages]);

  const mutation = useMutation({
    mutationFn: (patch: Partial<SettingsConfig>) => updateSettings(patch),
    onMutate: async (patch: Partial<SettingsConfig>) => {
      await qc.cancelQueries({ queryKey: SETTINGS_KEY });
      const prev = qc.getQueryData<SettingsConfig>(SETTINGS_KEY);
      if (prev) qc.setQueryData<SettingsConfig>(SETTINGS_KEY, { ...prev, ...patch });
      return { prev };
    },
    onError: (_err, _patch, ctx) => {
      if (ctx?.prev) qc.setQueryData(SETTINGS_KEY, ctx.prev);
      showToast('error', 'The sidebar change was not saved.');
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: SETTINGS_KEY }); },
  });
  const { mutate } = mutation;

  const write = useCallback((from: SidebarState, to: SidebarState) => {
    const patch: Partial<SettingsConfig> = {};
    if (JSON.stringify(from.layout) !== JSON.stringify(to.layout)) patch.sidebar_layout = to.layout;
    if (JSON.stringify(from.hidden) !== JSON.stringify(to.hidden)) patch.hidden_pages = to.hidden;
    if (Object.keys(patch).length > 0) mutate(patch);
  }, [mutate]);

  const apply = useCallback((next: SidebarState, opts: ApplyOptions = {}) => {
    if (!ready || next === state) return;
    const prev = state;
    write(prev, next);
    setFlash(opts.flash ?? null);
    if (undoToastId) hideToast(undoToastId);
    undoToastId = null;
    if (opts.message) {
      const id = showToast('info', opts.message, SIDEBAR_UNDO_MS, {
        label: 'Undo',
        onClick: () => {
          if (undoToastId === id) undoToastId = null;
          write(next, prev);
          setFlash(opts.flash ?? null);
          opts.onUndo?.();
        },
      });
      undoToastId = id;
    }
  }, [ready, state, write, showToast, hideToast]);

  const resolved = useMemo(() => resolveSidebar(state), [state]);
  return {
    /** False until the settings load; `apply` is a no-op until then. */
    ready,
    state,
    menu: resolved.menu,
    grid: resolved.grid,
    workspacesShown: workspacesShown(state),
    apply,
  };
}
