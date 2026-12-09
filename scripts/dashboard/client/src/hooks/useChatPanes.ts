import { useCallback, useEffect, useRef, useState } from 'react';
import { useSettings } from './useSettings';
import { useHotkey } from './useHotkey';
import { updateSettings } from '../lib/api';
import type { SettingsConfig } from '../lib/types';
import type { PanelMode } from './usePanelLayout';

export type RightTab = 'files' | 'changes' | 'agents' | 'subagents';

export interface ChatPaneState {
  leftOpen: boolean;
  rightOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  rightTab: RightTab;
}

/** Pane state, one entry per panel mode -- "each mode remembers its own pane state" (mock D). */
export type ChatPanesState = Record<PanelMode, ChatPaneState>;

export const CHAT_PANE_LEFT_WIDTH_DEFAULT = 284;
export const CHAT_PANE_RIGHT_WIDTH_DEFAULT = 272;
export const CHAT_PANE_WIDTH_MIN = 220;
export const CHAT_PANE_WIDTH_MAX = 480;

function clampPaneWidth(width: number): number {
  return Math.min(CHAT_PANE_WIDTH_MAX, Math.max(CHAT_PANE_WIDTH_MIN, width));
}

function defaultPaneState(mode: PanelMode, isMobile: boolean): ChatPaneState {
  // Fullscreen opens both rails; docked and floating start collapsed so the
  // panel does not eat most of a normal window the first time it opens. On a
  // phone a pane is a full-screen sheet, never a rail, so it must never
  // restore open -- see useChatPanes' isMobile note.
  const open = !isMobile && mode === 'fullscreen';
  return {
    leftOpen: open,
    rightOpen: open,
    leftWidth: CHAT_PANE_LEFT_WIDTH_DEFAULT,
    rightWidth: CHAT_PANE_RIGHT_WIDTH_DEFAULT,
    rightTab: 'files',
  };
}

type ChatPanesPatch = Partial<Record<PanelMode, Partial<ChatPaneState>>>;

function sanitizePane(mode: PanelMode, patch: Partial<ChatPaneState> | undefined, isMobile: boolean): ChatPaneState {
  const base = defaultPaneState(mode, isMobile);
  if (!patch) return base;
  return {
    leftOpen: isMobile ? false : (patch.leftOpen ?? base.leftOpen),
    rightOpen: isMobile ? false : (patch.rightOpen ?? base.rightOpen),
    leftWidth: clampPaneWidth(patch.leftWidth ?? base.leftWidth),
    rightWidth: clampPaneWidth(patch.rightWidth ?? base.rightWidth),
    rightTab: patch.rightTab ?? base.rightTab,
  };
}

const ALL_MODES: PanelMode[] = ['docked', 'floating', 'fullscreen'];

function mergeChatPanesState(patch: ChatPanesPatch | undefined, isMobile: boolean): ChatPanesState {
  const result = {} as ChatPanesState;
  for (const mode of ALL_MODES) {
    result[mode] = sanitizePane(mode, patch?.[mode], isMobile);
  }
  return result;
}

/** The DESKTOP open/closed flags per mode for a saved (or absent) layout --
 *  what a phone must write back untouched. Missing modes take the desktop
 *  defaults, never the phone's forced-closed display value. */
function openFlagsOf(patch: ChatPanesPatch | undefined): Record<PanelMode, { leftOpen: boolean; rightOpen: boolean }> {
  const desktop = mergeChatPanesState(patch, false);
  const out = {} as Record<PanelMode, { leftOpen: boolean; rightOpen: boolean }>;
  for (const m of ALL_MODES) out[m] = { leftOpen: desktop[m].leftOpen, rightOpen: desktop[m].rightOpen };
  return out;
}

export function defaultChatPanesState(isMobile = false): ChatPanesState {
  return mergeChatPanesState(undefined, isMobile);
}

/**
 * `SettingsConfig` (lib/types/system.ts) and the server's `FIELD_VALIDATORS`
 * (routes/system/settings.js) both got a real `chat_panes` entry on
 * 2026-09-27 (mode name + per-field type checks), closing what used to be a
 * standing gap here. This local intersection type stays -- it is a narrower,
 * hook-local view (`ChatPanesPatch`) built from this file's own
 * `ChatPaneState`, not a second validator.
 */
type SettingsWithChatPanes = SettingsConfig & { chat_panes?: ChatPanesPatch };

export interface UseChatPanesOptions {
  /** Full initial state, keyed by mode. Also used to skip the server round trip entirely (tests). */
  initial?: ChatPanesPatch;
  /** Called with the whole next state on every change. Defaults to `PUT /api/settings { chat_panes }`. */
  persist?: (next: ChatPanesState) => void;
  /**
   * On a phone a pane is a full-screen sheet, not a rail -- one left open is
   * restored on the next load and covers the chat entirely (measured: every
   * reload opened straight into the Files overlay). So on a phone the pane's
   * OPEN/CLOSED flag is transient: it still flips locally (the sheet has to
   * actually open when tapped), but the value ever written to the server is
   * forced closed, and nothing adopted FROM the server is allowed to open
   * one either. Widths and the right tab are unaffected -- they are desktop
   * concepts, harmless to keep.
   */
  isMobile?: boolean;
}

export interface ChatPanesController extends ChatPaneState {
  toggleLeft: () => void;
  toggleRight: () => void;
  setLeftWidth: (width: number) => void;
  setRightWidth: (width: number) => void;
  setRightTab: (tab: RightTab) => void;
  /** Sets the tab and ensures the right pane is open. */
  openRightTab: (tab: RightTab) => void;
}

/**
 * Pane layout for the current panel mode (docked | floating | fullscreen,
 * `usePanelLayout`'s `PanelMode`): which side panes are open, their widths,
 * and the right pane's active tab. Persisted SERVER-side, one settings key
 * (`chat_panes`) covering all three modes -- never localStorage, because this
 * app answers on four origins (root AGENTS.md).
 */
export function useChatPanes(mode: PanelMode, options: UseChatPanesOptions = {}): ChatPanesController {
  const { initial, persist, isMobile = false } = options;

  const { data: settings } = useSettings();
  const serverPanes = (settings as SettingsWithChatPanes | undefined)?.chat_panes;

  const defaultPersist = useCallback((next: ChatPanesState) => {
    void updateSettings({ chat_panes: next } as Partial<SettingsConfig>);
  }, []);
  const write = persist ?? defaultPersist;

  const [state, setState] = useState<ChatPanesState>(() => mergeChatPanesState(initial, isMobile));

  // The server's own leftOpen/rightOpen per mode, kept SEPARATELY from `state`
  // -- `state` may hold the phone's forced-closed DISPLAY value for a mode
  // (sanitizePane), which must never overwrite a desktop mode's real saved
  // layout when a phone visit writes. Populated on adoption and on every
  // desktop (non-mobile) update; a phone write never touches it. See the
  // isMobile doc below and components/chat/AGENTS.md.
  const remoteOpenFlagsRef = useRef<Record<PanelMode, { leftOpen: boolean; rightOpen: boolean }>>(
    openFlagsOf(initial),
  );

  // Adopt the server's value once the SETTINGS have loaded -- including when
  // they carry no `chat_panes` at all (a fresh data root), in which case the
  // desktop defaults ARE the saved layout. Keying on `chat_panes` being present
  // left a fresh root never adopted, so a phone's first write stamped its own
  // forced-closed flags over fullscreen's open default (seen in a browser,
  // 2026-09-27). Skipped entirely when the caller supplied `initial` -- that is
  // what lets a test avoid the network, and what lets a caller override the
  // server read deliberately. `sanitizePane` forces leftOpen/rightOpen closed
  // here when isMobile, so a pane another (desktop) session left open is never
  // adopted as open on a phone.
  const adopted = useRef(Boolean(initial));
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (adopted.current || !settings) return;
    adopted.current = true;
    remoteOpenFlagsRef.current = openFlagsOf(serverPanes);
    setState(mergeChatPanesState(serverPanes, isMobile));
  }, [settings, serverPanes, isMobile]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // A phone renders an open pane as a full-screen sheet (paneWrapperClass);
  // crossing the `lg` breakpoint DOWN at runtime (a desktop window resized
  // narrower) while both panes were open would stack two of them. Closing is
  // LOCAL ONLY -- setState directly, never `update`/`write` -- so the desktop
  // layout this came from is left exactly as the server has it.
  const wasMobile = useRef(isMobile);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (isMobile && !wasMobile.current) {
      setState((prev) => ({ ...prev, [mode]: { ...prev[mode], leftOpen: false, rightOpen: false } }));
    }
    wasMobile.current = isMobile;
  }, [isMobile, mode]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const update = useCallback(
    (patch: Partial<ChatPaneState>) => {
      setState((prev) => {
        const next: ChatPanesState = { ...prev, [mode]: { ...prev[mode], ...patch } };
        // Nothing is written before the saved layout is known: a click in the
        // loading window would otherwise save defaults over it. The change
        // still applies locally.
        if (!adopted.current) return next;
        if (isMobile) {
          // The local flip above is what actually opens a sheet on a phone;
          // what gets WRITTEN must equal the server's own open/closed flags
          // for EVERY mode -- including modes this update never touched.
          // Forcing every mode closed here (the old behaviour) sent a
          // phone's transient "closed" display state over a desktop mode's
          // real, saved layout, so a phone visit wiped it.
          const toWrite: ChatPanesState = { ...next };
          for (const m of ALL_MODES) {
            toWrite[m] = { ...toWrite[m], ...remoteOpenFlagsRef.current[m] };
          }
          write(toWrite);
        } else {
          remoteOpenFlagsRef.current[mode] = { leftOpen: next[mode].leftOpen, rightOpen: next[mode].rightOpen };
          write(next);
        }
        return next;
      });
    },
    [mode, write, isMobile],
  );

  const current = state[mode];

  const toggleLeft = useCallback(() => update({ leftOpen: !current.leftOpen }), [update, current.leftOpen]);
  const toggleRight = useCallback(() => update({ rightOpen: !current.rightOpen }), [update, current.rightOpen]);
  const setLeftWidth = useCallback((width: number) => update({ leftWidth: clampPaneWidth(width) }), [update]);
  const setRightWidth = useCallback((width: number) => update({ rightWidth: clampPaneWidth(width) }), [update]);
  const setRightTab = useCallback((tab: RightTab) => update({ rightTab: tab }), [update]);
  const openRightTab = useCallback((tab: RightTab) => update({ rightTab: tab, rightOpen: true }), [update]);

  return { ...current, toggleLeft, toggleRight, setLeftWidth, setRightWidth, setRightTab, openRightTab };
}

export interface UseChatPaneShortcutsOptions {
  toggleLeft: () => void;
  toggleRight: () => void;
  /** Only bind while the chat panel is open. */
  enabled: boolean;
}

/**
 * Ctrl+B collapses/expands the left pane, Ctrl+Shift+E the right -- bound
 * only while `enabled` (the chat panel is open), via the shared `useHotkey`
 * so these get the same editable-field/dialog guards as every other shortcut
 * in the app rather than a second hand-rolled listener.
 */
export function useChatPaneShortcuts({ toggleLeft, toggleRight, enabled }: UseChatPaneShortcutsOptions): void {
  useHotkey('b', toggleLeft, { ctrlOrMeta: true, disabled: !enabled });
  useHotkey('E', toggleRight, { ctrlOrMeta: true, shift: true, disabled: !enabled });
}
