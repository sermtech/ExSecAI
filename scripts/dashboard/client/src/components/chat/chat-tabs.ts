// The chat panel's open-chat tabs (mock D): pure state, no React, so the rules
// below are unit-tested directly (chat-tabs.test.ts). ChatPanel holds the
// state with useReducer and renders ChatTabs.tsx from it.
//
// Three kinds, and exactly one is ACTIVE at a time:
//  - main: the General main chat (the one CHAT-SESSIONS chat the main socket
//    has open -- its engine runs one chat per lane, so General is ONE tab and
//    picking another General chat re-points it via the socket's open_chat).
//    Always present, never closable: it is the panel's home.
//  - agent: one workspace chat, rendered by AgentChatView on a socket BOUND to
//    that chat. Only the active agent tab's view is mounted, plus a split's
//    other pane (see components/chat/AGENTS.md "mount only the active tab").
//  - terminal: ONE TERMINAL each, like a chat (2026-10-15). `projectId` is its
//    project, whose terminal surface (components/terminals/ProjectTerminals,
//    one per project) shows it; `id` is the terminal, null for the UNNAMED tab
//    ("whatever that project's surface shows"), which becomes the terminal on
//    screen as soon as the surface reports one (`terminalFocused`).
//
// The open AGENT tabs persist SERVER-side as ONE set shared by every device and
// browser (settings key `chat_tabs`, hooks/useChatTabsSync.ts): `toSavedTabs`
// is what gets written, `adopt` merges it in once on load, and `prune` drops a
// restored tab whose chat no longer exists.
//
// SPLIT VIEW (2026-10-30, docs/plans/2026-10-30-chat-split-view.md): full
// screen can show a SECOND chat beside the active one. The active tab stays
// the FOCUSED pane, so everything that follows the active tab (mic, read-aloud,
// Alt+N, Files) follows focus unchanged; `split.otherKey` is the chat in the
// other pane, kept while unsplit so the next Split brings it back. Activating
// `otherKey` swaps the two (focus moves, panes stay put). The two keys are never
// equal (`settle`).
//
// A TERMINAL IS A PANE TOO (2026-11-09, docs/plans/2026-11-09-split-terminal-pane.md):
// either side, beside a chat or beside a terminal of ANOTHER project, but never
// two terminals of the same project (`settle`; docs/plans/2026-11-09-two-terminal-panes.md
// replaced B1's "never two terminals"): a project has ONE terminal surface, with its
// own side-by-side layouts, and a terminal must not be drawn twice. A named terminal
// in the split is SAVED like a chat tab (both, when two are split); one restored from
// the saved set carries `restored` so `prune` may drop it once its project no longer
// lists it (a terminal opened here may not be listed yet).
//
// ANY CHAT IN EITHER PANE, GENERAL INCLUDED (owner, 2026-10-30). The server runs
// every General chat in its own runtime and lets any socket view any one of
// them (routes/realtime/chat.js), so the one-pane limit was the client's. The
// `main` tab stays the ONE General surface with voice; a SECOND General chat is
// shown in the other pane as a PINNED pane, `split.otherKey = general:<chatId>`
// -- a pane, never a tab, so it is never focused, closed or counted by Alt+N.
// Focusing it (`pickGeneral`) moves `main` onto that chat and pins the chat
// main was showing in its place, so the focused pane always has the mic. The
// caller re-points the main socket: after `pickGeneral` main ALWAYS shows
// `chatId`, so `if (chatId !== mainChatId) openChat(chatId)` is the whole rule.
import { MAIN_CHAT_VIEW, type ChatView } from '../../lib/chatViewModel';
import { GENERAL_PROJECT_ID, type ChatProject } from '../../lib/api/chat-projects';
import { chatNavKey, terminalNavKey } from './nav/nav-adapter';
import type { NavProject } from './nav/types';

export type ChatTab =
  | { kind: 'main' }
  | {
      kind: 'agent';
      workspaceId: string;
      chatId: string;
      /** Display hints for a chat the project list has not caught up with yet
       *  (just created); the list's row wins once it has one. Not in the key. */
      hint?: { title?: string; harness?: 'pi' | 'claude-code' };
    }
  | {
      kind: 'terminal';
      id: string | null;
      projectId: string;
      /** Came from the saved set (`adopt`): `prune` may drop it. Not in the key. */
      restored?: true;
    };

export type SplitSide = 'left' | 'right';

export interface ChatSplit {
  /** Two panes are shown (full screen, wide enough -- ChatPanel decides that). */
  open: boolean;
  /** The chat or terminal in the other pane; remembered while closed. Never `activeKey`;
   *  never a terminal of the focused terminal's project. */
  otherKey: string | null;
  /** The side the FOCUSED (active) chat is on. */
  side: SplitSide;
}

export interface ChatTabsState {
  tabs: ChatTab[];
  /** The focused chat. */
  activeKey: string;
  split: ChatSplit;
  /** The tab focused before `activeKey`: Split's fallback for the other pane. */
  previousKey: string | null;
}

export const MAIN_TAB: ChatTab = { kind: 'main' };
export const MAIN_TAB_KEY = 'main';

/** A terminal tab's key: `terminal:<project>/<id>`, or `terminal:<project>` for the unnamed tab. */
export function terminalTabKey(projectId: string, id: string | null): string {
  return id === null ? `terminal:${projectId}` : `terminal:${projectId}/${id}`;
}

const GENERAL_PANE_PREFIX = 'general:';

/** The key of a pinned General pane: a second General chat in the other pane. */
export function generalPaneKey(chatId: string): string {
  return GENERAL_PANE_PREFIX + chatId;
}

/** The General chat a pinned pane key shows; null for every other key. */
export function pinnedGeneralChatId(key: string | null): string | null {
  return key !== null && key.startsWith(GENERAL_PANE_PREFIX) ? key.slice(GENERAL_PANE_PREFIX.length) : null;
}

export function tabKey(tab: ChatTab): string {
  if (tab.kind === 'main') return MAIN_TAB_KEY;
  if (tab.kind === 'terminal') return terminalTabKey(tab.projectId, tab.id);
  return `agent:${tab.workspaceId}/${tab.chatId}`;
}

/** The project of a terminal tab key (`terminal:<project>[/<id>]`); null for any other key. */
export function terminalProjectOfKey(key: string): string | null {
  const prefix = 'terminal:';
  if (!key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  const slash = rest.indexOf('/');
  return slash < 0 ? rest : rest.slice(0, slash);
}

const NO_SPLIT: ChatSplit = { open: false, otherKey: null, side: 'left' };

export function initialTabsState(opts: { terminal?: boolean } = {}): ChatTabsState {
  if (opts.terminal) {
    const tab: ChatTab = { kind: 'terminal', id: null, projectId: GENERAL_PROJECT_ID };
    return { tabs: [MAIN_TAB, tab], activeKey: tabKey(tab), split: NO_SPLIT, previousKey: null };
  }
  return { tabs: [MAIN_TAB], activeKey: MAIN_TAB_KEY, split: NO_SPLIT, previousKey: null };
}

export type ChatTabsAction =
  /** Add the tab if absent and activate it. A named terminal takes over its
   *  project's unnamed tab in place; an unnamed one activates any open terminal
   *  tab of its project instead of adding a second. */
  | { type: 'open'; tab: ChatTab }
  | { type: 'activate'; key: string }
  /** Alt+1..9: the tab at this 0-based index, if any. */
  | { type: 'activateIndex'; index: number }
  /** Close a tab; main is never closed. Closing the active tab activates its right neighbour, else its left. */
  | { type: 'close'; key: string }
  /** Merge the saved shared set in, once, when settings load. */
  | { type: 'adopt'; saved: SavedChatTabs }
  /** Drop restored agent tabs whose chat the loaded project list no longer has. */
  | { type: 'prune'; projects: readonly ChatProject[] }
  /** The terminal ON SCREEN on `projectId`'s surface changed (the user picked
   *  one there). Acts only while the ACTIVE tab is a terminal of that project
   *  -- a hidden surface's report changes nothing: that terminal's tab is
   *  activated, or the unnamed tab becomes it, or a new tab opens beside the
   *  active one. */
  | { type: 'terminalFocused'; projectId: string; id: string | null }
  /** Split / unsplit. Unsplit keeps the focused chat and remembers the other. */
  | { type: 'toggleSplit' }
  /** Show this chat in the OTHER pane (splitting if needed); focus stays. */
  | { type: 'openToSide'; tab: ChatTab }
  /** A plain pick of a General chat (a navigator row, or a press in a pinned
   *  General pane): it shows in the FOCUSED pane, as `main`. `mainChatId` is
   *  the chat the main socket shows now. */
  | { type: 'pickGeneral'; chatId: string; mainChatId: string | null }
  /** Ctrl/Cmd+click on a General chat: show it in the OTHER pane; focus stays. */
  | { type: 'generalToSide'; chatId: string; mainChatId: string | null }
  /** Drop the pinned General pane on `chatId`: the main socket shows it now
   *  (opened by any path, or a restored split) -- one chat is never shown twice. */
  | { type: 'unpinGeneral'; chatId: string }
  /** The server moved the pinned pane's socket from `from` to `to` (the chat was
   *  continued in a new one, or forked): the pane follows, as main would. */
  | { type: 'repinGeneral'; from: string; to: string };

/** One saved tab: main is implicit; a terminal is saved only while it is in the split. */
export type SavedChatTab =
  | { kind: 'agent'; workspaceId: string; chatId: string }
  | { kind: 'terminal'; projectId: string; id: string };

/** The settings key `chat_tabs` (server validator: routes/system/settings.js#validateChatTabs). */
export interface SavedChatTabs {
  tabs: SavedChatTab[];
  /** 'main' or the key of one of `tabs`. */
  activeKey: string;
  /** Absent = nothing remembered. `otherKey` is 'main', a saved tab or a
   *  pinned General pane (`general:<chatId>`), never `activeKey`. */
  split?: { open: boolean; otherKey: string; side: SplitSide };
}

/** Mirrors the server's MAX_CHAT_TABS, which refuses a longer set with a 400. */
export const MAX_SAVED_CHAT_TABS = 30;

/**
 * What a window writes: its agent tabs (display hints stripped) plus a named
 * terminal while it is in the split, the most recently opened
 * MAX_SAVED_CHAT_TABS of them, and the active tab when it is one of those --
 * otherwise main (a terminal outside the split is not part of the set).
 */
export function toSavedTabs(state: ChatTabsState): SavedChatTabs {
  const { open, otherKey, side } = state.split;
  // A named terminal is saved while it is in the split: in the other pane, or
  // focused with something in the other pane.
  const inSplit = (key: string) => key === otherKey || (key === state.activeKey && otherKey !== null);
  const tabs: SavedChatTab[] = [];
  for (const t of state.tabs) {
    if (t.kind === 'agent') tabs.push({ kind: 'agent', workspaceId: t.workspaceId, chatId: t.chatId });
    else if (t.kind === 'terminal' && t.id !== null && inSplit(tabKey(t))) tabs.push({ kind: 'terminal', projectId: t.projectId, id: t.id });
  }
  const kept = tabs.slice(-MAX_SAVED_CHAT_TABS);
  // A terminal in front that is not saved saves the chat focused before it:
  // saving main instead would overwrite the shared active tab.
  const shown = state.tabs.some((t) => t.kind === 'terminal' && tabKey(t) === state.activeKey)
    && !kept.some((t) => savedTabKey(t) === state.activeKey)
    ? state.previousKey : state.activeKey;
  const activeSaved = shown !== null && kept.some((t) => savedTabKey(t) === shown);
  const activeKey = activeSaved ? shown : MAIN_TAB_KEY;
  const otherSaved = otherKey !== null && otherKey !== activeKey
    && (otherKey === MAIN_TAB_KEY || pinnedGeneralChatId(otherKey) !== null || kept.some((t) => savedTabKey(t) === otherKey));
  if (otherSaved) return { tabs: kept, activeKey, split: { open, otherKey, side } };
  // No split is written (its other pane fell outside the cap): a terminal is saved
  // only beside a saved split (settings.js#validateChatTabs), so none is.
  const chats = kept.filter((t) => t.kind !== 'terminal');
  const prev = state.previousKey;
  const keptActive = activeKey === MAIN_TAB_KEY || chats.some((t) => savedTabKey(t) === activeKey);
  // Only a terminal in front just dropped falls back to the chat focused before it.
  const chatActive = keptActive ? activeKey
    : prev !== null && chats.some((t) => savedTabKey(t) === prev) ? prev : MAIN_TAB_KEY;
  return { tabs: chats, activeKey: chatActive };
}

/** A saved tab as a live tab. */
function fromSaved(t: SavedChatTab): ChatTab {
  return t.kind === 'terminal'
    ? { kind: 'terminal', projectId: t.projectId, id: t.id, restored: true }
    : { kind: 'agent', workspaceId: t.workspaceId, chatId: t.chatId };
}
const savedTabKey = (t: SavedChatTab) => tabKey(fromSaved(t));

/**
 * A RESTORED terminal is gone when its project is listed without an error and
 * lacks it, or is not listed at all. A terminal opened in this window is never
 * judged: the list may not have caught up with it.
 *
 * A restored tab (no `hint`) whose chat is gone: its workspace is not listed
 * at all, or is listed WITHOUT an error and lacks the chat. A workspace the
 * server could not read is listed with `chats: []` plus an `error`, and says
 * nothing about whether its chats exist. A tab with a hint was opened in this
 * window -- possibly a chat created a moment ago that the list has not caught
 * up with -- so it is never pruned here.
 */
function isGoneTab(tab: ChatTab, projects: readonly ChatProject[]): boolean {
  if (tab.kind === 'terminal') {
    if (!tab.restored) return false;
    const project = projects.find((p) => p.id === tab.projectId);
    if (!project) return true;
    return !project.error && !project.terminals.some((t) => t.id === tab.id);
  }
  if (tab.kind !== 'agent' || tab.hint) return false;
  const project = projects.find((p) => p.id === tab.workspaceId);
  if (!project) return true;
  if (project.error) return false;
  return !project.chats.some((c) => c.id === tab.chatId);
}

/*
 * PROJECT ORDER (2026-10-28): a tab sits with its project's other tabs, so the
 * grouped Open chats menu, the full-screen strip and Alt+N (tab index) agree.
 * `open` inserts after the project's last tab; `adopt` regroups stably.
 */
function insertByProject(tabs: ChatTab[], tab: ChatTab): ChatTab[] {
  const projectId = projectIdOfTab(tab);
  let at = -1;
  tabs.forEach((t, i) => { if (projectIdOfTab(t) === projectId) at = i; });
  return at < 0 ? [...tabs, tab] : [...tabs.slice(0, at + 1), tab, ...tabs.slice(at + 1)];
}

function groupedByProject(tabs: ChatTab[]): ChatTab[] {
  const groups = new Map<string, ChatTab[]>();
  for (const t of tabs) {
    const id = projectIdOfTab(t);
    const group = groups.get(id);
    if (group) group.push(t);
    else groups.set(id, [t]);
  }
  return [...groups.values()].flat();
}

/** The tab rules before the split invariants (`settle`) are applied. */
function step(state: ChatTabsState, action: ChatTabsAction): ChatTabsState {
  switch (action.type) {
    case 'open': {
      const tab = action.tab;
      const key = tabKey(tab);
      if (state.tabs.some((t) => tabKey(t) === key)) return chatTabsReducer(state, { type: 'activate', key });
      if (tab.kind === 'terminal') {
        const ofProject = state.tabs.filter((t) => t.kind === 'terminal' && t.projectId === tab.projectId);
        if (tab.id === null && ofProject.length > 0) return chatTabsReducer(state, { type: 'activate', key: tabKey(ofProject[0]) });
        const unnamed = terminalTabKey(tab.projectId, null);
        if (tab.id !== null && ofProject.some((t) => tabKey(t) === unnamed)) {
          return { ...state, tabs: state.tabs.map((t) => (tabKey(t) === unnamed ? tab : t)), activeKey: key };
        }
      }
      return { ...state, tabs: insertByProject(state.tabs, tab), activeKey: key };
    }
    case 'activate': {
      if (state.activeKey === action.key) return state;
      if (!state.tabs.some((t) => tabKey(t) === action.key)) return state;
      return { ...state, activeKey: action.key };
    }
    case 'activateIndex': {
      const tab = state.tabs[action.index];
      if (!tab) return state;
      return chatTabsReducer(state, { type: 'activate', key: tabKey(tab) });
    }
    case 'close': {
      if (action.key === MAIN_TAB_KEY) return state;
      const at = state.tabs.findIndex((t) => tabKey(t) === action.key);
      if (at < 0) return state;
      const tabs = state.tabs.filter((_, i) => i !== at);
      if (state.activeKey !== action.key) return { ...state, tabs };
      const next = tabs[at] ?? tabs[at - 1];
      return { ...state, tabs, activeKey: tabKey(next) };
    }
    case 'adopt': {
      // Saved tabs first (the shared order), then anything this window opened
      // before the settings arrived (a terminal restored locally, a click in
      // the loading window). Such a window-local choice stays active.
      const savedTabs: ChatTab[] = action.saved.tabs.map(fromSaved);
      // Two General chats side by side save no tab at all, only the split.
      if (savedTabs.length === 0 && !action.saved.split) return state;
      const savedKeys = new Set(savedTabs.map(tabKey));
      // A saved terminal (in front or in the other pane) says which terminal the split
      // holds; the UNNAMED one a window restores locally (initialTabsState) only said
      // "a terminal", and kept in front it would push the saved one out, so it goes.
      const savedTerminal = savedTabs.some((t) => t.kind === 'terminal');
      const rest = state.tabs.filter((t) => t.kind !== 'main' && !savedKeys.has(tabKey(t))
        && !(savedTerminal && t.kind === 'terminal' && t.id === null));
      const tabs = groupedByProject([MAIN_TAB, ...savedTabs, ...rest]);
      // A TERMINAL the window restored by itself (its surface names it before the
      // settings arrive) that the saved set already holds is not a local choice: kept
      // "local" it sat in both panes when the split holds it in the OTHER one, settle
      // closed the split and no terminal was saved back (two-terminal-panes walk,
      // 2026-11-09). The saved focus wins then. A CHAT clicked while loading still
      // stays in front (the collision test below).
      const restoredTerminal = terminalProjectOfKey(state.activeKey) !== null && savedKeys.has(state.activeKey);
      const localActive = state.activeKey !== MAIN_TAB_KEY && !restoredTerminal
        && tabs.some((t) => tabKey(t) === state.activeKey);
      const activeKey = localActive
        ? state.activeKey
        : (tabs.some((t) => tabKey(t) === action.saved.activeKey) ? action.saved.activeKey : MAIN_TAB_KEY);
      const saved = action.saved.split;
      // A window restored onto a terminal keeps it in front; the saved active
      // tab is then the chat "before" it, which is what it saves back.
      const previousKey = activeKey !== action.saved.activeKey && tabs.some((t) => tabKey(t) === action.saved.activeKey)
        ? action.saved.activeKey : state.previousKey;
      return { ...state, tabs, activeKey, previousKey, split: saved ? { open: saved.open, otherKey: saved.otherKey, side: saved.side } : state.split };
    }
    case 'prune': {
      const gone = state.tabs.filter((t) => isGoneTab(t, action.projects)).map(tabKey);
      const pruned = gone.reduce((s, key) => chatTabsReducer(s, { type: 'close', key }), state);
      // A pinned General pane is judged by the same rule, as a General chat.
      const pinned = pinnedGeneralChatId(pruned.split.otherKey);
      // An agent's chat is a General chat to the panel but is listed under its agent.
      const listedUnderAgent = action.projects.some((p) => p.kind === 'agent' && p.chats.some((c) => c.id === pinned));
      if (pinned === null || listedUnderAgent || !isGoneTab({ kind: 'agent', workspaceId: GENERAL_PROJECT_ID, chatId: pinned }, action.projects)) return pruned;
      return { ...pruned, split: { ...pruned.split, otherKey: null } };
    }
    case 'terminalFocused': {
      const at = state.tabs.findIndex((t) => tabKey(t) === state.activeKey);
      const current = state.tabs[at];
      if (current?.kind !== 'terminal' || current.projectId !== action.projectId) return state;
      if (action.id === null || current.id === action.id) return state;
      const tab: ChatTab = { kind: 'terminal', id: action.id, projectId: action.projectId };
      const key = tabKey(tab);
      const exists = state.tabs.some((t) => tabKey(t) === key);
      if (current.id === null) {
        const tabs = exists ? state.tabs.filter((_, i) => i !== at) : state.tabs.map((t, i) => (i === at ? tab : t));
        return { ...state, tabs, activeKey: key };
      }
      if (exists) return { ...state, activeKey: key };
      return { ...state, tabs: [...state.tabs.slice(0, at + 1), tab, ...state.tabs.slice(at + 1)], activeKey: key };
    }
    // Split-only actions; chatTabsReducer answers them before reaching here.
    case 'toggleSplit':
    case 'openToSide':
    case 'pickGeneral':
    case 'generalToSide':
    case 'unpinGeneral':
    case 'repinGeneral':
      return state;
  }
}

const hasTab = (state: ChatTabsState, key: string) => state.tabs.some((t) => tabKey(t) === key);
/** Something a pane can show: an open tab or a pinned General pane. */
const canShow = (state: ChatTabsState, key: string) => hasTab(state, key) || pinnedGeneralChatId(key) !== null;
/** Both keys are open terminals of ONE project: the pair a split refuses. */
const sameProjectTerminals = (state: ChatTabsState, a: string, b: string) => {
  const project = terminalProjectOfKey(a);
  return project !== null && project === terminalProjectOfKey(b) && hasTab(state, a) && hasTab(state, b);
};

/**
 * The split invariants, applied after every step: the other pane's key is
 * open and is not the focused one, and the two panes never hold two terminals
 * of the same project -- focusing one while another of its project sits in the
 * other pane puts the chat that left focus there instead; `previousKey` is the tab focused
 * before this one, if still open.
 */
function settle(prev: ChatTabsState, next: ChatTabsState): ChatTabsState {
  if (next === prev) return prev;
  let split = next.split;
  if (split.otherKey !== null && sameProjectTerminals(next, split.otherKey, next.activeKey)) {
    const left = prev.activeKey;
    split = { ...split, otherKey: left !== next.activeKey && hasTab(next, left) && !sameProjectTerminals(next, left, next.activeKey) ? left : null };
  }
  const { otherKey } = split;
  if (otherKey !== null && (otherKey === next.activeKey || !canShow(next, otherKey))) {
    split = { ...split, open: false, otherKey: null };
  }
  if (split.open && split.otherKey === null) split = { ...split, open: false };
  let previousKey = next.activeKey !== prev.activeKey ? prev.activeKey : next.previousKey;
  if (previousKey !== null && (previousKey === next.activeKey || !hasTab(next, previousKey))) previousKey = null;
  return { ...next, split, previousKey };
}

/** What Split would put in the other pane: the remembered chat, else the
 *  previously focused one, else General, else the first other open chat. */
function splitCandidate(state: ChatTabsState): string | null {
  const order = [state.split.otherKey, state.previousKey, MAIN_TAB_KEY, ...state.tabs.map(tabKey)];
  for (const key of order) {
    if (key !== null && key !== state.activeKey && canShow(state, key) && !sameProjectTerminals(state, state.activeKey, key)) return key;
  }
  return null;
}

/** The Split control has something to do: unsplit, or a second chat to show. */
export function canSplit(state: ChatTabsState): boolean {
  return state.split.open || splitCandidate(state) !== null;
}

/** Which chat each pane shows while split; null when one pane is shown. */
export function paneKeys(state: ChatTabsState): { left: string; right: string } | null {
  const { open, otherKey, side } = state.split;
  if (!open || otherKey === null) return null;
  return side === 'left' ? { left: state.activeKey, right: otherKey } : { left: otherKey, right: state.activeKey };
}

const flip = (side: SplitSide): SplitSide => (side === 'left' ? 'right' : 'left');

export function chatTabsReducer(state: ChatTabsState, action: ChatTabsAction): ChatTabsState {
  const { split } = state;
  switch (action.type) {
    case 'pickGeneral': {
      const { chatId, mainChatId } = action;
      // Main already shows it: an ordinary activation (focus moves to main's pane).
      if (chatId === mainChatId) return chatTabsReducer(state, { type: 'activate', key: MAIN_TAB_KEY });
      const pinnedHere = split.otherKey === generalPaneKey(chatId);
      const mainLeaves = mainChatId !== null ? generalPaneKey(mainChatId) : null;
      const swappedSide = split.open ? flip(split.side) : split.side;
      if (state.activeKey === MAIN_TAB_KEY) {
        // Main re-points in place -- unless the chat is pinned in the other pane:
        // then focus moves there and main's old chat is pinned where main was.
        if (!pinnedHere) return state;
        return settle(state, { ...state, split: { open: split.open, otherKey: mainLeaves, side: swappedSide } });
      }
      if (pinnedHere) {
        // The pinned pane takes focus as main; the chat focused before goes beside it.
        return settle(state, { ...state, activeKey: MAIN_TAB_KEY, split: { open: split.open, otherKey: state.activeKey, side: swappedSide } });
      }
      // Main moves into the focused pane. If it was the other pane, the chat it
      // showed stays on screen there, pinned.
      const otherKey = split.otherKey === MAIN_TAB_KEY ? mainLeaves : split.otherKey;
      return settle(state, { ...state, activeKey: MAIN_TAB_KEY, split: { ...split, otherKey } });
    }
    case 'generalToSide': {
      const { chatId, mainChatId } = action;
      if (chatId === mainChatId) return chatTabsReducer(state, { type: 'openToSide', tab: MAIN_TAB });
      return settle(state, { ...state, split: { ...split, open: true, otherKey: generalPaneKey(chatId) } });
    }
    case 'unpinGeneral': {
      if (split.otherKey !== generalPaneKey(action.chatId)) return state;
      return settle(state, { ...state, split: { ...split, otherKey: null } });
    }
    case 'repinGeneral': {
      if (split.otherKey !== generalPaneKey(action.from)) return state;
      return settle(state, { ...state, split: { ...split, otherKey: generalPaneKey(action.to) } });
    }
    case 'toggleSplit': {
      if (!canSplit(state)) return state;
      if (split.open) return { ...state, split: { ...split, open: false } };
      const otherKey = splitCandidate(state);
      return otherKey === null ? state : { ...state, split: { ...split, open: true, otherKey } };
    }
    case 'openToSide': {
      const key = tabKey(action.tab);
      if (key === state.activeKey) return state;
      // A terminal beside a focused terminal of its own project would be two of one
      // project: it takes the focused pane instead, and the other pane keeps its chat.
      if (action.tab.kind === 'terminal' && terminalProjectOfKey(state.activeKey) === action.tab.projectId) {
        return chatTabsReducer(state, { type: 'open', tab: action.tab });
      }
      // A named terminal takes over its project's unnamed tab in place, as `open` does.
      const unnamed = action.tab.kind === 'terminal' && action.tab.id !== null ? terminalTabKey(action.tab.projectId, null) : null;
      const tabs = hasTab(state, key) ? state.tabs
        : unnamed !== null && hasTab(state, unnamed) ? state.tabs.map((t) => (tabKey(t) === unnamed ? action.tab : t))
          : insertByProject(state.tabs, action.tab);
      return settle(state, { ...state, tabs, split: { ...split, open: true, otherKey: key } });
    }
    case 'activate': {
      if (pinnedGeneralChatId(action.key) !== null) {
        throw new Error(`chat tabs: ${action.key} is a pinned General pane; focus it with pickGeneral, not activate`);
      }
      // The chat in the other pane: focus moves there and the panes stay put.
      if (action.key === split.otherKey && action.key !== state.activeKey && hasTab(state, action.key)) {
        const side: SplitSide = split.open ? (split.side === 'left' ? 'right' : 'left') : split.side;
        return settle(state, { ...state, activeKey: action.key, split: { open: split.open, otherKey: state.activeKey, side } });
      }
      break;
    }
    case 'close': {
      // Closing the focused pane's chat leaves the other one, alone, on its own side.
      // A pinned General pane cannot take focus here (main would have to move
      // onto its chat first), so that case takes the ordinary close below.
      if (split.open && split.otherKey !== null && pinnedGeneralChatId(split.otherKey) === null
        && action.key === state.activeKey && action.key !== MAIN_TAB_KEY) {
        const tabs = state.tabs.filter((t) => tabKey(t) !== action.key);
        const side: SplitSide = split.side === 'left' ? 'right' : 'left';
        return settle(state, { ...state, tabs, activeKey: split.otherKey, split: { open: false, otherKey: null, side } });
      }
      break;
    }
  }
  return settle(state, step(state, action));
}

export function activeTab(state: ChatTabsState): ChatTab {
  const tab = state.tabs.find((t) => tabKey(t) === state.activeKey);
  // The reducer never leaves activeKey dangling; reaching here is a bug.
  if (!tab) throw new Error(`chat tabs: active key ${state.activeKey} has no tab`);
  return tab;
}

/**
 * The ChatView (lib/chatViewModel.ts) a tab corresponds to. The terminal lives
 * on the main surface, as it always has, so it is the main view: voice seeds
 * and the switcher ring see it as "main".
 */
export function viewForTab(tab: ChatTab): ChatView {
  return tab.kind === 'agent' ? { kind: 'agent', workspaceId: tab.workspaceId } : MAIN_CHAT_VIEW;
}

/** The project a tab belongs to ('general' for main; a terminal tab names its own). */
export function projectIdOfTab(tab: ChatTab): string {
  if (tab.kind === 'agent') return tab.workspaceId;
  if (tab.kind === 'terminal') return tab.projectId;
  return GENERAL_PROJECT_ID;
}

/**
 * The navigator row (nav-adapter's NavChat.key) a tab shows: main is the
 * General chat the main socket has open (`mainChatId`), a terminal is its row
 * in whichever project holds it. Undefined when the tab shows no specific row.
 */
export function navKeyOfTab(tab: ChatTab, mainChatId: string | null): string | undefined {
  if (tab.kind === 'agent') return chatNavKey(tab.workspaceId, tab.chatId);
  if (tab.kind === 'terminal') return tab.id ? terminalNavKey(tab.projectId, tab.id) : undefined;
  return mainChatId ? chatNavKey(GENERAL_PROJECT_ID, mainChatId) : undefined;
}

/**
 * Every navigator row that is OPEN -- the one definition the open marker, the
 * Active group and the Open filter read: each tab's row in tab order, then
 * every LIVE terminal (its shell runs) in project-list order. A terminal is
 * open while its shell runs, whichever device started it; a stopped one has no
 * shell until it is started.
 */
export function openNavKeys(tabs: readonly ChatTab[], mainChatId: string | null, projects: readonly NavProject[]): string[] {
  const liveTerminals: string[] = [];
  for (const p of projects) {
    for (const c of p.chats) {
      if (c.harness === 'terminal' && c.terminal?.alive) liveTerminals.push(c.key);
    }
  }
  const keys = tabs
    .map((t) => navKeyOfTab(t, mainChatId))
    .filter((k): k is string => k !== undefined);
  const inTabs = new Set(keys);
  return [...keys, ...liveTerminals.filter((k) => !inTabs.has(k))];
}
