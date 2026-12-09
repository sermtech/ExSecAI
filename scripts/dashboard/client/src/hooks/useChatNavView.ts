import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSettings } from './useSettings';
import { updateSettings } from '../lib/api';
import type { SettingsConfig } from '../lib/types';
import type { PanelMode } from './usePanelLayout';
import { ACTIVE_GROUP_ID, computeExpandedProjects } from '../components/chat/nav/nav-model';
import type { NavDetail } from '../components/chat/nav/types';
import { isNavScope, type NavScope } from '../components/chat/nav/scope-model';

/** A panel mode, plus 'phone' -- a phone has its OWN entry regardless of
 *  panel mode (components/chat/AGENTS.md "Folders"). */
export type ChatNavMode = PanelMode | 'phone';

export interface ChatNavModeState {
  detail: NavDetail;
  focus: boolean;
  /** The selected scope tab (Chats / Agents / Rooms / Workspaces). */
  scope: NavScope;
  /** The Harness and Recency chips behind the sliders button are shown. */
  filtersOpen: boolean;
}

/** Detail + focus per panel mode, plus the shared manually-collapsed project set,
 *  and (findability, 2026-11-06) the projects shown in full, the Quiet projects fold
 *  and the owner's project order. */
export interface ChatNavState {
  modes: Record<ChatNavMode, ChatNavModeState>;
  collapsed: string[];
  /** Projects whose "Show N more" was pressed: every chat listed. */
  expandedAll: string[];
  /** The "Quiet projects" fold is open. */
  quietOpen: boolean;
  /** The owner's project order (nav-model#orderProjects); unlisted projects follow. */
  order: string[];
}

const ALL_NAV_MODES: ChatNavMode[] = ['docked', 'floating', 'fullscreen', 'phone'];

function defaultNavModeState(mode: ChatNavMode): ChatNavModeState {
  // fullscreen opens wide with the ordinary standard rows; every other mode
  // (docked, floating, and a phone regardless of panel mode) is narrower, so
  // it defaults compact with only the active project's folder open.
  // The sliders (Harness and Recency chips) are open on every device but a phone, where space is short.
  const filtersOpen = mode !== 'phone';
  return mode === 'fullscreen'
    ? { detail: 'standard', focus: false, scope: 'chats', filtersOpen }
    : { detail: 'compact', focus: true, scope: 'chats', filtersOpen };
}

export function defaultChatNavState(): ChatNavState {
  const modes = {} as Record<ChatNavMode, ChatNavModeState>;
  for (const m of ALL_NAV_MODES) modes[m] = defaultNavModeState(m);
  return { modes, collapsed: [], expandedAll: [], quietOpen: false, order: [] };
}

type ChatNavModePatch = Partial<Record<ChatNavMode, Partial<ChatNavModeState>>>;

export interface ChatNavPatch {
  modes?: ChatNavModePatch;
  collapsed?: string[];
  expandedAll?: string[];
  quietOpen?: boolean;
  order?: string[];
}

function sanitizeModeState(mode: ChatNavMode, patch: Partial<ChatNavModeState> | undefined): ChatNavModeState {
  const base = defaultNavModeState(mode);
  if (!patch) return base;
  const detail: NavDetail = patch.detail === 'compact' || patch.detail === 'standard' || patch.detail === 'detailed'
    ? patch.detail : base.detail;
  const focus = typeof patch.focus === 'boolean' ? patch.focus : base.focus;
  const scope = isNavScope(patch.scope) ? patch.scope : base.scope;
  const filtersOpen = typeof patch.filtersOpen === 'boolean' ? patch.filtersOpen : base.filtersOpen;
  return { detail, focus, scope, filtersOpen };
}

function mergeChatNavState(patch: ChatNavPatch | undefined): ChatNavState {
  const modes = {} as Record<ChatNavMode, ChatNavModeState>;
  for (const m of ALL_NAV_MODES) modes[m] = sanitizeModeState(m, patch?.modes?.[m]);
  return {
    modes,
    collapsed: stringsOf(patch?.collapsed),
    expandedAll: stringsOf(patch?.expandedAll),
    quietOpen: patch?.quietOpen === true,
    order: stringsOf(patch?.order),
  };
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
}

type SettingsWithChatNav = SettingsConfig & { chat_nav?: ChatNavPatch };

const EMPTY_SET: ReadonlySet<string> = new Set();

export interface UseChatNavViewOptions {
  panelMode: PanelMode;
  isMobile: boolean;
  /** Every project id currently known -- "every project" for focus OFF and for Collapse/Expand all. */
  projectIds: string[];
  /** The project of the chat on screen -- General for the main tab. */
  activeProjectId: string;
  /** `projectsMatchingQuery`'s result -- expanded too while focus is on and searching. */
  matchingProjectIds?: ReadonlySet<string>;
  /** Full initial state. Also skips the server round trip entirely (tests). */
  initial?: ChatNavPatch;
  /** Called with the whole next state on every change. Defaults to `PUT /api/settings { chat_nav }`. */
  persist?: (next: ChatNavState) => void;
}

export interface ChatNavViewController {
  detail: NavDetail;
  focus: boolean;
  setDetail: (detail: NavDetail) => void;
  setFocus: (focus: boolean) => void;
  /** The selected scope tab, and its writer. */
  scope: NavScope;
  setScope: (scope: NavScope) => void;
  /** The sliders button: Harness and Recency chips shown. */
  filtersOpen: boolean;
  toggleFilters: () => void;
  expandedProjectIds: ReadonlySet<string>;
  /** A project's own chevron/header click. */
  toggleProject: (projectId: string) => void;
  /** Opens a project regardless of the current focus/collapsed state (the
   *  collapsed rail's project pick). */
  ensureExpanded: (projectId: string) => void;
  /** Every project collapsed, focus off. */
  collapseAll: () => void;
  /** Every project expanded, focus off. */
  expandAll: () => void;
  /** The Active group (top of the navigator) -- persisted in `collapsed`
   *  under ACTIVE_GROUP_ID whatever the focus toggle says: focus picks which
   *  PROJECT is open, and the Active group is not a project. */
  activeGroupExpanded: boolean;
  toggleActiveGroup: () => void;
  /** Projects listing every chat ("Show N more" pressed). */
  showAllProjectIds: ReadonlySet<string>;
  toggleShowAll: (projectId: string) => void;
  /** The "Quiet projects" fold. */
  quietOpen: boolean;
  toggleQuietOpen: () => void;
  /** The owner's project order, as saved (nav-model#orderProjects applies it). */
  projectOrder: string[];
  setProjectOrder: (order: string[]) => void;
}

/**
 * The navigator's list density (detail) and folder behaviour (focus), per
 * panel mode, persisted SERVER-side under the `chat_nav` settings key --
 * never localStorage, since this app answers on four origins (root
 * AGENTS.md). Copies `useChatPanes`' fetch/adopt-once/persist pattern.
 *
 * Manual project expansion while focus is ON is TRANSIENT (in-memory,
 * cleared the moment `activeProjectId` changes) -- "opens it until the active
 * chat's project changes" (components/chat/AGENTS.md "Folders"). It never
 * writes to the server, unlike the persisted `collapsed` set focus OFF uses.
 */
export function useChatNavView(options: UseChatNavViewOptions): ChatNavViewController {
  const { panelMode, isMobile, projectIds, activeProjectId, matchingProjectIds, initial, persist } = options;
  const mode: ChatNavMode = isMobile ? 'phone' : panelMode;

  const { data: settings } = useSettings();
  const serverNav = (settings as SettingsWithChatNav | undefined)?.chat_nav;

  const defaultPersist = useCallback((next: ChatNavState) => {
    void updateSettings({ chat_nav: next } as Partial<SettingsConfig>);
  }, []);
  const write = persist ?? defaultPersist;

  const [state, setState] = useState<ChatNavState>(() => mergeChatNavState(initial));

  // Adopt once the SETTINGS have loaded -- with no `chat_nav` saved (a fresh
  // data root) the defaults are the saved state. Same rule as useChatPanes.
  const adopted = useRef(Boolean(initial));
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (adopted.current || !settings) return;
    adopted.current = true;
    setState(mergeChatNavState(serverNav));
  }, [settings, serverNav]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const update = useCallback((patch: ChatNavPatch) => {
    setState((prev) => {
      const nextModes = { ...prev.modes };
      if (patch.modes) {
        for (const m of Object.keys(patch.modes) as ChatNavMode[]) {
          nextModes[m] = { ...nextModes[m], ...patch.modes[m] };
        }
      }
      const next: ChatNavState = {
        modes: nextModes,
        collapsed: patch.collapsed ?? prev.collapsed,
        expandedAll: patch.expandedAll ?? prev.expandedAll,
        quietOpen: patch.quietOpen ?? prev.quietOpen,
        order: patch.order ?? prev.order,
      };
      // Nothing is written before the saved state is known: a click in the
      // loading window would otherwise save defaults over the owner's choice.
      if (adopted.current) write(next);
      return next;
    });
  }, [write]);

  const current = state.modes[mode];

  const setDetail = useCallback((detail: NavDetail) => update({ modes: { [mode]: { detail } } }), [update, mode]);
  const setFocus = useCallback((focus: boolean) => update({ modes: { [mode]: { focus } } }), [update, mode]);
  const setScope = useCallback((scope: NavScope) => update({ modes: { [mode]: { scope } } }), [update, mode]);
  const toggleFilters = useCallback(() => update({ modes: { [mode]: { filtersOpen: !current.filtersOpen } } }), [update, mode, current.filtersOpen]);

  // Manual opens while focus is ON. Never persisted -- see the doc comment above.
  const [manualOpen, setManualOpen] = useState<ReadonlySet<string>>(() => new Set());
  const lastActiveProject = useRef(activeProjectId);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (lastActiveProject.current === activeProjectId) return;
    lastActiveProject.current = activeProjectId;
    setManualOpen(new Set());
  }, [activeProjectId]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const collapsedSet = useMemo(() => new Set(state.collapsed), [state.collapsed]);

  const expandedProjectIds = useMemo(() => computeExpandedProjects(projectIds, {
    focus: current.focus,
    activeProjectId,
    manualOpen,
    matchingProjectIds: matchingProjectIds ?? EMPTY_SET,
    collapsed: collapsedSet,
  }), [projectIds, current.focus, activeProjectId, manualOpen, matchingProjectIds, collapsedSet]);

  const openManually = useCallback((projectId: string) => {
    setManualOpen((prev) => {
      if (prev.has(projectId)) return prev;
      const next = new Set(prev);
      next.add(projectId);
      return next;
    });
  }, []);

  const toggleProject = useCallback((projectId: string) => {
    if (current.focus) {
      setManualOpen((prev) => {
        const next = new Set(prev);
        if (next.has(projectId)) next.delete(projectId); else next.add(projectId);
        return next;
      });
      return;
    }
    const isCollapsed = state.collapsed.includes(projectId);
    update({ collapsed: isCollapsed ? state.collapsed.filter((id) => id !== projectId) : [...state.collapsed, projectId] });
  }, [current.focus, state.collapsed, update]);

  const ensureExpanded = useCallback((projectId: string) => {
    if (current.focus) {
      openManually(projectId);
      return;
    }
    if (state.collapsed.includes(projectId)) {
      update({ collapsed: state.collapsed.filter((id) => id !== projectId) });
    }
  }, [current.focus, state.collapsed, update, openManually]);

  const collapseAll = useCallback(() => {
    setManualOpen(new Set());
    update({ modes: { [mode]: { focus: false } }, collapsed: [ACTIVE_GROUP_ID, ...projectIds] });
  }, [update, mode, projectIds]);

  const activeGroupExpanded = !collapsedSet.has(ACTIVE_GROUP_ID);
  const toggleActiveGroup = useCallback(() => {
    update({
      collapsed: state.collapsed.includes(ACTIVE_GROUP_ID)
        ? state.collapsed.filter((id) => id !== ACTIVE_GROUP_ID)
        : [...state.collapsed, ACTIVE_GROUP_ID],
    });
  }, [state.collapsed, update]);

  const expandAll = useCallback(() => {
    setManualOpen(new Set());
    update({ modes: { [mode]: { focus: false } }, collapsed: [] });
  }, [update, mode]);

  const showAllProjectIds = useMemo(() => new Set(state.expandedAll), [state.expandedAll]);
  const toggleShowAll = useCallback((projectId: string) => {
    update({
      expandedAll: state.expandedAll.includes(projectId)
        ? state.expandedAll.filter((id) => id !== projectId)
        : [...state.expandedAll, projectId],
    });
  }, [state.expandedAll, update]);
  const toggleQuietOpen = useCallback(() => update({ quietOpen: !state.quietOpen }), [state.quietOpen, update]);
  const setProjectOrder = useCallback((order: string[]) => update({ order }), [update]);

  return {
    detail: current.detail,
    focus: current.focus,
    setDetail,
    setFocus,
    scope: current.scope,
    setScope,
    filtersOpen: current.filtersOpen,
    toggleFilters,
    expandedProjectIds,
    toggleProject,
    ensureExpanded,
    collapseAll,
    expandAll,
    activeGroupExpanded,
    toggleActiveGroup,
    showAllProjectIds,
    toggleShowAll,
    quietOpen: state.quietOpen,
    toggleQuietOpen,
    projectOrder: state.order,
    setProjectOrder,
  };
}
