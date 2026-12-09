import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Archive, Bot, ChevronDown, ChevronRight, Folder, LayoutList, ListChecks, MessageSquare, MessagesSquare, Plus, Search, PanelLeftClose, SlidersHorizontal, Trash2, X, type LucideIcon } from 'lucide-react';
import type { NavProject, NavChat, NavFilter, NavDetail, NavSelectChat } from './types';
import {
  activeChats, attentionCounts, disambiguatedTitles, voiceChatNumbers, filterChats, filterProjects, isQuietProject, managerChatOf, matchChat,
  moveBefore, moveInOrder, orderProjects, placeSubset, projectRows,
} from './nav-model';
import {
  HARNESS_CHIPS, HARNESS_SCOPES, NAV_SCOPES, NO_CHIPS, RECENCY_CHIPS, STATE_CHIPS,
  activeChipCount, chipChats, nextScope, pinnedFirst, recencyBucket, scopeGroups, scopeRooms,
  type NavScope, type ScopeChips, type StateChip,
} from './scope-model';
import ProjectGroup, { type AgentWake } from './ProjectGroup';
import ChatRow from './ChatRow';
import JumpStrip, { type JumpKind } from './JumpStrip';
import ActiveGroup from './ActiveGroup';
import ManagerRow from './ManagerRow';
import MessageSearchResults from './MessageSearchResults';
import { CHIP_BASE, chipClass } from './chip-style';
import RoomsGroup from '../../rooms/RoomsGroup';
import type { RoomSummary, TrashedRoom, WakeStateKind } from '../../../lib/types';

export interface ChatNavigatorProps {
  projects: NavProject[];
  archivedCount: number;
  filter: NavFilter;
  onFilterChange: (filter: NavFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
  now: number;
  selectedChatKey?: string;
  expandedProjectIds: ReadonlySet<string>;
  onToggleProject: (projectId: string) => void;
  onSelectChat: NavSelectChat;
  onMenuChat?: (chat: NavChat, event: React.MouseEvent | React.KeyboardEvent) => void;
  /** A terminal row's close button (ends the shell; the caller confirms a
   *  running command). Hidden in select mode, like the row menu. */
  onCloseTerminal?: (chat: NavChat) => void;
  /** The top "New chat" dashed button -- current/default project, caller decides.
   *  `anchor` is the clicked button, for a harness menu to open beside it. */
  onNewChat: (anchor: HTMLElement) => void;
  /** A project group's own "+" -- new chat scoped to that project. */
  onNewProjectChat: (projectId: string, anchor: HTMLElement) => void;
  onNewProject: () => void;
  /** Absent in a phone sheet: the sheet has its own Close. */
  onCollapse?: () => void;
  /** List density -- drives ChatRow/ProjectGroup rendering. */
  detail: NavDetail;
  /** Opens the "View" menu (density, focus toggle, collapse/expand all) beside the clicked button. */
  onOpenViewMenu: (anchor: HTMLElement) => void;
  /** NavChat.keys of the chats open in a chat-panel tab, in tab order. */
  openChatKeys: string[];
  /** The Active group's own expand state (useChatNavView). */
  activeGroupExpanded: boolean;
  onToggleActiveGroup: () => void;
  /** A tab was picked in the strip (or a chat in Ctrl+K): bring this chat's row IN ITS
   *  PROJECT GROUP into view, expanding a collapsed project first. `projectId` instead
   *  brings that project's group into view (a Ctrl+K project pick). A new `nonce` asks
   *  again; a pick made in this list sends none, so the list never jumps under a click. */
  revealRequest?: NavRevealRequest;
  /** Deletes chats picked in select mode, AFTER the in-place confirm. Absent = no
   *  "Select chats" button. */
  onDeleteChats?: (chats: NavChat[]) => void;
  /** The General Manager row's click (ManagerRow): open the GM chat or make one. Absent = no row. */
  onAskManager?: () => void;
  /** Projects listing every chat ("Show N more" pressed) and its toggle. Absent = no cap. */
  showAllProjectIds?: ReadonlySet<string>;
  onToggleShowAll?: (projectId: string) => void;
  /** The "Quiet projects" fold (projects with no chat in 7 days). Absent toggle = no fold. */
  quietOpen?: boolean;
  onToggleQuietOpen?: () => void;
  /** The owner's project order (nav-model#orderProjects) and its writer. Absent writer = no reorder. */
  projectOrder?: readonly string[];
  onReorderProjects?: (order: string[]) => void;
  /** The ROOMS group after AGENTS (shared conversations of agents). Absent `onNewRoom` or `onSelectRoom` = no group. */
  rooms?: RoomSummary[];
  selectedRoomSlug?: string | null;
  onSelectRoom?: (slug: string) => void;
  onNewRoom?: () => void;
  /** Deleted rooms for the Rooms tab's "Recently deleted" fold, Restore, and the server's refusal text. */
  trashedRooms?: TrashedRoom[];
  onRestoreRoom?: (name: string) => void;
  restoringRoom?: boolean;
  restoreRoomError?: string;
  /** Shown at the top of the list while the Needs me chip is ON, on any tab (NeedsYouLine: tasks and threads, not chats). */
  needsYouLine?: ReactNode;
  /** The selected scope tab and its writer (useChatNavView, saved on the server). */
  scope: NavScope;
  onScopeChange: (scope: NavScope) => void;
  /** The sliders button: the Harness and Recency chips are shown (open on desktop, closed on a phone). */
  filtersOpen: boolean;
  onToggleFilters: () => void;
  /** Agent slugs whose wake-ups are paused (the Agents tab's Paused chip). */
  pausedAgentIds?: ReadonlySet<string>;
  /** Each agent's wake state by slug (GET /api/agents/wake-state); an agent not in it has no wake-ups.
   *  Absent = not loaded yet: the bands show no wake button. */
  agentWakes?: ReadonlyMap<string, WakeStateKind>;
  /** An agent band's wake button (ProjectGroup#onWake). */
  onAgentWake?: (slug: string, wake: AgentWake) => void;
  /** Workspace ids marked private (the Workspaces tab's Private chip). */
  privateProjectIds?: ReadonlySet<string>;
  /** Workspace ids hidden from the panel (listed only under the Workspaces tab's Hidden chip) and pinned to its top. */
  hiddenProjectIds?: ReadonlySet<string>;
  pinnedProjectIds?: ReadonlySet<string>;
  /** The "..." button of an Agent or Workspace group's band, and of a Room row (ScopeMenus). Absent = no button. */
  onMenuProject?: (project: NavProject, anchor: HTMLElement) => void;
  onMenuRoom?: (room: RoomSummary, anchor: HTMLElement) => void;
}

export type NavRevealRequest = { key: string; nonce: number } | { projectId: string; nonce: number };

const ROW_SELECTOR = '[data-chat-key]';

const NO_ORDER: readonly string[] = [];

/** How long the jump outline stays (index.css#nav-row-flash runs 1.2s). */
const FLASH_MS = 1300;
/** The pending outline-removal timer of each row a jump landed on. */
const flashTimers = new WeakMap<HTMLElement, number>();

/** The General Manager chat as a one-chat project, for counting (it sits in its own row). */
const listedGmProject = (gm: NavChat): NavProject => ({ id: gm.projectId, name: '', kind: 'general', chats: [gm] });

const BAR_BUTTON = "touch-compact relative before:absolute before:content-[''] before:-inset-px rounded-md px-1.5 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]";

const SCOPE_ICONS: Record<NavScope, LucideIcon> = { chats: MessageSquare, agents: Bot, rooms: MessagesSquare, workspaces: Folder };


/** The Chats tab's state chip a NavFilter stands for ('unread' and 'open' have no chip any more). */
const chatsStateOf = (filter: NavFilter): StateChip | null => (filter === 'running' || filter === 'pinned' || filter === 'archived' ? filter : null);

const SECTION_HEADING = 'mt-3 px-1.5 text-micro font-semibold uppercase tracking-wide text-fg-muted';

/** The expanded left pane: Projects > Chats, exactly as mock D. Pure -- all data and callbacks via props. */
export default function ChatNavigator({
  projects,
  archivedCount,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  now,
  selectedChatKey,
  expandedProjectIds,
  onToggleProject,
  onSelectChat,
  onMenuChat,
  onCloseTerminal,
  onNewChat,
  onNewProjectChat,
  onNewProject,
  onCollapse,
  detail,
  onOpenViewMenu,
  openChatKeys,
  activeGroupExpanded,
  onToggleActiveGroup,
  revealRequest,
  onDeleteChats,
  onAskManager,
  showAllProjectIds,
  onToggleShowAll,
  quietOpen = false,
  onToggleQuietOpen,
  projectOrder = NO_ORDER,
  onReorderProjects,
  rooms,
  selectedRoomSlug,
  onSelectRoom,
  onNewRoom,
  trashedRooms,
  onRestoreRoom,
  restoringRoom,
  restoreRoomError,
  needsYouLine,
  scope,
  onScopeChange,
  filtersOpen,
  onToggleFilters,
  pausedAgentIds,
  agentWakes,
  onAgentWake,
  privateProjectIds,
  hiddenProjectIds,
  pinnedProjectIds,
  onMenuProject,
  onMenuRoom,
}: ChatNavigatorProps) {
  const searchId = useId();
  const tabsId = useId();
  const panelId = `${tabsId}-panel`;
  const tabId = (key: NavScope) => `${tabsId}-tab-${key}`;
  // Needs me, harness, recency and (outside Chats, whose state chip IS `filter`) the state chip.
  // Needs me is kept across tabs; the rest start fresh on a new tab (the mock's rule).
  const [chips, setChips] = useState<ScopeChips>(NO_CHIPS);
  // One search box per tab: the live text is the `query` prop (the active tab's), the other
  // tabs' text waits here until the tab is picked again.
  const [savedQueries, setSavedQueries] = useState<Partial<Record<NavScope, string>>>({});
  const roomsShown = !!(onNewRoom && onSelectRoom);
  const scopes = NAV_SCOPES.filter((s) => s.key !== 'rooms' || roomsShown);
  // Select mode: null = off, else the NavChat.keys checked. Keys, not chats, so a
  // list refresh never holds a stale row; a key the list no longer has drops out
  // when the selection is resolved below.
  const [checkedKeys, setCheckedKeys] = useState<ReadonlySet<string> | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const confirmBulkRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmingDelete) confirmBulkRef.current?.focus(); }, [confirmingDelete]);
  const listRef = useRef<HTMLDivElement>(null);
  // The nonce still to be served. Kept across renders because a collapsed project
  // has no row to scroll to until the expand it asks for has rendered.
  const pendingReveal = useRef<NavRevealRequest | null>(null);
  const servedNonce = useRef<number | null>(null);
  const openSet = useMemo(() => new Set(openChatKeys), [openChatKeys]);
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  // The group a chat is listed in names it (an agent's chats say the agent, not General).
  const owningNames = useMemo(() => new Map(projects.flatMap((p) => p.chats.map((c) => [c.key, p.name] as const))), [projects]);
  const projectColors = useMemo(() => new Map(projects.map((p) => [p.id, p.color])), [projects]);
  // Over the WHOLE list, not the filtered one, so a row's suffix does not change
  // with the filter or the search (chat UX F).
  const displayTitles = useMemo(() => disambiguatedTitles(projects), [projects]);
  const voiceNumbers = useMemo(() => voiceChatNumbers(projects), [projects]);
  // The Active group follows the same filter and search as the project groups
  // (one rule, nav-model#filterChats) and is hidden when that leaves nothing.
  // The General Manager has its own row on top (ManagerRow) under every filter and
  // search, so its chat is left out of Active and the chat list there: one place on screen.
  // The Agents tab has no Chief row: its Chief group lists every Chief chat.
  const listedManager = useMemo(() => managerChatOf(projects), [projects]);
  const manager = onAskManager ? listedManager : null;
  const listProjects = useMemo(
    () => (manager && scope === 'chats' ? projects.map((p) => ({ ...p, chats: p.chats.filter((c) => c.key !== manager.key) })) : projects),
    [projects, manager, scope],
  );
  const keepOut = useMemo(() => new Set([...openChatKeys, ...(selectedChatKey ? [selectedChatKey] : [])]), [openChatKeys, selectedChatKey]);
  const agentProjects = useMemo(() => listProjects.filter((p) => p.kind === 'agent'), [listProjects]);
  const workspaceProjects = useMemo(() => listProjects.filter((p) => p.kind !== 'agent'), [listProjects]);
  // The Chats tab's state chip IS the navigator's `filter` (so 'archived' and the rest keep
  // their one wiring); the other tabs keep theirs in `chips`.
  const effective: ScopeChips = scope === 'chats' ? { ...chips, state: chatsStateOf(filter) } : chips;
  const queryOf = (s: NavScope) => (s === scope ? query : savedQueries[s] ?? '');
  // The Chats tab lists every chat, newest first; a terminal only when the Terminal chip asks (the
  // workspace groups keep their terminals).
  const chatsFor = (q: string, c: ScopeChips, f: NavFilter) => chipChats(
    filterProjects(listProjects, f, q, openSet)
      .flatMap((p) => p.chats)
      .filter((ch) => c.harness === 'terminal' || ch.harness !== 'terminal'),
    c, now,
  ).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const groupsFor = (list: NavProject[], q: string, c: ScopeChips, f: NavFilter) => scopeGroups(list, c, {
    filter: f, query: q, openKeys: openSet, now, keepKeys: keepOut, pausedIds: pausedAgentIds, privateIds: privateProjectIds,
    // Hiding is a workspace flag: the Agents tab passes none.
    hiddenIds: list === workspaceProjects ? hiddenProjectIds : undefined,
  });
  // A tab's count: its own search text and the Needs me toggle, without the other chips.
  const countOf = (s: NavScope, c: ScopeChips): number => {
    const q = queryOf(s);
    if (s === 'chats') return chatsFor(q, c, 'all').length;
    if (s === 'agents') return groupsFor(agentProjects, q, c, 'all').length;
    if (s === 'rooms') return scopeRooms(rooms ?? [], q, c, now).length;
    return groupsFor(workspaceProjects, q, c, 'all').length;
  };
  const needsCount = countOf(scope, { ...NO_CHIPS, needs: true });
  const chatsList = scope === 'chats' ? chatsFor(query, effective, filter) : [];
  const active = scope === 'chats'
    ? chipChats(filterChats(activeChats(listProjects, openChatKeys, now), filter, query, openSet, projectNames), effective, now)
    : [];
  // A filter, a chip or a search NARROWS the list: then every hit is shown -- no 5-row cap,
  // no Quiet projects fold (review finding H2).
  const narrowed = filter !== 'all' || query.trim() !== '' || chips.needs || chips.state !== null || chips.harness !== null || chips.recency !== null;
  const capToggle = narrowed ? undefined : onToggleShowAll;
  // Every chat stays in its project; the Active group shows COPIES (findability,
  // 2026-11-06 -- the "listed once" rule D11 reversed: a chat never leaves the place
  // spatial memory put it).
  const rowsOf = (project: NavProject) => projectRows(project.chats, {
    expanded: expandedProjectIds.has(project.id),
    showAll: !capToggle || (showAllProjectIds?.has(project.id) ?? false),
    selectedKey: selectedChatKey,
    openKeys: openSet,
  }).rows;
  useEffect(() => {
    if (revealRequest && revealRequest.nonce !== servedNonce.current) {
      servedNonce.current = revealRequest.nonce;
      pendingReveal.current = revealRequest;
    }
    const want = pendingReveal.current;
    if (!want) return;
    // The General Manager chat has no project-group row (it sits in its own row on
    // top): reveal that row, and expand nothing.
    if ('key' in want && want.key === manager?.key) {
      pendingReveal.current = null;
      listRef.current?.querySelector('[data-testid="manager-row"]')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const project = 'projectId' in want
      ? projects.find((p) => p.id === want.projectId)
      : projects.find((p) => p.chats.some((c) => c.key === want.key));
    const projectId = project?.id;
    if (projectId === undefined) { pendingReveal.current = null; return; }
    // A project's group lives in its own tab: go there first (the request stays pending).
    if ('projectId' in want) {
      const home: NavScope = project?.kind === 'agent' ? 'agents' : 'workspaces';
      if (scope !== home) { onScopeChange(home); return; }
    }
    const findRow = (key: string) => [...(listRef.current?.querySelectorAll('[data-nav-place="project"] [data-chat-key], [data-nav-place="flat"] [data-chat-key]') ?? [])]
      .find((el) => el.getAttribute('data-chat-key') === key);
    // A collapsed project already lists the chat on screen and every chat that needs
    // you (nav-model#projectRows): reveal it there, without opening (and persisting)
    // the project. Only a chat the collapsed project does not list expands it. The Chats
    // tab has no project groups: it only scrolls to the chat's row.
    const groupsShown = scope === 'agents' || scope === 'workspaces';
    if (groupsShown && !expandedProjectIds.has(projectId) && ('projectId' in want || !findRow(want.key))) { onToggleProject(projectId); return; }
    pendingReveal.current = null;
    const target = 'projectId' in want
      ? [...(listRef.current?.querySelectorAll('[data-project-id]') ?? [])]
        .find((el) => el.getAttribute('data-project-id') === projectId)
      : findRow(want.key);
    // Absent while expanded = hidden by the current filter or search; respect it.
    target?.scrollIntoView({ block: 'nearest' });
  });
  // The Agents tab keeps the agent groups where the adapter put them; the Workspaces tab
  // follows the owner's fixed order (phase 2), then the Quiet projects fold: only while
  // nothing narrows the list -- a search, a filter or a chip must show every hit in place.
  const agentGroups = scope === 'agents' ? groupsFor(agentProjects, query, effective, filter) : [];
  const ordered = scope === 'workspaces' ? pinnedFirst(orderProjects(groupsFor(workspaceProjects, query, effective, filter), projectOrder), pinnedProjectIds) : [];
  const foldable = !!onToggleQuietOpen && !narrowed;
  // A pinned workspace is never folded into Quiet projects: the owner put it on top.
  const quiet = foldable ? ordered.filter((p) => !pinnedProjectIds?.has(p.id) && isQuietProject(p, now, keepOut)) : [];
  const quietIds = new Set(quiet.map((p) => p.id));
  const filtered = ordered.filter((p) => !quietIds.has(p.id));
  const shownProjects = scope === 'agents' ? agentGroups : quietOpen ? [...filtered, ...quiet] : filtered;
  // Reordering works among the projects ON SCREEN, so an Alt+Up never swaps with a
  // project the owner cannot see -- and those keep their saved slots (review H1).
  const reorder = (next: string[]) => {
    onReorderProjects?.(placeSubset(orderProjects(listProjects, projectOrder).map((p) => p.id), next));
  };
  const visibleIds = filtered.map((p) => p.id);
  const onMoveProject = onReorderProjects ? (id: string, delta: number) => reorder(moveInOrder(visibleIds, id, delta)) : undefined;
  const onDropProject = onReorderProjects ? (id: string, beforeId: string) => reorder(moveBefore(visibleIds, id, beforeId)) : undefined;

  // The jump strip (AC8): the next row that needs you, in its PROJECT (or the GM
  // row) -- never its copy in the Active group -- cycling, focused and outlined.
  // Counted over what the filter and search leave on screen, so every count can be
  // jumped to (review M4); the GM row is always on screen.
  const counts = attentionCounts(scope === 'chats'
    ? [{ id: ':list', name: '', kind: 'general', chats: chatsList }, ...(manager ? [listedGmProject(manager)] : [])]
    : shownProjects);
  const jumpCursor = useRef<Partial<Record<JumpKind, number>>>({});
  const jump = (kind: JumpKind) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-attention]') ?? [])]
      .filter((el) => !el.closest('[role="group"][aria-label="Active chats"]'))
      .filter((el) => kind === 'any' || el.getAttribute('data-attention') === kind);
    if (rows.length === 0) return;
    const i = ((jumpCursor.current[kind] ?? -1) + 1) % rows.length;
    jumpCursor.current[kind] = i;
    const row = rows[i];
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
    row.classList.remove('nav-row-flash');
    void row.offsetWidth; // restart the outline animation on a second jump to the same row
    row.classList.add('nav-row-flash');
    // Removed after it plays: with reduced motion the outline is static and would stay.
    // One timer per row: a stale one from an earlier jump must not clear a fresh outline.
    window.clearTimeout(flashTimers.get(row));
    flashTimers.set(row, window.setTimeout(() => row.classList.remove('nav-row-flash'), FLASH_MS));
  };
  const onAsideKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.altKey && e.shiftKey && e.key === 'ArrowDown') { e.preventDefault(); jump('any'); }
  };
  // The GM row is itself a hit when the search names the General Manager chat.
  const managerHit = !!manager && query.trim() !== '' && !!matchChat(query, manager, projectNames.get(manager.projectId) ?? '');
  const hasQuery = query.trim() !== '';
  const listEmpty = scope === 'chats' ? active.length === 0 && chatsList.length === 0 && !managerHit
    : scope === 'agents' ? agentGroups.length === 0
    : scope === 'workspaces' ? filtered.length === 0 && quiet.length === 0
    : false;
  const noMatch = narrowed && listEmpty;

  const checkedChats = checkedKeys
    ? projects.flatMap((p) => p.chats).filter((c) => checkedKeys.has(c.key))
    : [];
  const leaveSelect = () => { setCheckedKeys(null); setConfirmingDelete(false); };
  const toggleChecked = (chat: NavChat) => {
    if (chat.harness === 'terminal') return;
    setConfirmingDelete(false);
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(chat.key)) next.delete(chat.key); else next.add(chat.key);
      return next;
    });
  };
  // Only rows ON SCREEN: a collapsed group's idle chats, a capped project's hidden
  // ones and a closed fold's are never swept into a delete.
  const checkAllVisible = () => {
    const visible = [
      ...(manager && scope === 'chats' ? [manager] : []),
      ...(activeGroupExpanded ? active : []),
      ...chatsList,
      ...shownProjects.flatMap(rowsOf),
    ].filter((c) => c.harness !== 'terminal');
    setConfirmingDelete(false);
    setCheckedKeys(new Set(visible.map((c) => c.key)));
  };
  const rowSelect = checkedKeys ? toggleChecked : onSelectChat;
  const rowMenu = checkedKeys ? undefined : onMenuChat;
  const rowCloseTerminal = checkedKeys ? undefined : onCloseTerminal;
  const checkedCount = checkedChats.length;
  // An empty search may be empty only because the hits are archived (hidden
  // outside the Archived view); say so rather than imply nothing exists.
  const archivedMatches = noMatch && hasQuery && scope === 'chats' && filter !== 'archived'
    ? projects.reduce((n, p) => n + p.chats.filter((c) => c.archived && matchChat(query, c, p.name)).length, 0)
    : 0;

  // Keyboard: Down from the search box enters the visible rows (DOM order, so the
  // Active group first), Up/Down move between them, Up from the first row returns
  // to the box; Enter in the box opens the first visible row. A row's own Enter
  // (ChatRow) opens the row it is on.
  const visibleRows = () => [...(listRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? [])];
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'Enter') return;
    const first = visibleRows()[0];
    if (!first) return;
    e.preventDefault();
    if (e.key === 'ArrowDown') first.focus();
    else first.click();
  };
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const row = e.target as HTMLElement;
    if (!row.matches(ROW_SELECTOR)) return;
    const rows = visibleRows();
    const i = rows.indexOf(row);
    e.preventDefault();
    if (e.key === 'ArrowDown') rows[Math.min(i + 1, rows.length - 1)].focus();
    else if (i > 0) rows[i - 1].focus();
    else document.getElementById(searchId)?.focus();
  };

  // Agent groups are neither reordered nor part of the reorder list.
  const isAgentGroup = (p: NavProject) => p.kind === 'agent';
  const renderProject = (project: NavProject) => (
    <ProjectGroup
      displayTitles={displayTitles}
      voiceNumbers={voiceNumbers}
      key={project.id}
      project={project}
      expanded={expandedProjectIds.has(project.id)}
      onToggle={() => onToggleProject(project.id)}
      selectedChatKey={selectedChatKey}
      now={now}
      onSelectChat={rowSelect}
      onMenuChat={rowMenu}
      onCloseTerminal={rowCloseTerminal}
      onNewChat={onNewProjectChat}
      onMenuProject={project.kind === 'general' ? undefined : onMenuProject}
      wake={project.kind === 'agent' && agentWakes ? agentWakes.get(project.id) ?? 'none' : undefined}
      onWake={onAgentWake}
      checkedChatKeys={checkedKeys ?? undefined}
      detail={detail}
      openChatKeys={openSet}
      showAll={showAllProjectIds?.has(project.id) ?? false}
      onToggleShowAll={capToggle}
      onMoveProject={quietIds.has(project.id) || isAgentGroup(project) ? undefined : onMoveProject}
      onDropProject={quietIds.has(project.id) || isAgentGroup(project) ? undefined : onDropProject}
    />
  );

  const changeScope = (next: NavScope) => {
    if (next === scope) return;
    setSavedQueries((prev) => ({ ...prev, [scope]: query }));
    onQueryChange(savedQueries[next] ?? '');
    setChips({ ...NO_CHIPS, needs: chips.needs });
    if (filter !== 'all') onFilterChange('all');
    onScopeChange(next);
  };
  const onTabsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const next = nextScope(scope, e.key, scopes.map((s) => s.key));
    if (!next) return;
    e.preventDefault();
    changeScope(next);
    document.getElementById(tabId(next))?.focus();
  };
  const toggleState = (key: StateChip) => {
    const next = effective.state === key ? null : key;
    if (scope === 'chats') onFilterChange(next === null ? 'all' : (next as NavFilter));
    else setChips((c) => ({ ...c, state: next }));
  };
  const clearChips = () => { setChips(NO_CHIPS); if (filter !== 'all') onFilterChange('all'); };
  const anyChip = chips.needs || effective.state !== null || chips.harness !== null || chips.recency !== null;
  const hiddenChipCount = activeChipCount(chips);
  const countChips: ScopeChips = { ...NO_CHIPS, needs: chips.needs };
  // The Chats tab's list under Today / This week / Earlier headings (the list is newest first).
  const buckets = chatsList.reduce<{ label: string; chats: NavChat[] }[]>((acc, c) => {
    const label = recencyBucket(c.updatedAt, now);
    const last = acc[acc.length - 1];
    if (last?.label === label) last.chats.push(c); else acc.push({ label, chats: [c] });
    return acc;
  }, []);

  return (
    <aside onKeyDown={onAsideKeyDown} className="flex flex-col h-full min-h-0 bg-surface border-r border-line">
      {/* Calm redesign: a sentence-case "Chats" heading with its icon actions;
          "+" here starts a new chat (the harness menu), and a new PROJECT moved
          to the footer beside Archived. */}
      <div className="flex items-center gap-1 px-3 pt-3 pb-2">
        {/* In a phone sheet (no onCollapse) the sheet's own title already says
            "Chats"; the heading stays for a screen reader only. */}
        <h2 className={`text-body font-semibold text-fg mr-auto ${onCollapse ? '' : 'sr-only'}`}>Chats</h2>
        {!onCollapse && <span className="mr-auto" aria-hidden="true" />}
        {/* The sliders open and close the Harness and Recency chips (closed by default on a
            phone); a count shows while they are closed and a chip in them is on. */}
        <button
          type="button"
          onClick={onToggleFilters}
          aria-label={`${filtersOpen ? 'Hide' : 'Show'} harness and recency filters`}
          aria-expanded={filtersOpen}
          title="Harness and recency filters"
          className="touch-compact relative before:absolute before:content-[''] before:-inset-px grid place-items-center text-fg-muted hover:text-fg-2 rounded-md p-1 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          {!filtersOpen && hiddenChipCount > 0 && (
            <span className="absolute top-0.5 right-0.5 min-w-3.5 h-3.5 px-0.5 rounded-full bg-accent text-on-accent font-mono text-micro leading-none flex items-center justify-center text-center">{hiddenChipCount}</span>
          )}
        </button>
        <button
          type="button"
          onClick={(e) => onOpenViewMenu(e.currentTarget)}
          aria-label="List view options"
          title="List view options"
          className="touch-compact relative before:absolute before:content-[''] before:-inset-px grid place-items-center text-fg-muted hover:text-fg-2 rounded-md p-1 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <LayoutList className="w-3.5 h-3.5" />
        </button>
        {onDeleteChats && (
          <button
            type="button"
            onClick={() => (checkedKeys ? leaveSelect() : setCheckedKeys(new Set()))}
            aria-label="Select chats"
            aria-pressed={checkedKeys !== null}
            title="Select chats to delete"
            className={`touch-compact relative before:absolute before:content-[''] before:-inset-px grid place-items-center rounded-md p-1 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
              checkedKeys ? 'text-accent' : 'text-fg-muted hover:text-fg-2'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => onNewChat(e.currentTarget)}
          aria-label="New chat"
          title="New chat"
          className="touch-compact relative before:absolute before:content-[''] before:-inset-px grid place-items-center text-fg-muted hover:text-fg-2 rounded-md p-1 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Collapse projects (Ctrl B)"
            title="Collapse projects (Ctrl B)"
            className="touch-compact relative before:absolute before:content-[''] before:-inset-px grid place-items-center text-fg-muted hover:text-fg-2 rounded-md p-1 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Scope tabs: one kind of thing at a time, icon over label, with its count. */}
      <div
        role="tablist"
        aria-label="Scope"
        onKeyDown={onTabsKeyDown}
        style={{ gridTemplateColumns: `repeat(${scopes.length}, minmax(0, 1fr))` }}
        className="grid gap-1 px-3 pb-1.5"
      >
        {scopes.map(({ key, label }) => {
          const Icon = SCOPE_ICONS[key];
          const selected = key === scope;
          return (
            <button
              key={key}
              id={tabId(key)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => changeScope(key)}
              className={`touch-compact coarse:min-h-11 flex flex-col items-center justify-center gap-0.5 min-w-0 rounded-lg border px-1 py-1 text-micro focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                selected
                  ? 'bg-surface-2 border-line-strong text-fg font-semibold'
                  : 'border-transparent text-fg-muted hover:bg-[var(--nav-hover-bg)] hover:text-fg-2'
              }`}
            >
              <span className="flex items-center gap-1">
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="font-mono tabular-nums">{countOf(key, countChips)}</span>
              </span>
              <span className="max-w-full truncate">{label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-2 px-3 pb-2">
        <label
          htmlFor={searchId}
          className="h-8 coarse:h-auto rounded-lg border border-line bg-bg flex items-center gap-2 px-2.5 text-fg-muted focus-within:border-[var(--border-focus)]"
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <input
            id={searchId}
            type="text"
            aria-label={`Search ${scope}`}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={`Search ${scope}`}
            className="flex-1 min-w-0 self-stretch coarse:min-h-11 bg-transparent outline-none text-body coarse:text-base text-fg placeholder:text-fg-muted"
          />
        </label>

        {/* Chips (calm redesign): quiet pills that wrap; the pressed one is the raised
            surface, never a neon fill. Needs me is on every tab; the state chips are the tab's own. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={chips.needs}
            onClick={() => setChips((c) => ({ ...c, needs: !c.needs }))}
            title="Unread chats and agent questions"
            className={`${CHIP_BASE} ${chips.needs ? 'bg-fg text-bg border-fg' : 'border-line text-fg-2 hover:bg-surface-2'}`}
          >
            <span aria-hidden="true" className="w-2 h-2 rounded-full bg-current" />
            Needs me{' '}
            <span className="font-mono tabular-nums opacity-70">{needsCount}</span>
          </button>
          {STATE_CHIPS[scope].map(({ key, label }) => (
            <button key={key} type="button" aria-pressed={effective.state === key} onClick={() => toggleState(key)} className={chipClass(effective.state === key)}>
              {label}
            </button>
          ))}
          {anyChip && (
            <button type="button" onClick={clearChips} className={`${CHIP_BASE} border-dashed border-line text-fg-muted hover:bg-surface-2`}>
              <X className="w-3 h-3" aria-hidden="true" />
              Clear
            </button>
          )}
        </div>
        {filtersOpen && (
          <>
            {HARNESS_SCOPES.includes(scope) && (
              <div role="group" aria-label="Harness" className="flex flex-wrap items-center gap-1.5">
                <span aria-hidden="true" className="w-14 shrink-0 text-micro font-semibold uppercase tracking-wide text-fg-muted">Harness</span>
                {HARNESS_CHIPS.map(({ key, label }) => (
                  <button key={key} type="button" aria-pressed={chips.harness === key} onClick={() => setChips((c) => ({ ...c, harness: c.harness === key ? null : key }))} className={chipClass(chips.harness === key)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            <div role="group" aria-label="Recency" data-testid="scope-recency" className="flex flex-wrap items-center gap-1.5">
              <span aria-hidden="true" className="w-14 shrink-0 text-micro font-semibold uppercase tracking-wide text-fg-muted">Recency</span>
              {RECENCY_CHIPS.filter(({ key }) => scope !== 'rooms' || key !== 'quiet').map(({ key, label }) => (
                <button key={key} type="button" aria-pressed={chips.recency === key} onClick={() => setChips((c) => ({ ...c, recency: c.recency === key ? null : key }))} className={chipClass(chips.recency === key)}>
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {scope !== 'rooms' && <JumpStrip counts={counts} onJump={jump} />}

      <div
        ref={listRef}
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(scope)}
        onKeyDown={onListKeyDown}
        className="flex-1 min-h-0 overflow-y-auto px-2 pb-2"
      >
        {chips.needs && needsYouLine}
        {scope === 'chats' && onAskManager && (
          <ManagerRow
            manager={manager}
            now={now}
            selected={!!manager && manager.key === selectedChatKey}
            onAskManager={onAskManager}
            onSelect={rowSelect}
            onMenu={rowMenu}
            checked={checkedKeys && manager ? checkedKeys.has(manager.key) : undefined}
          />
        )}
        {noMatch && scope !== 'rooms' && (
          <div className="px-2 py-4 text-cap text-fg-muted">
            <p>{hasQuery ? `No ${scope} match "${query.trim()}"` : 'Nothing matches these filters'}</p>
            {archivedMatches > 0 && (
              <button
                type="button"
                onClick={() => onFilterChange('archived')}
                className="mt-1 underline hover:text-fg-2 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
              >
                {archivedMatches === 1 ? '1 archived chat matches' : `${archivedMatches} archived chats match`} - show archived
              </button>
            )}
          </div>
        )}
        {scope === 'chats' && active.length > 0 && (
          <ActiveGroup
            displayTitles={displayTitles}
            voiceNumbers={voiceNumbers}
            chats={active}
            expanded={activeGroupExpanded}
            onToggle={onToggleActiveGroup}
            selectedChatKey={selectedChatKey}
            openChatKeys={openSet}
            projectNames={projectNames}
            projectColors={projectColors}
            now={now}
            onSelectChat={rowSelect}
            onMenuChat={rowMenu}
            onCloseTerminal={rowCloseTerminal}
            onNewChat={onNewProjectChat}
            detail={detail}
            checkedChatKeys={checkedKeys ?? undefined}
          />
        )}
        {scope === 'chats' && buckets.map(({ label, chats }) => (
          <section key={label} aria-label={label}>
            <h3 className={SECTION_HEADING}>{label}</h3>
            <div data-nav-place="flat" className="flex flex-col gap-0.5 mt-0.5">
              {chats.map((chat) => (
                <ChatRow
                  key={chat.key}
                  chat={chat}
                  selected={chat.key === selectedChatKey}
                  open={openSet.has(chat.key)}
                  now={now}
                  onSelect={rowSelect}
                  onMenu={rowMenu}
                  onCloseTerminal={rowCloseTerminal}
                  detail={detail}
                  checked={checkedKeys?.has(chat.key)}
                  projectName={owningNames.get(chat.key)}
                  displayTitle={displayTitles.get(chat.key)}
                  voiceNumber={voiceNumbers.get(chat.key)}
                />
              ))}
            </div>
          </section>
        ))}
        {scope === 'agents' && agentGroups.length > 0 && (
          <section aria-label="Agents" data-testid="agents-section">
            {agentGroups.map((project) => renderProject(project))}
          </section>
        )}
        {/* The Closed chip lists the closed rooms without a second click (RoomsGroup keeps them behind a toggle otherwise). */}
        {scope === 'rooms' && onNewRoom && onSelectRoom && (
          <RoomsGroup
            key={effective.state === 'closed' || effective.state === 'archived' ? effective.state : 'rooms'}
            rooms={scopeRooms(rooms ?? [], query, effective, now)}
            selectedSlug={selectedRoomSlug}
            onSelect={onSelectRoom}
            onNew={onNewRoom}
            showClosed={effective.state === 'closed' || effective.state === 'archived'}
            onMenuRoom={onMenuRoom}
            trash={trashedRooms}
            onRestore={onRestoreRoom}
            restoring={restoringRoom}
            restoreError={restoreRoomError}
          />
        )}
        {scope === 'workspaces' && filtered.map((project) => renderProject(project))}
        {scope === 'workspaces' && quiet.length > 0 && (
          <button
            type="button"
            onClick={onToggleQuietOpen}
            aria-expanded={quietOpen}
            className="flex items-center gap-1.5 w-full mt-3 px-1.5 py-2 border-t border-line text-cap text-fg-muted text-left rounded-md hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            {quietOpen ? <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" /> : <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />}
            <span className="font-semibold text-fg-2">Quiet projects</span>
            <span className="font-mono tabular-nums">{quiet.length}</span>
            <span className="ml-auto text-micro">no chat in 7 days</span>
          </button>
        )}
        {scope === 'workspaces' && quietOpen && quiet.map((project) => renderProject(project))}
        {/* Full-text hits from 3 characters, below the instant title filter (Chats tab only:
            they are chat hits). Not in select mode: a click there checks a row, and these rows
            are not in the list. */}
        {scope === 'chats' && !checkedKeys && (
          <MessageSearchResults query={query} projects={projects} selectedChatKey={selectedChatKey} onSelectChat={onSelectChat} />
        )}
      </div>


      {checkedKeys ? (
        // The bulk bar takes the footer's place. Confirm swaps in where "Delete N"
        // was, so the second click needs no mouse travel.
        <div className="flex items-center gap-2 px-3 py-2 border-t border-line text-cap text-fg-muted">
          {confirmingDelete ? (
            <>
              <span className="text-fg">Delete {checkedCount} {checkedCount === 1 ? 'chat' : 'chats'}?</span>
              <button type="button" onClick={() => setConfirmingDelete(false)} className={`ml-auto ${BAR_BUTTON} hover:text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>
                Cancel
              </button>
              <button
                type="button"
                ref={confirmBulkRef}
                onClick={() => { onDeleteChats?.(checkedChats); leaveSelect(); }}
                className={`${BAR_BUTTON} font-semibold text-on-err bg-err hover:opacity-90`}
              >
                Confirm delete
              </button>
            </>
          ) : (
            <>
              <span>{checkedCount} selected</span>
              <button type="button" onClick={checkAllVisible} className={`${BAR_BUTTON} hover:text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>
                Select all
              </button>
              <button type="button" onClick={leaveSelect} className={`ml-auto ${BAR_BUTTON} hover:text-fg-2 hover:bg-[var(--nav-hover-bg)]`}>
                Done
              </button>
              <button
                type="button"
                disabled={checkedCount === 0}
                onClick={() => setConfirmingDelete(true)}
                className={`${BAR_BUTTON} inline-flex items-center gap-1 text-err hover:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)] disabled:opacity-40 disabled:pointer-events-none`}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />Delete {checkedCount}
              </button>
            </>
          )}
        </div>
      ) : (
      <div className="flex items-center justify-between px-3.5 py-2 border-t border-line text-cap text-fg-muted">
        {/* The archived view is the only way back to an archived chat (its row
            menu offers Unarchive), so the count is a toggle, not a label. */}
        <button
          type="button"
          onClick={() => {
            if (filter === 'archived') { onFilterChange('all'); return; }
            // Archived chats are chats: leave any other tab for Chats, then filter.
            changeScope('chats');
            onFilterChange('archived');
          }}
          aria-pressed={filter === 'archived'}
          title={filter === 'archived' ? 'Back to all chats' : 'Show archived chats'}
          className={`relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-1.5 coarse:min-w-11 coarse:min-h-11 coarse:px-2 rounded-md hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
            filter === 'archived' ? 'text-fg font-medium' : ''
          }`}
        >
          <Archive className="w-3.5 h-3.5" aria-hidden="true" />
          Archived <span className="font-mono tabular-nums">{archivedCount}</span>
        </button>
        <button
          type="button"
          onClick={onNewProject}
          aria-label="New project"
          className="relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-1 coarse:min-w-11 coarse:min-h-11 coarse:px-2 hover:text-fg-2 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          Project
        </button>
      </div>
      )}
    </aside>
  );
}
