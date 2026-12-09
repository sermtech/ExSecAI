// Pure rendering logic for the chat navigator. No React import, so this is
// unit-testable directly (same rule as lib/council-stream.ts and
// components/council/council-cascade.ts) -- test this file before building
// any component that reads it.
import type { NavChat, NavProject, NavFilter, ChatState, Harness } from './types';
import { GENERAL_PROJECT_ID } from '../../../lib/api/chat-projects';
import type { TerminalActivity } from '../../../lib/api/terminal';
import { numberChats } from '../../../lib/voiceChatNumber';

/** running | queued | error read as "this row deserves a second line". */
export function isLoud(chat: NavChat): boolean {
  return chat.state === 'running' || chat.state === 'queued' || chat.state === 'error';
}

export interface ProjectRollup {
  running: number;
  queued: number;
  error: number;
  unread: number;
  /** The single loudest state across the project's chats, by priority
   * error > running > queued > unread > idle. */
  loudest: ChatState;
}

/** The one priority rule -- error > running > queued > unread > idle --
 *  shared by a project's rollup and the panel-wide rollup below, so the two
 *  can never rank differently. */
function loudestOfCounts(counts: { running: number; queued: number; error: number; unread: number }): ChatState {
  if (counts.error > 0) return 'error';
  if (counts.running > 0) return 'running';
  if (counts.queued > 0) return 'queued';
  if (counts.unread > 0) return 'unread';
  return 'idle';
}

/**
 * Roll-up counts and the loudest state for a project's status dots. Archived
 * chats are excluded -- they are always hidden from the rows this rolls up,
 * so counting them would advertise a chat the list itself never shows.
 */
export function projectRollup(project: NavProject): ProjectRollup {
  const counts = { running: 0, queued: 0, error: 0, unread: 0 };
  for (const chat of project.chats) {
    if (chat.archived) continue;
    if (chat.state === 'running') counts.running += 1;
    else if (chat.state === 'queued') counts.queued += 1;
    else if (chat.state === 'error') counts.error += 1;
    else if (chat.state === 'unread') counts.unread += 1;
  }
  return { ...counts, loudest: loudestOfCounts(counts) };
}

/**
 * The loudest state across EVERY project -- the phone tab strip's "Chats"
 * button badge (Open chats' "All chats" row): there is no per-project rail.
 */
export function overallLoudest(projects: NavProject[]): ChatState {
  const counts = { running: 0, queued: 0, error: 0, unread: 0 };
  for (const project of projects) {
    const r = projectRollup(project);
    counts.running += r.running;
    counts.queued += r.queued;
    counts.error += r.error;
    counts.unread += r.unread;
  }
  return loudestOfCounts(counts);
}

function matchesFilter(chat: NavChat, filter: NavFilter, openKeys: ReadonlySet<string>): boolean {
  if (filter === 'archived') return chat.archived === true;
  if (chat.archived) return false;
  if (filter === 'all') return true;
  if (filter === 'running') return chat.state === 'running';
  if (filter === 'unread') return chat.state === 'unread';
  if (filter === 'open') return openKeys.has(chat.key);
  return chat.pinned === true; // 'pinned'
}

/** Lower-cased whitespace-separated tokens; none for an empty query. */
function queryTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export interface ChatMatch {
  /** The title starts with one of the tokens -- Ctrl+K ranks these first. */
  titlePrefix: boolean;
}

/**
 * THE ONE CHAT SEARCH, shared by the navigator's search box and the Ctrl+K
 * palette (components/chat/AGENTS.md "Search"). Every whitespace-separated
 * token must appear (case-insensitive substring) in the chat's title, its
 * preview (the first user message, as the server sends it) or its project's
 * name -- so "doct uni" finds "UNI follow-up" in project "doctoral-master".
 * An empty query matches every chat. Null = no match.
 */
export function matchChat(query: string, chat: NavChat, projectName: string): ChatMatch | null {
  const tokens = queryTokens(query);
  const title = chat.title.toLowerCase();
  const preview = (chat.preview ?? '').toLowerCase();
  const project = projectName.toLowerCase();
  for (const t of tokens) {
    if (!title.includes(t) && !preview.includes(t) && !project.includes(t)) return null;
  }
  return { titlePrefix: tokens.some((t) => title.startsWith(t)) };
}

/** Every token of a non-empty query is in the project's name (Ctrl+K's Projects group). */
export function matchProjectName(query: string, name: string): boolean {
  const tokens = queryTokens(query);
  const lower = name.toLowerCase();
  return tokens.length > 0 && tokens.every((t) => lower.includes(t));
}

/**
 * The one row-level filter rule, shared by the project groups and the Active
 * group. Archived chats are hidden under every filter except 'archived', which
 * shows ONLY them (the footer's "Archived N" opens it; it is how a chat gets
 * unarchived). 'open' keeps chats whose NavChat.key is in `openKeys` (open in
 * a chat-panel tab). `query` goes through `matchChat`; `projectNames` maps a
 * chat's projectId to the name it searches, since a flat list spans projects.
 */
export function filterChats(
  chats: NavChat[],
  filter: NavFilter,
  query: string,
  openKeys: ReadonlySet<string>,
  projectNames: ReadonlyMap<string, string>,
): NavChat[] {
  return chats.filter((chat) => keepChat(chat, filter, query, openKeys, projectNames.get(chat.projectId) ?? ''));
}

function keepChat(chat: NavChat, filter: NavFilter, query: string, openKeys: ReadonlySet<string>, projectName: string): boolean {
  return matchesFilter(chat, filter, openKeys) && matchChat(query, chat, projectName) !== null;
}

export interface ChatSearchHit {
  chat: NavChat;
  projectName: string;
}

/**
 * The Ctrl+K Chats group: non-archived chats (terminals are not chats) that
 * `matchChat` accepts, at most `limit`. An empty query lists them most recently
 * used first (`updatedAt` -- last activity for General AND workspace chats), so
 * Ctrl+K then Enter returns to the last chat; a query ranks title-prefix
 * matches above the rest, then by recency.
 */
export function searchChats(projects: NavProject[], query: string, limit: number): ChatSearchHit[] {
  const hits: (ChatSearchHit & { prefix: boolean })[] = [];
  for (const project of projects) {
    for (const chat of project.chats) {
      if (chat.archived || chat.harness === 'terminal') continue;
      const m = matchChat(query, chat, project.name);
      if (m) hits.push({ chat, projectName: project.name, prefix: m.titlePrefix });
    }
  }
  hits.sort((a, b) => Number(b.prefix) - Number(a.prefix) || (b.chat.updatedAt ?? 0) - (a.chat.updatedAt ?? 0));
  return hits.slice(0, limit).map(({ chat, projectName }) => ({ chat, projectName }));
}

/**
 * `filterChats` per project. A project with no matching chats is dropped
 * entirely rather than rendered empty -- unless nothing narrows the list.
 */
export function filterProjects(projects: NavProject[], filter: NavFilter, query: string, openKeys: ReadonlySet<string>): NavProject[] {
  const narrowed = filter !== 'all' || query.trim() !== '';
  const result: NavProject[] = [];
  for (const project of projects) {
    const chats = project.chats.filter((chat) => keepChat(chat, filter, query, openKeys, project.name));
    // Unnarrowed ("all", no query), every project stays -- a new project has no
    // chats yet and its row is where the first one is started. A filter or a
    // query drops a project left with nothing to show.
    if (chats.length > 0 || !narrowed) result.push({ ...project, chats });
  }
  return result;
}

/**
 * The Active group's id in chat_nav's persisted `collapsed` set. A colon never
 * appears in a project id ('general' or a workspace id), so it cannot collide.
 */
export const ACTIVE_GROUP_ID = ':active';

/** "Recent" for the Active group: last activity within this window. Mirror of `scripts/core/chat-activity-window.js` (pinned by nav-model.drift.test.ts). */
export const RECENT_ACTIVE_WINDOW_MS = 4 * 60 * 60 * 1000;

/**
 * The navigator's Active group, across every project: each chat open in a
 * tab (`openKeys`, in tab order), then each chat whose `updatedAt` is within
 * RECENT_ACTIVE_WINDOW_MS of `now`, newest first; live (running) chats are then
 * stably moved ahead of the rest. No duplicates; archived
 * chats never appear; an open key the list does not hold is skipped.
 *
 * `updatedAt` is the only per-chat timestamp the list carries, and it is the
 * chat's LAST ACTIVITY for both kinds: chat-store bumps a General chat on every
 * save, agent-store bumps a workspace chat on every user/assistant message
 * (`appendAgentEvent`; tool events do not) as well as on a metadata change.
 */
export function activeChats(projects: NavProject[], openKeys: readonly string[], now: number): NavChat[] {
  const byKey = new Map<string, NavChat>();
  for (const p of projects) for (const c of p.chats) if (!c.archived) byKey.set(c.key, c);
  const result: NavChat[] = [];
  const seen = new Set<string>();
  for (const key of openKeys) {
    const chat = byKey.get(key);
    if (!chat || seen.has(key)) continue;
    seen.add(key);
    result.push(chat);
  }
  const recent = [...byKey.values()]
    .filter((c) => !seen.has(c.key) && c.updatedAt !== undefined && now - c.updatedAt <= RECENT_ACTIVE_WINDOW_MS)
    .sort((a, b) => (b.updatedAt as number) - (a.updatedAt as number));
  const all = [...result, ...recent];
  return [...all.filter(isLiveChat), ...all.filter((c) => !isLiveChat(c))];
}

/**
 * Open chats' "Running elsewhere" (2026-10-28): every running agent chat
 * (isLiveChat) that is not open (`openKeys`, chat-tabs#openNavKeys), newest
 * first; archived never. Not the Active group: idle recent chats stay there.
 */
export function runningElsewhere(projects: readonly NavProject[], openKeys: readonly string[]): NavChat[] {
  const open = new Set(openKeys);
  return projects
    .flatMap((p) => p.chats)
    .filter((c) => !c.archived && isLiveChat(c) && !open.has(c.key))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/**
 * A chat that NEEDS YOU -- unread, running or error -- the navigator's brightest
 * level (docs/plans/2026-11-06-chat-nav-findability.md). Queued and idle are not;
 * a terminal never is (its status is its shell's own dot).
 */
export function isAttention(chat: NavChat): boolean {
  if (chat.harness === 'terminal') return false;
  return chat.state === 'unread' || chat.state === 'running' || chat.state === 'error';
}

/** How many rows an expanded project shows before "Show N more". */
export const NEWEST_SHOWN = 5;

export interface ProjectRowsInput {
  expanded: boolean;
  /** "Show N more" was pressed for this project (chat_nav.expandedAll). */
  showAll: boolean;
  /** The chat on screen. */
  selectedKey?: string;
  /** Chats open in a tab. */
  openKeys: ReadonlySet<string>;
}

/**
 * The rows a project group draws, in list order, and how many it holds back.
 * A chat is ALWAYS in its project (the Active group copies, never moves, since
 * 2026-11-06). Collapsed: only the rows that need you plus the chat on screen, so
 * a fold never hides an unread reply. Expanded: the first NEWEST_SHOWN rows plus
 * every attention, on-screen and open row after them, unless `showAll`.
 */
export function projectRows(chats: NavChat[], input: ProjectRowsInput): { rows: NavChat[]; hidden: number } {
  const keep = (c: NavChat) => isAttention(c) || c.key === input.selectedKey;
  if (!input.expanded) return { rows: chats.filter(keep), hidden: 0 };
  if (input.showAll) return { rows: chats, hidden: 0 };
  const rows = chats.filter((c, i) => i < NEWEST_SHOWN || keep(c) || input.openKeys.has(c.key));
  return { rows, hidden: chats.length - rows.length };
}

/** No chat changed for this long: the project folds into "Quiet projects". */
export const QUIET_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A project the list folds away: it has chats, none changed within
 * QUIET_AFTER_MS, none needs you, none is in `keepKeys` (on screen or open), and
 * no terminal of it is running. A project with no chats is new, not quiet.
 * Archived chats are ignored. The General Manager group and the agent groups never
 * fold: their + is where a new chat starts, and they sit in their own AGENTS section.
 */
export function isQuietProject(project: NavProject, now: number, keepKeys: ReadonlySet<string>): boolean {
  if (project.id === MANAGER_GROUP_ID || project.kind === 'agent') return false;
  const chats = project.chats.filter((c) => !c.archived);
  if (chats.length === 0) return false;
  return chats.every((c) => {
    if (c.terminal) return !c.terminal.alive;
    return !isAttention(c) && !keepKeys.has(c.key) && c.updatedAt !== undefined && now - c.updatedAt > QUIET_AFTER_MS;
  });
}

export interface AttentionCounts { unread: number; running: number; error: number }

/** The jump strip's counts: non-archived chats that need you, by state. */
export function attentionCounts(projects: NavProject[]): AttentionCounts {
  const counts: AttentionCounts = { unread: 0, running: 0, error: 0 };
  for (const p of projects) {
    for (const c of p.chats) {
      if (c.archived || !isAttention(c)) continue;
      counts[c.state as keyof AttentionCounts] += 1;
    }
  }
  return counts;
}

/**
 * The owner's fixed project order (chat_nav.order): the saved ids first, in saved
 * order, then every other project in the list's own order. A saved id the list
 * does not hold (a deleted workspace) is ignored.
 */
export function orderProjects<P extends { id: string }>(projects: P[], order: readonly string[]): P[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const head = order.map((id) => byId.get(id)).filter((p): p is P => p !== undefined);
  const placed = new Set(head.map((p) => p.id));
  return [...head, ...projects.filter((p) => !placed.has(p.id))];
}

/** `ids` with `id` moved `delta` places (Alt+Up / Alt+Down), clamped at the ends. */
export function moveInOrder(ids: readonly string[], id: string, delta: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  const to = Math.max(0, Math.min(ids.length - 1, from + delta));
  const next = ids.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

/**
 * A reorder made among the projects ON SCREEN, written back into the full order:
 * the reordered ids take the slots the visible ids held, so a project the owner
 * cannot see (folded quiet, missed by a search) keeps its saved place. A visible
 * id the full order lacks goes last.
 */
export function placeSubset(fullIds: readonly string[], reordered: readonly string[]): string[] {
  const visible = new Set(reordered);
  const queue = [...reordered];
  const out = fullIds.map((id) => (visible.has(id) ? queue.shift() as string : id));
  return [...out, ...queue];
}

/** `ids` with `id` placed just before `beforeId` (a drop), or last when null. */
export function moveBefore(ids: readonly string[], id: string, beforeId: string | null): string[] {
  if (id === beforeId) return [...ids];
  const next = ids.filter((x) => x !== id);
  const at = beforeId === null ? next.length : next.indexOf(beforeId);
  next.splice(at < 0 ? next.length : at, 0, id);
  return next;
}

/**
 * The agent role that makes a chat the General Manager. Mirror of the server's ONE
 * rule, `server/lib/general-manager.js` (pinned by nav-model.drift.test.ts).
 */
export const GENERAL_MANAGER_AGENT = 'general-manager';

/** What the General Manager is CALLED on screen (owner, 2026-11-09): "Chief", the word
 *  its wake phrase "Hey Chief" already uses. The role id stays GENERAL_MANAGER_AGENT. */
export const MANAGER_NAME = 'Chief';

/**
 * The navigator group that holds the General Manager's chats (owner, 2026-11-09), so
 * its history does not mix into General. A NAVIGATOR group only: its chats ARE General
 * chats and keep projectId 'general' and their 'general/<id>' keys, so every General
 * action (open, rename, pin, archive, delete, activity) still reaches them. Built in
 * nav-adapter#toNavProjects. Its id is Chief's pack slug (2026-12-07): the group is an
 * agent group like the others, so the agent menu, wake button and persona reach the pack;
 * the server lists no project under that slug (chat-kinds.js), so the id cannot collide.
 */
export const MANAGER_GROUP_ID = GENERAL_MANAGER_AGENT;

/**
 * Is `chatId` a General Manager chat -- a General chat whose role is
 * GENERAL_MANAGER_AGENT? Read off the chat-projects list (lib/api/chat-projects.ts).
 * Asked before a voice turn to the manager
 * target is sent (Layout -> wakeTurnDelivery#sendToTarget); any GM chat counts, not
 * only the active one, because the owner looking at a GM chat is talking to it.
 */
export function isGeneralManagerChatIn(
  projects: ReadonlyArray<{ id: string; chats: ReadonlyArray<{ id: string; agent: string | null }> }>,
  chatId: string | null,
): boolean {
  if (!chatId) return false;
  const general = projects.find((p) => p.id === GENERAL_PROJECT_ID);
  return !!general?.chats.some((c) => c.id === chatId && c.agent === GENERAL_MANAGER_AGENT);
}

/**
 * Is `chatId` a GENERAL chat -- in General and not Chief (any other role is still
 * General)? Asked before a voice turn to the main chat is sent (Layout ->
 * wakeTurnDelivery#reservedOnScreen). False on a list that has not loaded: guessing
 * could put the turn in Chief, which shares General's socket.
 */
export function isGeneralChatIn(
  projects: ReadonlyArray<{ id: string; chats: ReadonlyArray<{ id: string; agent: string | null }> }>,
  chatId: string | null,
): boolean {
  if (!chatId) return false;
  const general = projects.find((p) => p.id === GENERAL_PROJECT_ID);
  return !!general?.chats.some((c) => c.id === chatId && c.agent !== GENERAL_MANAGER_AGENT);
}

/**
 * The General chat a General voice turn opens when none is on screen: the most recently
 * updated non-archived chat of General that is not Chief, else null. Mirror of the
 * server's pick (lib/general-manager.js#generalChatsOf, nav-model.drift.test.ts).
 */
export function generalChatOf(projects: readonly NavProject[]): NavChat | null {
  let best: NavChat | null = null;
  for (const c of projects.find((p) => p.id === GENERAL_PROJECT_ID)?.chats ?? []) {
    if (c.harness === 'terminal' || c.archived || c.agent === GENERAL_MANAGER_AGENT) continue;
    if (!best || (c.updatedAt ?? 0) > (best.updatedAt ?? 0)) best = c;
  }
  return best;
}

/**
 * The General Manager chat "Ask manager" opens: the ACTIVE one, the most recently updated
 * non-archived GM chat, else null -- the same chat the server sends fleet updates to.
 * Mirror of server lib/general-manager.js#activeGeneralManagerOf (nav-model.drift.test.ts).
 */
export function managerChatOf(projects: NavProject[]): NavChat | null {
  let best: NavChat | null = null;
  for (const p of projects) {
    for (const c of p.chats) {
      if (c.agent !== GENERAL_MANAGER_AGENT || c.archived) continue;
      if (!best || (c.updatedAt ?? 0) > (best.updatedAt ?? 0)) best = c;
    }
  }
  return best;
}

/**
 * Is anything running -- a chat turn (the chat-activity topic) or a terminal command
 * (the terminal-activity topic)? The chat panel's clock ticks only then, so a running
 * row's elapsed time moves and an idle panel re-renders nothing.
 */
export function anythingRunning(
  chatActivity: Readonly<Record<string, { state: string }>>,
  terminalActivity: Readonly<Record<string, TerminalActivity>>,
): boolean {
  return Object.values(chatActivity).some((r) => r.state === 'running')
    || Object.values(terminalActivity).some((a) => a.status === 'running');
}

/** A chat is live when an agent turn is running in it; a terminal row is never live. */
export function isLiveChat(chat: NavChat): boolean {
  return chat.state === 'running' && chat.harness !== 'terminal';
}

/** How many of `chats` are live (see isLiveChat). */
export function liveCount(chats: NavChat[]): number {
  return chats.filter(isLiveChat).length;
}

/** One project's slice of the Active group (see groupActiveByProject). */
export interface ActiveProjectGroup {
  projectId: string;
  chats: NavChat[];
  /** How many of `chats` are live (isLiveChat). */
  running: number;
}

/**
 * The Active group's rows (activeChats, already filtered) by project: every
 * project with a live chat first, then the rest; within each band the project
 * whose newest chat (`updatedAt`) is newest goes first, ties keeping first
 * appearance. Each project keeps its chats in the order given, so activeChats'
 * own order (live, then open tabs, then recent) holds inside it.
 */
export function groupActiveByProject(chats: NavChat[]): ActiveProjectGroup[] {
  const groups = new Map<string, ActiveProjectGroup & { newest: number }>();
  for (const chat of chats) {
    let group = groups.get(chat.projectId);
    if (!group) {
      group = { projectId: chat.projectId, chats: [], running: 0, newest: -Infinity };
      groups.set(chat.projectId, group);
    }
    group.chats.push(chat);
    if (isLiveChat(chat)) group.running++;
    if (chat.updatedAt !== undefined && chat.updatedAt > group.newest) group.newest = chat.updatedAt;
  }
  return [...groups.values()]
    .sort((a, b) => Number(b.running > 0) - Number(a.running > 0) || (a.newest === b.newest ? 0 : b.newest - a.newest))
    .map(({ projectId, chats: rows, running }) => ({ projectId, chats: rows, running }));
}

/**
 * Project ids with at least one non-archived chat `matchChat` accepts (so a
 * query naming the project matches all of its chats) -- used to auto-expand a
 * project while the navigator's focus toggle is on and the person is searching
 * (components/chat/AGENTS.md "Folders"). An empty query auto-expands nothing
 * from this rule.
 */
export function projectsMatchingQuery(projects: NavProject[], query: string): Set<string> {
  const ids = new Set<string>();
  if (queryTokens(query).length === 0) return ids;
  for (const project of projects) {
    if (project.chats.some((chat) => !chat.archived && matchChat(query, chat, project.name) !== null)) ids.add(project.id);
  }
  return ids;
}

export interface ExpandedProjectsInput {
  focus: boolean;
  /** The project of the chat on screen -- General for the main tab. */
  activeProjectId: string;
  /** Manually opened while focus is on; the caller clears this when
   *  activeProjectId changes ("opens it until the active chat's project
   *  changes"). */
  manualOpen: ReadonlySet<string>;
  /** `projectsMatchingQuery`'s result -- expanded too while searching. */
  matchingProjectIds: ReadonlySet<string>;
  /** The persisted manually-collapsed set (focus OFF only). */
  collapsed: ReadonlySet<string>;
}

/**
 * The navigator's expand/collapse rule (the Folders focus toggle,
 * components/chat/AGENTS.md): focus ON shows only the active chat's project,
 * plus anything manually opened or matching a live search; focus OFF shows
 * every project except the manually-collapsed ones. Pure so the rule is
 * testable without the hook that persists `collapsed` server-side.
 */
export function computeExpandedProjects(projectIds: string[], input: ExpandedProjectsInput): Set<string> {
  if (input.focus) {
    const result = new Set<string>([input.activeProjectId]);
    for (const id of input.manualOpen) result.add(id);
    for (const id of input.matchingProjectIds) result.add(id);
    return result;
  }
  return new Set(projectIds.filter((id) => !input.collapsed.has(id)));
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Elapsed time for a running/queued row's second line: 'm:ss' under an hour,
 * 'h:mm:ss' at or past one. Returns '' when there is nothing to time (no
 * startedAt), rather than a fabricated '0:00' -- an absent value here means
 * "not started", not "just started".
 */
export function elapsedLabel(startedAt: number | undefined, now: number): string {
  if (startedAt === undefined) return '';
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${minutes}:${pad2(seconds)}`;
}

/**
 * Compact relative age for a row's right-aligned timestamp ('now', '6m',
 * '2h', '1d'). Distinct from elapsedLabel: this is "when did this last
 * change", not "how long has the running turn been going".
 */
export function ageLabel(updatedAt: number | undefined, now: number): string {
  if (updatedAt === undefined) return '';
  const totalSeconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (totalSeconds < 60) return 'now';
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

const HARNESS_CHIP_LABEL: Record<Harness, string> = {
  pi: 'pi',
  'claude-code': 'claude',
  terminal: '>_',
};

export function harnessChipLabel(harness: Harness): string {
  return HARNESS_CHIP_LABEL[harness];
}

/**
 * The ONE name for a chat with no title and no first message (chat UX F): the
 * panel, the sidebar, the history list and search all say it. The server's
 * fork-title fallback says the same (`chat-store.js#EMPTY_CHAT_TITLE`).
 */
export const EMPTY_CHAT_TITLE = 'New chat';

const HARNESS_NAME: Record<Harness, string> = {
  pi: 'Pi',
  'claude-code': 'Claude Code',
  terminal: 'Terminal',
};

/** A harness in words ("Pi", "Claude Code"): the header identity and the duplicate suffix. */
export function harnessName(harness: Harness): string {
  return HARNESS_NAME[harness];
}

/** The chat header's identity line, "<project> - <harness>" ("Anita - Pi"). */
export function chatIdentity(projectName: string, harness: Harness): string {
  return `${projectName} - ${harnessName(harness)}`;
}

/**
 * Display titles for chats whose title repeats WITHIN one project (chat UX F),
 * keyed by `NavChat.key`; a chat absent from the map shows its own title. Render
 * only -- the chat's title is never changed. When every duplicate runs on a
 * different harness, each is suffixed with it ("... - Pi", "... - Claude Code");
 * otherwise they are numbered by chat id, oldest-id first keeping its title
 * ("... (2)", "... (3)"), so a reply in one chat never swaps the numbers.
 * Terminals keep their own names.
 */
export function disambiguatedTitles(projects: readonly NavProject[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const project of projects) {
    const byTitle = new Map<string, NavChat[]>();
    for (const chat of project.chats) {
      if (chat.harness === 'terminal') continue;
      const same = byTitle.get(chat.title);
      if (same) same.push(chat);
      else byTitle.set(chat.title, [chat]);
    }
    for (const [title, chats] of byTitle) {
      if (chats.length < 2) continue;
      if (new Set(chats.map((c) => c.harness)).size === chats.length) {
        for (const c of chats) out.set(c.key, `${title} - ${harnessName(c.harness)}`);
        continue;
      }
      const ordered = [...chats].sort((a, b) => (a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0));
      ordered.slice(1).forEach((c, i) => out.set(c.key, `${title} (${i + 2})`));
    }
  }
  return out;
}

/**
 * The voice number of each agent chat ("agent anita chat two"), keyed by
 * `NavChat.key`, for the badge on its row and tab. The numbering is core's
 * (voice-chat-number.js#numberChats: unarchived, chat id newest first, Pi and
 * Claude Code together), so the badge and the spoken number cannot disagree.
 * Workspaces and General ("agent chat, chat two"; Chief's chats are never counted and
 * its group has no numbers -- only its newest chat is active), and only where there
 * are two or more chats to tell apart. lib/workspace-chat.ts#resolveChatByNumber
 * numbers the same list.
 */
export function voiceChatNumbers(projects: readonly NavProject[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const project of projects) {
    if (project.kind !== 'workspace' && project.id !== GENERAL_PROJECT_ID) continue;
    const chats = project.chats.filter((c) => c.harness !== 'terminal' && c.agent !== GENERAL_MANAGER_AGENT);
    const numbered = numberChats(chats.map((c) => ({ id: c.chatId, archived: c.archived })));
    if (numbered.length < 2) continue;
    const keyOf = new Map(chats.map((c) => [c.chatId, c.key]));
    for (const { id, number } of numbered) out.set(keyOf.get(id) as string, number);
  }
  return out;
}

const STATE_DOT_CLASS: Record<ChatState, string> = {
  running: 'bg-info',
  queued: 'bg-[var(--status-neutral)]',
  error: 'bg-err',
  unread: 'bg-accent',
  idle: 'bg-transparent border border-[var(--status-neutral)]',
};

/** The one color-by-state rule every status dot uses (ChatRow, ChatTabs,
 *  OpenChatsList), so they cannot silently drift apart. */
export function stateDotClass(state: ChatState): string {
  return STATE_DOT_CLASS[state];
}

/**
 * A detailed row's meta line: `<model> - $<cost> - <n> msgs`, omitting any
 * part that is null/unknown -- never "null" or "$0.00" for an unknown cost.
 * A KNOWN zero cost (0, not null) still prints "$0.00". Empty when nothing is
 * known at all, so the caller can skip rendering the line.
 */
export function formatChatMeta(chat: NavChat): string {
  const parts: string[] = [];
  if (chat.model) parts.push(chat.model);
  if (typeof chat.costUsd === 'number') parts.push(`$${chat.costUsd.toFixed(2)}`);
  if (typeof chat.messageCount === 'number') parts.push(`${chat.messageCount} msgs`);
  return parts.join(' - ');
}
