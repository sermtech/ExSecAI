import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, useReducer, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { useModels } from '../hooks/useModels';
import { useSharedChatSocket } from '../hooks/useSharedChatSocket';
import { usePageVisible } from '../hooks/usePageVisible';
import { useRewindUndo } from '../hooks/useRewindUndo';
import { useAttachments } from '../hooks/useAttachments';
import { useScreenAttach } from '../hooks/useScreenAttach';
import { useComposerScreenShare, screenShareControl } from '../hooks/useComposerScreenShare';
import { useComposerDrop } from '../hooks/useComposerDrop';
import { appendReference, PROJECT_COMPOSER_SCOPE } from '../lib/composer-drop';
import { appendRestoredDraft } from '../lib/turn-stop';
import { usePiDefaultModel } from './chat/shell/usePiDefaultModel';
import { useIsCompact } from '../hooks/useIsMobile';
import { CLOSE_CHAT_PANEL_EVENT, OPEN_CHAT_PANEL_EVENT, TOGGLE_CHAT_PANEL_EVENT, publishChatPanelOpen } from '../lib/chat-open';
import { usePanelLayout } from '../hooks/usePanelLayout';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { loadString, saveToStorage } from '../lib/storage-utils';
import { CHAT_TTS_SOURCE, CHAT_WINDOW_AGENT_TTS_SOURCE, CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE } from '../lib/tts-event-source';
import ProjectTerminals from './terminals/ProjectTerminals';
import type { ShowPairRequest } from './terminals/useProjectTerminals';
import { useTerminalFeed } from './terminals/terminal-feed';
import { putTerminalLastViewed, putTerminalVoiceTarget, type TerminalRow } from '../lib/api/terminal';
import { publishDisplayedTerminal, getLastViewedTerminal } from '../lib/terminalVoiceTarget';
import { useTerminalActivity } from './terminals/useTerminalActivity';
import { useTerminalFinishNotices } from './terminals/terminal-attention';
import { useTerminalRowActions } from './terminals/useTerminalRowActions';
import ChatSurfaceHeader from './chat/shell/ChatSurfaceHeader';
import ComposerPickers from './chat/shell/ComposerPickers';
import ModelSheet from './chat/shell/ModelSheet';
import ChatViewSwitcher, { ChatViewSwitcherMenu } from './chat/shell/ChatViewSwitcher';
import EditPersonaRow from './chat/shell/EditPersonaRow';
import AgentPersonaDrawer from './AgentPersonaDrawer';
import AgentEditorModal from './AgentEditorModal';
import AgentChatView from './chat/AgentChatView';
import { useChatView } from '../hooks/useChatView';
import { useComposerSeed, useComposerPreview, useSpokenComposerInsert } from '../hooks/useComposerSeed';
import { MAIN_CHAT_VIEW_KEY } from '../lib/chatViewModel';
import { FULL_CHAT_CAPS } from '../lib/chat-surface-model';
import ChatContentView from './chat/ChatContentView';
import ChatComposer from './chat/ChatComposer';
import { PAGE_CONTEXT_EXCLUDE_ATTR } from './chat/AttachViewChip';
import { useVoiceWatch } from '../hooks/useVoiceWatch';
import { useStreamHubClient } from '../contexts/stream-hub-context-value';
import VoiceSettingsPanel from './VoiceSettingsPanel';
import AmbientOverlay from './ambient/AmbientOverlay';
import { useChatTrigger } from '../hooks/useChatTrigger';
import { planPromptRun, type ChatDestination, type PromptRunPlan } from '../lib/prompt-run-target';
import { useSlashMentions } from '../hooks/useSlashMentions';
import { useChatScroll } from '../hooks/useChatScroll';
import { useChatTts } from '../hooks/useChatTts';
import { useChatComposer } from '../hooks/useChatComposer';
import { resolveDropdownAction } from '../lib/slash-mentions';
import {
  useChatPanes, useChatPaneShortcuts,
  CHAT_PANE_LEFT_WIDTH_DEFAULT, CHAT_PANE_RIGHT_WIDTH_DEFAULT, CHAT_PANE_WIDTH_MIN, CHAT_PANE_WIDTH_MAX,
} from '../hooks/useChatPanes';
import PaneResizeHandle from './chat/PaneResizeHandle';
import { useChatActivity } from '../hooks/useChatActivity';
import { useChatProjects } from '../hooks/useChatProjects';
import { useRoomsHost } from './rooms/useRoomsHost';
import NeedsYouLine from './chat/nav/NeedsYouLine';
import { useNoticeQueue } from '../hooks/useNoticeQueue';
import { CHAT_NOTICE_EVENT, showChatNotice, type ChatNoticeDetail } from '../lib/chat-notice';
import { ChatNoticeScope } from '../contexts/chat-notice-scope';
import { isSameChatView, type ChatView } from '../lib/chatViewModel';
import { pickWorkspaceChat, setChatPendingDiscard } from '../lib/workspace-chat';
import {
  chatDidMove, createProjectChat, deleteProjectChat, moveProjectChat, updateProjectChat, GENERAL_PROJECT_ID,
} from '../lib/api/chat-projects';
import type { AgentBackendName } from '../hooks/useWorkspaceAgentSocket';
import type { ChatBackendName, ContinuedFrom } from '../hooks/useChatSocket';
import type { ThreadDiff } from '../lib/types/thread';
import {
  chatTabsReducer, initialTabsState, activeTab as activeTabOf, tabKey, terminalTabKey, viewForTab, projectIdOfTab, navKeyOfTab,
  openNavKeys, MAIN_TAB, MAIN_TAB_KEY, canSplit, paneKeys, pinnedGeneralChatId, type ChatTab, type SplitSide,
} from './chat/chat-tabs';
import { paneLayout, CHAT_MIN_WIDTH, type PanePlacement } from './chat/chat-pane-layout';
import ChatTabs, { type ChatTabView } from './chat/ChatTabs';
import ChatTabsSheet from './chat/ChatTabsSheet';
import GeneralPinnedPane from './chat/GeneralPinnedPane';
import OpenChatsList, { type RunningChatView } from './chat/OpenChatsList';
import { usePageTitle } from '../hooks/usePageTitle';
import ChatMobileSheet from './chat/ChatMobileSheet';
import ChatSidePane from './chat/ChatSidePane';
import EmptyChatSuggestions from './chat/EmptyChatSuggestions';
import ChatNavigator, { type NavRevealRequest } from './chat/nav/ChatNavigator';
import { ChatRowMenu, HarnessMenu, TerminalRowMenu, ViewMenu, type ChatHarness, type DiscardOffer } from './chat/nav/NavMenus';
import { AgentRowMenu, RoomRowMenu, WorkspaceRowMenu } from './chat/nav/ScopeMenus';
import type { AgentWake } from './chat/nav/ProjectGroup';
import { moveTargetsOf } from './chat/nav/scope-model';
import { PreviousChatOffer } from './chat/PreviousChatOffer';
import { ChatNotices } from './chat/ChatNotices';
import { BackToChat } from './chat/BackToChat';
import { ChatTitles } from '../contexts/chat-titles';
import type { SwipeDir } from '../lib/swipe';
import { toNavProjects, chatNavKey, terminalNavKey, terminalTargetOf } from './chat/nav/nav-adapter';
import { anythingRunning, overallLoudest, projectsMatchingQuery, managerChatOf, generalChatOf, GENERAL_MANAGER_AGENT, MANAGER_GROUP_ID, MANAGER_NAME, runningElsewhere, EMPTY_CHAT_TITLE, chatIdentity, voiceChatNumbers } from './chat/nav/nav-model';
import type { NavChat, NavFilter, NavProject } from './chat/nav/types';
import type { RoomSummary } from '../lib/types';
import { useChatNavView } from '../hooks/useChatNavView';
import { useWakeChange, useWakeState, wakeActionFor } from '../hooks/useAgentWake';
import { useWorkspaces } from '../hooks/useWorkspaces';
import { useChatTabsSync } from '../hooks/useChatTabsSync';

// Per-chat Fast override cycles Auto (null) -> On (true) -> Off (false) -> Auto.
function nextFastOverride(current: boolean | null): boolean | null {
  if (current === null) return true;
  if (current === true) return false;
  return null;
}

// The left ("Chats") and right ("Explorer") side panes share one wrapper shape:
// pushed panes sit in flow at their own width (full screen); overlaid ones
// float over the chat at the panel's edge (docked, floating, a narrow full
// screen); a phone always gets a full sheet. No side rails since calm D11.
function paneWrapperClass(placement: PanePlacement, isMobile: boolean): string {
  if (placement === 'push') return 'relative shrink-0 h-full min-h-0';
  if (isMobile) {
    // Covers the WHOLE panel content area (chat-panes is its positioned
    // ancestor) -- `fixed ... top-12` used to resolve against the viewport in
    // theory but the panel's own translateX transform makes it a containing
    // block for a fixed descendant, so `top-12` cut 48px into the PANEL's own
    // top instead of the viewport's, leaving the tab strip visible in that
    // gap. `absolute inset-0` has no such trap.
    return 'absolute inset-0 z-50 flex flex-col min-h-0';
  }
  // Opaque, not the pane's own translucent aside -- an overlay over live chat
  // text must not let it bleed through.
  return 'absolute top-0 bottom-0 z-30 min-h-0 shadow-lg bg-[var(--bg-primary)]';
}

function paneWrapperStyle(
  placement: PanePlacement, isMobile: boolean, side: 'left' | 'right', width: number,
): { width: number; left?: number; right?: number } | undefined {
  if (placement === 'push') return { width };
  if (isMobile) return undefined;
  return side === 'left' ? { left: 0, width } : { right: 0, width };
}

const STORAGE_KEY = 'secretary-chat-panel-open';
const TAB_STORAGE_KEY = 'secretary-chat-panel-tab';
const MODEL_STORAGE_KEY = 'secretary-chat-model';

// Shared by the left and right side panes' overlay backdrop (see the
// "desktop overlay dims the chat" comment at its first use below).
const PANE_OVERLAY_BACKDROP_CLASS = 'absolute inset-0 z-20 bg-scrim';

/** A chat worth discarding: a real chat (not a terminal) with messages in it. */
const isDiscardable = (row: NavChat): row is NavChat & { harness: ChatHarness } =>
  row.harness !== 'terminal' && (row.messageCount ?? 0) > 0;
const isReplying = (row: NavChat) => row.state === 'running' || row.state === 'queued';
/** The name a chat link and the "Back to" row show: a Chief chat reads "Chief". */
const linkTitleOf = (row: NavChat) => (row.agent === GENERAL_MANAGER_AGENT ? MANAGER_NAME : row.title);

/*
 * Below this PANEL width the chat header collapses its controls into the
 * overflow menu.
 *
 * Measured, not chosen. The expanded control row needs 722px, and the box it
 * gets is the panel minus the tab pair (151px), the close button (36px) and
 * padding -- about `panel - 225`. So it only genuinely fits from ~947px up:
 *
 *     panel 660 -> 14 controls need 722 in 434  (+287 over)
 *     panel 720 -> 14 controls need 722 in 494  (+227 over)   <- half of 1440
 *     panel 860 -> 14 controls need 722 in 634  (+87 over)
 *     panel 960 -> fits
 *
 * At 640 the old value let the EXPANDED header render from 641px upward, where
 * it was over-subscribed by up to 287px: every control compressed, gaps fell to
 * 4px, and labels collided. Half-screen on a 1440 display is 720px, landing in
 * the worst of that band, which is exactly what the owner reported.
 *
 * The consequence, stated plainly: on a 1440 display the panel caps at 720, so
 * the chat header is now always the compact form there. That is the right
 * trade -- the compact form puts the model and backend pickers one click deep
 * in a menu that has room for them, instead of showing fourteen controls that
 * do not fit.
 */
const NARROW_THRESHOLD = 950;

type PanelTab = 'chat' | 'terminal';

/**
 * A tab's view WITH its chat. `chat-tabs#viewForTab` names only the workspace;
 * the view sync here needs the chat as well, so a view naming a chat (a
 * delivered spoken turn) moves the tab when another chat of that workspace is
 * active, and a tab change within one workspace updates the view's chat.
 */
function viewOfTab(tab: ChatTab): ChatView {
  return tab.kind === 'agent' ? { kind: 'agent', workspaceId: tab.workspaceId, chatId: tab.chatId } : viewForTab(tab);
}

/**
 * Everything under the panel is in `ChatNoticeScope`, INCLUDING the hooks the
 * panel body itself calls (useAttachments, the composer's drop and screen
 * attach): a component cannot read a context it provides, so the scope sits
 * on this wrapper rather than on ChatPanelBody's own JSX.
 */
export default function ChatPanel() {
  return (
    <ChatNoticeScope.Provider value={true}>
      <ChatPanelBody />
    </ChatNoticeScope.Provider>
  );
}

function ChatPanelBody() {
  const [isOpen, setIsOpen] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  // The open-chat tabs (mock D). One is active; its view is the only chat view
  // mounted besides the panel-owned main surface and terminal (see
  // components/chat/AGENTS.md, "mount only the active tab"). Starts on the
  // terminal when the panel was left there, as the old chat|terminal pair did.
  const [tabsState, dispatchTabs] = useReducer(
    chatTabsReducer,
    undefined,
    () => initialTabsState({ terminal: loadString(TAB_STORAGE_KEY, 'chat', ['chat', 'terminal']) === 'terminal' }),
  );
  const active = activeTabOf(tabsState);
  const activeKey = tabsState.activeKey;
  // What the old chat|terminal pair called the active tab: the header's pair
  // and the persisted key still speak in these terms.
  const activeTab: PanelTab = active.kind === 'terminal' ? 'terminal' : 'chat';
  const openTab = useCallback((tab: ChatTab) => dispatchTabs({ type: 'open', tab }), []);
  const showMain = useCallback(() => dispatchTabs({ type: 'open', tab: MAIN_TAB }), []);
  // The last terminal tab shown. The header's Terminal button and the spoken
  // "show terminal" reopen it (or activate it, if still open).
  const lastTerminalRef = useRef<{ projectId: string; id: string | null }>({ projectId: GENERAL_PROJECT_ID, id: null });
  const showTerminal = useCallback(() => dispatchTabs({ type: 'open', tab: { kind: 'terminal', ...lastTerminalRef.current } }), []);
  // The live terminal list, kept in a ref (assigned where the feed is read, below)
  // so the open event can find the server's last viewed terminal in it.
  const terminalRowsRef = useRef<TerminalRow[] | null>(null);
  // "Show terminal": the pick a caller named (a spoken "terminal two"), else the
  // terminal the SERVER saw viewed last when it is still listed, else the last tab
  // shown on this device.
  const openTerminal = useCallback((pick?: { id: string; projectId: string }) => {
    const lastViewed = getLastViewedTerminal();
    const row = lastViewed === null ? undefined : terminalRowsRef.current?.find((r) => r.id === lastViewed);
    const target = pick ?? (row ? { id: row.id, projectId: row.workspaceId ?? GENERAL_PROJECT_ID } : null);
    if (target) dispatchTabs({ type: 'open', tab: { kind: 'terminal', id: target.id, projectId: target.projectId } });
    else showTerminal();
  }, [showTerminal]);
  // ONE terminal surface PER PROJECT that has had a terminal tab, each mounted
  // for good once mounted: closing a project's last terminal tab only hides its
  // surface, so its PTY views survive (components/terminals/AGENTS.md "never
  // unmount to hide"). General is mounted from the start, as before.
  const [terminalProjects, setTerminalProjects] = useState<string[]>(() => [GENERAL_PROJECT_ID]);
  const missingTerminalProjects = tabsState.tabs.filter((t) => t.kind === 'terminal' && !terminalProjects.includes(t.projectId));
  if (missingTerminalProjects.length > 0) {
    setTerminalProjects([...terminalProjects, ...new Set(missingTerminalProjects.map(projectIdOfTab))]);
  }
  // The project whose surface is in front: the active terminal tab's, else the
  // last one shown. Only it gets the voice socket (one terminal per STT stream).
  const [frontTerminalProject, setFrontTerminalProject] = useState(GENERAL_PROJECT_ID);
  if (active.kind === 'terminal' && active.projectId !== frontTerminalProject) setFrontTerminalProject(active.projectId);
  useEffect(() => {
    if (active.kind === 'terminal' && active.id !== null) lastTerminalRef.current = { projectId: active.projectId, id: active.id };
  }, [active]);
  // A hidden browser tab shows nothing: its terminal is not on screen, and it must
  // not claim the server-held last-viewed / voice target from a visible device.
  const [tabVisible, setTabVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const onChange = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  // The terminal ON SCREEN, published for voice (lib/terminalVoiceTarget.ts): the
  // focused tab's, only while the panel is open and the browser tab is visible. A
  // terminal tab with no terminal yet is { id: null }, so an utterance is refused
  // rather than sent to the chat.
  const displayedTerminalId = isOpen && tabVisible && active.kind === 'terminal' ? active.id : undefined;
  const displayedTerminalProject = isOpen && tabVisible && active.kind === 'terminal' ? active.projectId : null;
  useEffect(() => {
    publishDisplayedTerminal(displayedTerminalProject === null || displayedTerminalId === undefined
      ? null : { id: displayedTerminalId, projectId: displayedTerminalProject });
    return () => publishDisplayedTerminal(null);
  }, [displayedTerminalId, displayedTerminalProject]);
  const onTerminalFocused = useCallback((projectId: string, id: string | null) => {
    dispatchTabs({ type: 'terminalFocused', projectId, id });
  }, []);
  // An unsent draft per agent tab, keyed the same way the tab itself is. Lives
  // here (not in a ref inside AgentChatView) because that view is UNMOUNTED
  // when its tab is not active -- ChatPanel is the one thing that survives a
  // tab switch. A plain ref, not state: a keystroke updating it must not
  // re-render the whole panel.
  const draftsRef = useRef<Map<string, string>>(new Map());
  const closeTab = useCallback((key: string) => {
    draftsRef.current.delete(key);
    dispatchTabs({ type: 'close', key });
  }, []);

  const [input, setInput] = useState('');
  const inputRef = useRef(input);
  inputRef.current = input;
  const [cursor, setCursor] = useState(0);
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const { parseResult, items: dropdownItems } = useSlashMentions(input, cursor);


  const isMobile = useIsCompact();
  // Notices about a chat (lib/chat-notice): drawn on a line under the chat,
  // never as a toast, which covered the chat header on a phone. Posted by
  // event, so Layout (voice sends) reaches them too.
  const chatNotices = useNoticeQueue();
  const showNotice = chatNotices.show;
  useEffect(() => {
    const onNotice = (e: Event) => {
      const { type, message, duration, action } = (e as CustomEvent<ChatNoticeDetail>).detail;
      showNotice(type, message, duration, action);
    };
    window.addEventListener(CHAT_NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(CHAT_NOTICE_EVENT, onNotice);
  }, [showNotice]);
  const keyboardHeight = useKeyboardHeight(isMobile);
  const location = useLocation();
  const navFitWidthRef = useRef(0);


  const {
    panelRef,
    panelWidth,
    panelMode,
    panelStyle,
    panelClasses,
    resizeDrag,
    handleHeaderPointerDown,
    toggleMode,
    toggleFullscreen,
    setWidthPreset,
    widthPreset,
    cycleWidth,
  } = usePanelLayout({ isOpen, isMobile, keyboardHeight, extraSnapWidths: () => [navFitWidthRef.current] });

  // THE PANEL YIELDS TO NAVIGATION. A panel covering the page hid every page
  // change made underneath it (owner report, 2026-09-27). On desktop only
  // fullscreen covers it, so a pathname change drops that to docked and the
  // picked page shows beside the chat. On a COMPACT screen the panel is always
  // a full-width sheet, so the change CLOSES it (the Chat tab brings the same
  // chat back -- the panel is never unmounted). A query-only change is the same
  // page; a closed panel already shows the page.
  const prevPathRef = useRef(location.pathname);
  useEffect(() => {
    if (prevPathRef.current === location.pathname) return;
    prevPathRef.current = location.pathname;
    if (!isOpen) return;
    if (isMobile) setIsOpen(false);
    else if (panelMode === 'fullscreen') toggleFullscreen();
  }, [location.pathname, isOpen, isMobile, panelMode, toggleFullscreen]);

  // Panel width, measured (not viewport-based). The side panes are laid out
  // from it, and the header's collapse decision reads what is left for the
  // CHAT column -- the header spans that column now, not the whole panel.
  const [measuredWidth, setMeasuredWidth] = useState(panelWidth);
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setMeasuredWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- panelRef is stable, el captured on mount

  // Side panes: state per panel mode, persisted server-side (useChatPanes).
  // isMobile makes open/closed TRANSIENT (never persisted open) -- see
  // useChatPanes' isMobile doc and components/chat/AGENTS.md.
  const panes = useChatPanes(panelMode, { isMobile });
  // The edge drag also snaps to the width where the navigator fits BESIDE the
  // chat (paneLayout), read when a drag moves.
  useEffect(() => { navFitWidthRef.current = panes.leftWidth + CHAT_MIN_WIDTH; }, [panes.leftWidth]);
  useChatPaneShortcuts({ toggleLeft: panes.toggleLeft, toggleRight: panes.toggleRight, enabled: isOpen });
  // Docked and floating show the navigator beside the chat when both fit and
  // the explorer over it; full screen lays both out as columns (paneLayout).
  const windowMode = !isMobile && panelMode !== 'fullscreen';
  const widthPresetsProp = { active: widthPreset, onPick: setWidthPreset };
  const layout = paneLayout({
    panelWidth: measuredWidth,
    leftOpen: panes.leftOpen,
    rightOpen: panes.rightOpen,
    leftWidth: panes.leftWidth,
    rightWidth: panes.rightWidth,
    isMobile,
    windowMode,
  });
  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);
  // Escape closes an open sheet/overlay, on every platform: `layout.left` /
  // `.right` is 'overlay' for BOTH a phone sheet and the desktop narrow-width
  // overlay placement (paneLayout), so one listener covers both -- a second
  // one (e.g. inside the sheet itself) would toggle it closed and straight
  // back open. When BOTH are open as overlays at once, the RIGHT pane is
  // rendered last (chat-panes) and paints on top at equal z-index, so its
  // Escape must close first -- closing the left one instead would leave the
  // topmost pane on screen with no visible way an Escape just closed it.
  // `e.defaultPrevented` means a menu, the confirm dialog or a rename field
  // already consumed this Escape for itself (each calls preventDefault, see
  // components/chat/AGENTS.md "Escape precedence") -- without this check, one
  // Escape closed the open row menu AND the overlaid navigator behind it.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (layout.right === 'overlay') { panes.toggleRight(); return; }
      if (layout.left === 'overlay') panes.toggleLeft();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, layout.left, layout.right, panes]);

  // Ambient mode is a TAKEOVER portaled to document.body, so it is not part of
  // the panel's own layout and deliberately survives the panel being closed.
  const [ambientOpen, setAmbientOpen] = useState(false);

  // Which conversation this window shows: the main chat, or a rostered voice
  // agent (multi-mode routing). The AGENT VIEW REPLACES the whole main surface
  // -- header included, because the header's model/backend/TTS controls must
  // describe the conversation on screen -- but replaces it with CSS `hidden`,
  // never an unmount: ChatPanel is never unmounted (the terminal's PTY lives
  // here), and a view switch must not become the first thing to break that.
  const chatView = useChatView();
  const activeAgent = active.kind === 'agent' ? active : null;

  // SPLIT VIEW (docs/plans/2026-10-30-chat-split-view.md): full screen only, and
  // only while both chats keep CHAT_MIN_WIDTH; otherwise the focused chat shows
  // alone and the saved split waits untouched. The focused pane IS the active
  // tab; the other pane is passive -- visible and typeable, no mic, no speech.
  const splitAvailable = !isMobile && panelMode === 'fullscreen';
  const splitTooNarrow = splitAvailable && layout.centerWidth < 2 * CHAT_MIN_WIDTH;
  const splitPanes = splitAvailable && !splitTooNarrow ? paneKeys(tabsState) : null;
  const otherKey = splitPanes ? tabsState.split.otherKey : null;
  const otherTab = otherKey === null ? null : tabsState.tabs.find((t) => tabKey(t) === otherKey) ?? null;
  // WHERE THE NEXT NAVIGATOR PICK GOES (owner, 2026-11-09): "click a side, then
  // choose what it shows". A press in a passive agent or terminal pane focuses it
  // (focusPane), so picks follow focus. The pinned General pane cannot take focus
  // by a press (2026-11-01: that swapped and reloaded both chats), so a press
  // there only records `pickOtherFor` = the focused key at that moment: NAVIGATOR
  // picks then fill the OTHER pane (openToSide / generalToSide). Keyed to the
  // focus, so any focus change (Use mic here, Alt+[ ], a press elsewhere) ends it
  // by itself; the split or the panel closing clears it. Chat links, Ctrl+K and
  // the other selectNavChat callers ignore it. Drawn as a DASHED accent edge;
  // the focused pane (mic, read-aloud) keeps the solid one.
  const [pickOtherFor, setPickOtherFor] = useState<string | null>(null);
  const picksToOther = pickOtherFor !== null && pickOtherFor === activeKey && otherKey !== null;
  const pickTargetKey = picksToOther ? otherKey : activeKey;
  const splitShown = splitPanes !== null;
  useEffect(() => {
    if (!isOpen || !splitShown) setPickOtherFor(null);
  }, [isOpen, splitShown]);
  const otherAgent = otherTab?.kind === 'agent' ? otherTab : null;
  /** A second General chat in the other pane (chat-tabs `general:<chatId>`). */
  const otherGeneralChat = pinnedGeneralChatId(otherKey);
  const mainPassive = otherKey === MAIN_TAB_KEY;
  // TERMINAL PANES (docs/plans/2026-11-09-split-terminal-pane.md and
  // 2026-11-09-two-terminal-panes.md): the terminals in the split, focused or not --
  // one or two, never two of one project (chat-tabs). Each one's project surface
  // shows in a pane of its own instead of inside the main surface (`terminalHostOf`).
  const splitLeft = splitPanes?.left ?? null;
  const splitRight = splitPanes?.right ?? null;
  const paneTerminals = useMemo(() => tabsState.tabs.filter((t): t is Extract<ChatTab, { kind: 'terminal' }> =>
    t.kind === 'terminal' && (tabKey(t) === splitLeft || tabKey(t) === splitRight)), [tabsState.tabs, splitLeft, splitRight]);
  /** The terminal a project's surface shows: its pane's, else the focused terminal tab's. */
  const shownTerminalOf = (projectId: string) =>
    paneTerminals.find((t) => t.projectId === projectId)
      ?? (active.kind === 'terminal' && active.projectId === projectId ? active : null);
  /** The main surface shows: hidden behind an agent chat when it is in no pane. */
  const mainHidden = splitPanes ? splitPanes.left !== MAIN_TAB_KEY && splitPanes.right !== MAIN_TAB_KEY : !!activeAgent;
  /** What the main surface shows; with a terminal pane, its terminal is elsewhere. */
  const mainShows: PanelTab = paneTerminals.length > 0 ? 'chat' : activeTab;
  // ONE element PER PROJECT holds its terminal surface for the panel's life, and is
  // MOVED (appendChild) between places -- inside the main surface, or the pane showing
  // that project's terminal -- never re-rendered elsewhere: a remount re-attaches
  // every terminal, which replays its scrollback and resizes the shell to the new
  // view. One per project is what lets two projects' terminals sit side by side.
  const [terminalHosts] = useState(() => new Map<string, HTMLElement>());
  const terminalHostOf = (projectId: string) => {
    let el = terminalHosts.get(projectId);
    if (!el) {
      el = document.createElement('div');
      el.className = 'h-full';
      terminalHosts.set(projectId, el);
    }
    return el;
  };
  // A second terminal of a project already showing one in the OTHER pane: that
  // project's surface shows both side by side (owner, 2026-11-09), never a split.
  const [pairRequest, setPairRequest] = useState<(ShowPairRequest & { projectId: string }) | null>(null);
  /** Terminal `id` of `projectId` asked into the pane `targetKey` (the other pane, or
   *  the focused one): when another terminal of that project is on screen in a
   *  DIFFERENT pane, ask its surface to show both side by side and say so -- the one
   *  rule for every path that puts a terminal in a pane (navigator, tab strip). */
  const pairInstead = useCallback((projectId: string, id: string | null, targetKey: string | null): boolean => {
    if (id === null) return false;
    const onScreen = active.kind === 'terminal' ? [...paneTerminals, active] : paneTerminals;
    const same = onScreen.find((t) => t.projectId === projectId && t.id !== null && t.id !== id);
    if (!same || tabKey(same) === targetKey) return false;
    setPairRequest({ projectId, first: same.id as string, second: id, nonce: Date.now() });
    showChatNotice('info', 'Both terminals are in one project: shown side by side in its pane');
    return true;
  }, [active, paneTerminals]);
  const paneSideOf = (key: string): SplitSide | null => (!splitPanes ? null : splitPanes.left === key ? 'left' : 'right');
  // Each pane's read-aloud channel follows its SIDE, which focus never moves, so
  // a mounted view is never re-tagged (lib/tts-event-source.ts).
  const ttsSourceFor = (side: SplitSide) => (side === 'left' ? CHAT_WINDOW_AGENT_TTS_SOURCE : CHAT_WINDOW_AGENT_SIDE_TTS_SOURCE);
  const focusedSide = tabsState.split.side;
  const otherSide: SplitSide = focusedSide === 'left' ? 'right' : 'left';
  /** A pane wrapper's place and edge: the focused one carries the solid accent top
   *  edge, a different pick target (pickOtherFor) a dashed one. */
  const paneFrame = (key: string) => {
    const side = paneSideOf(key);
    if (!side) return { className: '', style: undefined };
    const edge = key === activeKey ? 'border-t-2 border-t-accent'
      : key === pickTargetKey ? 'border-t-2 border-dashed border-t-accent'
        : 'border-t-2 border-t-transparent';
    return { className: `${edge} ${side === 'right' ? 'border-l border-l-line' : ''}`, style: { order: side === 'left' ? 1 : 2 } };
  };
  // A header folds by the width of ITS pane: half the column when split.
  const showCollapsed = isMobile || (splitPanes ? layout.centerWidth / 2 : layout.centerWidth) < NARROW_THRESHOLD;


  const { models } = useModels();
  // What "Default" resolves to for THIS surface, so the picker can name it and a
  // reset is distinguishable from a reset that did nothing. Chat resolves against
  // the data root, so the Settings default_model is genuinely what it falls back
  // to (Tier 2 in resolveDefaultModel), and pi's settings.json after it, which only
  // the server can read -- so the SERVER answers (chat UX F). The workspace agent's
  // pi lane resolves against the data root too since 2026-10-17.
  const defaultModelSpec = usePiDefaultModel();
  const [chatModel, setChatModel] = useState<string | null>(
    () => localStorage.getItem(MODEL_STORAGE_KEY) || null
  );
  // Whether the active chat model can receive images. Permissive when the model
  // is unknown (null spec / not yet loaded / no input field) -- the server guard
  // is the authoritative safety net; this only annotates the composer.
  const activeModelInfo = models.find((m) => `${m.provider}/${m.id}` === chatModel);
  const imagesSupported = !activeModelInfo || !activeModelInfo.input || activeModelInfo.input.includes('image');
  const [includeGraph, setIncludeGraph] = useState(
    () => localStorage.getItem('chat_include_graph') === 'true'
  );
  const [includeInsights, setIncludeInsights] = useState(
    () => localStorage.getItem('chat_include_insights') === 'true'
  );

  const {
    messages,
    errorCount,
    isConnected,
    isStreaming,
    isStopping,
    queuedIds,
    cancelQueued,
    editQueued,
    currentStreamText,
    liveActivity,
    agentPhase,
    phaseStartedAt,
    chatId,
    chatTitle,
    parentChatId,
    chatListVersion,
    sendPrompt,
    sendProactivePrompt,
    abort,
    newSession,
    setAgent,
    reloadModel,
    backend,
    setBackend,
    fastOverride,
    fastGlobal,
    setFastOverride,
    openChat,
    setWatching,
    rewindToMessage,
    undoRewind,
    forkFromMessage,
    renameChat,
    pinChat,
    archiveChat,
    deleteChat,
    onRewoundPromptRef,
    onContinuedFromRef,
    onRestoreDraftRef,
    newSessionThenSend,
    startStt,
    stopStt,
    sendAudioBinary,
    sttPeek,
    sttResult,
    turnVerdict,
    checkTurn,
    captureClaim,
    startTts,
    stopTts,
    speakMessage,
    onTurnEndRef,
    onAgentEndRef,
    ownTurn,
    isOwnTurn,
    onOwnTurnStartRef,
    setTtsAuto,
    onServerModelSyncRef,
    factoryConfig,
    factoryPipeline,
    subagentTrace,
    isFactoryRunning,
    setFactoryConfig,
    skipFactory,
  } = useSharedChatSocket();
  // What ambient mode shows as "the last turn". Only computed while it is
  // open: messages changes on every token, and this would otherwise walk the
  // whole history once per delta for a surface nobody is looking at.
  const lastQuestion = useMemo(() => {
    if (!ambientOpen) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i].content;
    }
    return null;
  }, [ambientOpen, messages]);

  const ambientAnswer = useMemo(() => {
    if (!ambientOpen) return null;
    if (isStreaming && currentStreamText) return currentStreamText;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return messages[i].content;
    }
    return null;
  }, [ambientOpen, messages, isStreaming, currentStreamText]);

  // The hands-free agent now speaks on THIS socket (see useWakeAgent), so its
  // spoken turn arrives as sendPrompt's own optimistic user message and its reply
  // as the same turn_end/agent_end every typed turn produces. The window event
  // that used to re-inject the turn, and the merge that interleaved it, are gone.

  // The switcher's badges for the MAIN entry: working while a turn is in
  // flight, unread when the transcript grows while an agent view is displayed.
  // Zero is never reported, same rule as RosterAgentSocket: an empty list is
  // indistinguishable from history not yet recovered.
  const noteViewActivity = chatView.noteViewActivity;
  useEffect(() => {
    noteViewActivity(MAIN_CHAT_VIEW_KEY, { busy: isStreaming });
  }, [noteViewActivity, isStreaming]);
  const messageCount = messages.length;
  useEffect(() => {
    if (messageCount > 0) noteViewActivity(MAIN_CHAT_VIEW_KEY, { messageCount });
  }, [noteViewActivity, messageCount]);

  // The header's history button toggles the navigator (the left pane), which
  // replaced the history panel.
  const historyOpen = panes.leftOpen;
  const toggleHistory = panes.toggleLeft;

  // Inline chat-title rename state
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  // 8-second "Undo rewind" banner; Undo restores the removed messages in this chat.
  const { rewindUndo, show: showRewindUndo, clear: clearRewindUndo } = useRewindUndo();

  // Persist chatModel to localStorage whenever it changes
  useEffect(() => {
    if (chatModel) localStorage.setItem(MODEL_STORAGE_KEY, chatModel);
    else localStorage.removeItem(MODEL_STORAGE_KEY);
  }, [chatModel]);

  // Sync chat model FROM server on connect (server is the single source of truth).
  // The server sends `chatModel` in the `chat_history` WS message on connect.
  useEffect(() => {
    onServerModelSyncRef.current = (serverModel: string | null) => {
      setChatModel(serverModel);
    };
    return () => { onServerModelSyncRef.current = null; };
  }, [onServerModelSyncRef]);

  // Reset title-edit draft whenever the active chat title changes.
  useEffect(() => {
    setTitleDraft(chatTitle || '');
    setTitleEditing(false);
  }, [chatTitle, chatId]);

  const commitTitleEdit = useCallback(() => {
    if (!chatId) { setTitleEditing(false); return; }
    const trimmed = titleDraft.trim();
    // Only send if it actually changed (server rejects empty-string differently than null).
    if (trimmed && trimmed !== (chatTitle || '')) {
      renameChat(chatId, trimmed);
    }
    setTitleEditing(false);
  }, [chatId, chatTitle, renameChat, titleDraft]);

  const cancelTitleEdit = useCallback(() => {
    setTitleDraft(chatTitle || '');
    setTitleEditing(false);
  }, [chatTitle]);

  const handleUndoRewind = useCallback(() => {
    undoRewind();
    clearRewindUndo();
  }, [undoRewind, clearRewindUndo]);

  const serverSttProps = useMemo(() => ({
    startStt,
    stopStt,
    sendAudioBinary,
    sttPeek,
    sttResult,
    isConnected,
    // End-of-turn scoring, so a thinking pause does not cut the user off.
    checkTurn,
    turnVerdict,
    // The connection's ONE capture stream, arbitrated: the hands-free agent runs
    // on this same socket, and dropping this field here would silently restore the
    // bug where a wake turn streamed into the composer's stream.
    captureClaim,
  }), [startStt, stopStt, sendAudioBinary, sttPeek, sttResult, isConnected, checkTurn, turnVerdict, captureClaim]);

  const {
    attachments,
    addFiles,
    addImage,
    removeAttachment,
    clearAll: clearAttachments,
    getProcessedData,
    hasAttachments,
  } = useAttachments();

  // One screenshot into the same attachment chips the paperclip fills.
  // `undefined` where the platform cannot capture a screen, which is what
  // hides the button on a phone rather than letting it fail.
  const onScreenCapture = useScreenAttach(addImage);
  // ChatPanel is mounted in Layout, so this share is GLOBAL and survives
  // navigation between pages -- the point of watching a screen while working.
  const screenShare = useComposerScreenShare({
    // The consumer that turns a changed screen into a turn. Without one wired,
    // the hook refuses to be proactive at all and the switch is not offered.
    onProactive: sendProactivePrompt,
    // Never interject onto a busy session: the answer the person actually
    // asked for would queue behind a question nobody asked.
    turnInFlight: isStreaming,
  });
  // Named on its own so handleSend can list the FUNCTION in its deps rather
  // than the whole share object. It is deliberately a fresh function every
  // render (see useComposerScreenShare#takeFrames), which is what stops a send
  // handler holding a copy that reads `active: false` and drops the frames.
  const takeShareFrames = screenShare.takeFrames;

  // --- TTS audio output: the shared hook, one copy with AgentLane ---
  // `displayed`: this socket stays on the main chat while an agent tab is on
  // screen, and that chat (the General Manager) must not speak over it. The
  // agent's own view speaks; Layout cues the main chat's finish instead.
  const tts = useChatTts({
    source: CHAT_TTS_SOURCE,
    socket: {
      isConnected, startTts, stopTts, speakMessage, setTtsAuto,
      onTurnEndRef, onAgentEndRef, ownTurn, isOwnTurn, onOwnTurnStartRef,
    },
    messages,
    displayed: active.kind === 'main',
  });
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const [showMobileModelPicker, setShowMobileModelPicker] = useState(false);

  /**
   * Location used to be attached HERE, and that was the bug: this composer is
   * not the only way a turn is sent. The wake agent lives in Layout and calls
   * `sendPrompt` directly, so every spoken turn carried nothing while every
   * typed one carried a position. The rule now lives in `useChatSocket` itself,
   * which every path already goes through -- see `ChatSocketProvider`.
   */

  // Say so when a council or ralph loop the user started finishes. Gated on the SAME
  // condition that already reads replies aloud: if the app is speaking to you, it
  // should tell you when the thing you asked for is done. It rides the multiplexed
  // /api/stream hub that is already open -- no new connection, no server code, and no
  // agent turn (a turn here was measured at 72-300s).
  useVoiceWatch(useStreamHubClient(), {
    enabled: tts.enabled && tts.autoPlay,
    speak: useCallback((text: string) => {
      tts.speak(text, 'voice-watch-' + Date.now(), { autoPlay: true });
    }, [tts]),
  });


  // Drag / drop / paste: the ONE shared handler set. The main chat has no
  // workspace, so a dropped file is saved into the project UPLOADS/ dir and the
  // saved path is added to whatever the user has already typed.
  const drop = useComposerDrop({
    scope: PROJECT_COMPOSER_SCOPE,
    onInsertReference: (reference) => setInput((prev) => appendReference(prev, reference)),
    onInlineImages: addFiles,
  });

  // Shell-style command history: ChatPanel's alone, so it rides in as the
  // composer's unhandled-key fallback rather than becoming a flag on the hook.
  const handleHistoryKeys = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'ArrowUp' && !input) {
      e.preventDefault();
      if (commandHistory.length > 0) {
        const nextIndex = historyIndex === -1 ? commandHistory.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(nextIndex);
        setInput(commandHistory[nextIndex]);
      }
      return;
    }
    if (e.key === 'ArrowDown' && historyIndex !== -1) {
      e.preventDefault();
      if (historyIndex >= commandHistory.length - 1) {
        setHistoryIndex(-1);
        setInput('');
      } else {
        const nextIndex = historyIndex + 1;
        setHistoryIndex(nextIndex);
        setInput(commandHistory[nextIndex]);
      }
    }
  }, [input, commandHistory, historyIndex]);

  // Composer refs + handlers, shared with AgentLane and AgentDock. Placed after
  // `drop` because the paperclip and a drop must take the same path.
  const {
    textareaRef, fileInputRef, inputAreaRef, dropdownRef,
    onInputChange: handleInputChange, onKeyDown: handleKeyDown,
    onFilePick: handleFilePick, onFileInputChange: handleFileInputChange,
    onVoiceTextUpdate: handleVoiceTextUpdate, onQuickPrompt: handleQuickPrompt,
    focus: focusComposer,
  } = useChatComposer({
    input, setInput, setCursor,
    onSend: () => handleSend(),
    onAbort: abort,
    isStreaming,
    acceptFiles: drop.acceptFiles,
    // ChatPanel resets its history cursor whenever the text changes.
    onTextChanged: () => setHistoryIndex(-1),
    onUnhandledKeyDown: handleHistoryKeys,
  });

  // The main chat's half of the spoken-text destination. Registered under the
  // main key, so it takes a dictate payload only while the main chat is what
  // the window shows -- an agent view registers its own and wins there.
  //
  // It sits BELOW useChatComposer because it now takes that hook's textareaRef:
  // the appender splices at the live caret when the composer has focus, and
  // reads `selectionStart` off the DOM rather than the `cursor` state, which
  // nothing updates on a click or an arrow key.
  const appendSpokenText = useSpokenComposerInsert(textareaRef, setInput);
  useComposerSeed(MAIN_CHAT_VIEW_KEY, appendSpokenText);
  // The live words a wake turn or desk dictation is hearing for this chat.
  const remotePreview = useComposerPreview(MAIN_CHAT_VIEW_KEY, textareaRef);

  // Allow opening the panel from anywhere (e.g. the workspace header Chat
  // button, since the desktop chat pill is not drawn on workspace pages). An optional
  // `seed` on the event prefills the composer (NOT auto-sent) and focuses it;
  // an optional `agent` preselects one expert, which is the Expert Page's Talk
  // control -- the same `set_agent` the slash-mention menu sends, so the server
  // loads the role and switches backend exactly as it already does.
  useEffect(() => {
    const open = (e: Event) => {
      setIsOpen(true);
      const { seed, agent, tab, intent, terminal } = (e as CustomEvent).detail ?? {};
      // The spoken "show terminal" action: open the panel ON its terminal tab.
      // Before seed/agent, which force the chat tab -- a caller passing both
      // asked for two tabs at once and the chat (where the seed lands) wins.
      if (tab === 'terminal') openTerminal(terminal);
      // With intent 'new' the agent belongs to the NEW chat (the intent
      // listener below binds it there); setting it here would retarget the
      // chat that was open (LIBA-13).
      if (typeof agent === 'string' && agent && intent !== 'new') {
        setAgent(agent);
        showMain();
      }
      if (typeof seed === 'string' && seed) {
        setInput(seed);
        showMain();
        // Focus after the panel commits its open/slide-in transition.
        setTimeout(() => focusComposer(), 0);
      }
    };
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, open);
    return () => window.removeEventListener(OPEN_CHAT_PANEL_EVENT, open);
  }, [focusComposer, setAgent, showMain, openTerminal]);
  // When the server acknowledges a rewind, it includes the rewound prompt
  // (the text the user had typed for the now-dropped turn). Re-populate the
  // textarea with that prompt so the user can edit and re-send, and show the
  // 8-second undo banner.
  useEffect(() => {
    onRewoundPromptRef.current = (prompt: string) => {
      // Never overwrite a draft. A rewind may come from the agent (any tab viewing
      // the chat), so only an empty composer is refilled; the undo banner shows either way.
      if (!inputRef.current) setInput(prompt);
      // A background tab must not be forced open or focused by an agent's rewind.
      const visible = !document.hidden;
      if (visible) {
        setIsOpen(true);
        showMain();
      }
      showRewindUndo(prompt);
      // Focus textarea after React commits the new input value.
      if (visible) window.setTimeout(() => focusComposer(), 40);
    };
    return () => { onRewoundPromptRef.current = null; };
  }, [onRewoundPromptRef, focusComposer, showMain, showRewindUndo]);

  // The one harness rule (chat UX plan E): a harness picked on a USED chat opens a
  // NEW chat continuing it, in place of the old one. Say so, and where it came from
  // -- the old chat is still in the list, unchanged. General chats hear it on the
  // main socket; workspace chats through onAgentChatCreated below.
  const toastContinued = useCallback((from: ContinuedFrom, harness: ChatBackendName) => {
    showChatNotice('info', `Continued on ${harness === 'pi' ? 'Pi' : 'Claude Code'} from ${from.title ? `"${from.title}"` : 'the previous chat'}`);
  }, []);
  useEffect(() => {
    onContinuedFromRef.current = toastContinued;
    return () => { onContinuedFromRef.current = null; };
  }, [onContinuedFromRef, toastContinued]);

  // A stop returns the words of prompts the agent never read: appended, so
  // anything already typed survives.
  useEffect(() => {
    onRestoreDraftRef.current = (text: string) => {
      setInput((prev) => appendRestoredDraft(prev, text));
      focusComposer();
    };
    return () => { onRestoreDraftRef.current = null; };
  }, [onRestoreDraftRef, focusComposer]);


  // Persist open/closed state and tab
  useEffect(() => {
    saveToStorage(STORAGE_KEY, String(isOpen));
    publishChatPanelOpen(isOpen);
  }, [isOpen]);

  // The header toggle and the phone's Chat tab (lib/chat-open#toggleChatPanel);
  // the phone's page tabs close it (lib/chat-open#closeChatPanel).
  useEffect(() => {
    const toggle = () => setIsOpen((prev) => !prev);
    const close = () => setIsOpen(false);
    window.addEventListener(TOGGLE_CHAT_PANEL_EVENT, toggle);
    window.addEventListener(CLOSE_CHAT_PANEL_EVENT, close);
    return () => {
      window.removeEventListener(TOGGLE_CHAT_PANEL_EVENT, toggle);
      window.removeEventListener(CLOSE_CHAT_PANEL_EVENT, close);
    };
  }, []);

  useEffect(() => {
    saveToStorage(TAB_STORAGE_KEY, activeTab);
  }, [activeTab]);

  // Stick-to-bottom, shared with AgentLane and AgentDock. Suspended unless the
  // main chat is the active tab: the transcript stays MOUNTED behind the
  // terminal and agent tabs, and scrolling something nobody can see on every
  // token is waste.
  const mainActive = active.kind === 'main';
  // A chat is WATCHED only while a person can see it: the panel open on the chat
  // tab, the page visible. The server marks an answer unread otherwise -- the
  // shared main socket keeps showing its chat with the panel closed (2026-10-20).
  const pageVisible = usePageVisible();
  const chatOnScreen = isOpen && (activeTab === 'chat' || paneTerminals.length > 0) && pageVisible;
  useEffect(() => { setWatching(chatOnScreen && (mainActive || mainPassive)); }, [chatOnScreen, mainActive, mainPassive, setWatching]);
  // Enabled only while it can be SEEN (the panel open, the main tab active):
  // the hook jumps to the newest message each time the transcript comes back
  // into view (CHAT-01), not only on mount.
  const { messagesEndRef, messagesContainerRef, onScroll: handleScroll, markSent } = useChatScroll({
    messages,
    streamText: currentStreamText,
    // A passive General pane in a split is on screen too, so it follows its transcript.
    enabled: (mainActive || mainPassive) && isOpen,
  });

  // On mobile, scroll input into view when textarea gets focus (keyboard safety net)
  const handleTextareaFocus = useCallback(() => {
    if (!isMobile) return;
    setTimeout(() => {
      inputAreaRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
    }, 150);
  }, [isMobile, inputAreaRef]);

  // Auto-focus textarea when chat panel opens or tab switches to chat
  useEffect(() => {
    if (isOpen && mainActive && isConnected) {
      // Small delay: panel uses CSS slide-in animation, browsers may not focus mid-transition
      const id = setTimeout(() => focusComposer(), 80);
      return () => clearTimeout(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isConnected is a gate, not a trigger (avoid focus-steal on reconnect)
  }, [isOpen, mainActive]);

  const handleSend = useCallback(() => {
    const text = input.trim();
    if (!text && !hasAttachments) return;

    // Warm up AudioContext during this user gesture so TTS auto-play works later
    tts.warmUpForSend();

    const { images: attachedImages, textParts } = getProcessedData();
    // Held frames from a live share, if one is running. `[]` when it is not, so
    // a no-share send is byte-identical to one made before this existed.
    const images = [...attachedImages, ...takeShareFrames()];

    // Build final text: user text + any document content
    let finalText = text;
    if (textParts.length > 0) {
      const docSection = textParts.join('\n\n');
      finalText = finalText ? `${finalText}\n\n${docSection}` : docSection;
    }
    if (!finalText && images.length > 0) {
      finalText = 'Please analyze the attached file(s).';
    }

    const promptOpts: Record<string, boolean> = {};
    if (includeGraph) promptOpts.includeGraph = true;
    if (includeInsights) promptOpts.includeInsights = true;
    // Refused = no chat on screen yet, or not connected: keep the draft and
    // attachments, and say so, rather than lose words shown as sent.
    const sent = sendPrompt(
      finalText,
      images.length > 0 ? images : undefined,
      Object.keys(promptOpts).length > 0 ? promptOpts : undefined,
    );
    if (!sent) {
      showChatNotice('error', 'Not connected yet -- message not sent. Try again in a moment.');
      return;
    }
    if (text) setCommandHistory((prev) => [...prev, text]);
    setHistoryIndex(-1);
    setInput('');
    clearAttachments();
    markSent();
  }, [takeShareFrames, input, sendPrompt, hasAttachments, getProcessedData, clearAttachments, tts, includeGraph, includeInsights, markSent]);

  const handleVoiceAutoSend = useCallback((text: string) => {
    if (!text.trim()) return;
    tts.warmUpForSend();
    // Refused: the dictated words go into the composer, never into the void.
    if (!sendPrompt(text)) {
      setInput((prev) => (prev ? `${prev} ${text}` : text));
      showChatNotice('error', 'Not connected yet -- message not sent.');
      return;
    }
    markSent();
  }, [sendPrompt, tts, markSent]);

  const handleDropdownSelect = useCallback((item: typeof dropdownItems[number]) => {
    const result = resolveDropdownAction(item.action, input, cursor, parseResult.triggerStart);
    if (result) {
      setInput(result.newInput);
      setCursor(result.newCursor);
    } else {
      // send_ws action
      const action = item.action as { type: 'send_ws'; msgType: string; payload: Record<string, string> };
      if (action.msgType === 'set_agent') {
        setAgent(action.payload.agent);
      } else if (action.msgType === 'new_session') {
        newSession();
      }
      setInput('');
      setCursor(0);
    }
    focusComposer();
  }, [input, cursor, parseResult.triggerStart, setAgent, newSession, focusComposer]);

  // --- Projects > Chats: the list, live state, and the view-model they make ---
  const navigate = useNavigate();
  const { activity } = useChatActivity();
  const { projects, loaded: projectsLoaded, refresh: refreshProjects } = useChatProjects({ activity, chatListVersion });
  const terminalActivity = useTerminalActivity();
  // Chats discarded from the line the header's New offers, hidden until the
  // offer ends and the delete runs, or Undo brings them back (offerDiscardOf below).
  const [discarding, setDiscarding] = useState<ReadonlySet<string>>(() => new Set());
  const navProjects = useMemo(() => {
    const list = toNavProjects(projects, activity, terminalActivity);
    return discarding.size === 0 ? list : list.map((p) => ({ ...p, chats: p.chats.filter((c) => !discarding.has(c.key)) }));
  }, [projects, activity, terminalActivity, discarding]);
  // The project list carries every terminal (name, alive, colour); when the
  // live terminal list changes, refetch it. Status rides terminal-activity.
  const terminalRows = useTerminalFeed();
  terminalRowsRef.current = terminalRows;
  // The displayed terminal, once it is a LIVE one (listed with a shell): it is now
  // the last viewed AND the voice target, so "stop", "run it" and "read it" act on
  // the terminal on screen. A stopped terminal records neither. Keyed on the id,
  // so a terminal that comes alive under the same id (a restart) is recorded too.
  const liveDisplayedTerminal = displayedTerminalId && terminalRows?.some((r) => r.id === displayedTerminalId && r.alive)
    ? displayedTerminalId : null;
  useEffect(() => {
    if (liveDisplayedTerminal === null) return;
    const report = (err: unknown) => console.error('[ChatPanel] could not record the displayed terminal', err);
    putTerminalLastViewed(liveDisplayedTerminal).catch(report);
    putTerminalVoiceTarget({ sessionId: liveDisplayedTerminal }).catch(report);
  }, [liveDisplayedTerminal]);
  const terminalListKey = terminalRows
    ?.map((r) => `${r.id}:${r.workspaceId}:${r.name}:${r.alive}:${r.color}`).sort().join('|');
  useEffect(() => {
    if (terminalListKey !== undefined) refreshProjects();
  }, [terminalListKey, refreshProjects]);
  // A terminal whose shell was CLOSED (here or anywhere) takes its tab with it.
  // Only a terminal the list once had and has no more: one just created may
  // not be listed yet, and must keep the tab it was opened in.
  const listedTerminalKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const p of navProjects) for (const c of p.chats) if (c.harness === 'terminal') keys.add(terminalTabKey(p.id, c.chatId));
    return keys;
  }, [navProjects]);
  const prevTerminalKeysRef = useRef<Set<string>>(listedTerminalKeys);
  useEffect(() => {
    const prev = prevTerminalKeysRef.current;
    prevTerminalKeysRef.current = listedTerminalKeys;
    for (const key of prev) {
      if (listedTerminalKeys.has(key)) continue;
      dispatchTabs({ type: 'close', key });
      // Forget a dead terminal as "the last one shown": the Terminal button
      // would otherwise resurrect a tab for it that nothing ever closes (the
      // close rule above only sees keys that drop OUT of the list).
      const last = lastTerminalRef.current;
      if (last.id !== null && terminalTabKey(last.projectId, last.id) === key) {
        lastTerminalRef.current = { projectId: GENERAL_PROJECT_ID, id: null };
      }
    }
  }, [listedTerminalKeys]);
  // A long command that finished off screen: toast + chime, marked unread.
  // Mounted here, ONCE, because ChatPanel is never unmounted.
  useTerminalFinishNotices();
  // The open agent tabs are ONE set shared by every device and browser,
  // persisted server-side (settings key chat_tabs): adopted once, written on
  // every change, pruned of chats the loaded list no longer has.
  useChatTabsSync({ state: tabsState, dispatch: dispatchTabs, projects: projectsLoaded ? projects : null });
  // The "All chats" row's dot in Open chats (header title menu and phone
  // sheet): the loudest state across every project.
  const navLoudest = useMemo(() => overallLoudest(navProjects), [navProjects]);
  const navChatByKey = useMemo(() => {
    const map = new Map<string, NavChat>();
    for (const p of navProjects) for (const c of p.chats) map.set(c.key, c);
    return map;
  }, [navProjects]);
  // The "chat N" badge on agent tabs (the same map the navigator rows draw).
  const voiceNumbers = useMemo(() => voiceChatNumbers(navProjects), [navProjects]);

  // A clock for the rows' "running 4:12", ticking only while something runs
  // and the panel is open -- an idle panel re-renders nothing.
  const [now, setNow] = useState(() => Date.now());
  const anyRunning = anythingRunning(activity, terminalActivity);
  useEffect(() => {
    if (!isOpen || !anyRunning) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isOpen, anyRunning]);

  // --- The active tab and the chat-window VIEW move together ---
  // The view (ChatViewContext) is what voice routing, the header's switcher
  // ring and the composer seed read; the tab is what the panel shows. A tab
  // change sets the view; a view change made ELSEWHERE (a spoken address, the
  // switcher arrows) opens the matching tab: the main view is the General main
  // chat; an agent view NAMING a chat (a delivered spoken turn, 2026-10-29) is
  // that chat; an agent view naming none is
  // lib/workspace-chat#pickWorkspaceChat's pick -- an open tab of it, else its
  // default -- the same rule the roster host delivers a spoken turn by.
  const [pendingAgentView, setPendingAgentView] = useState<{ workspaceId: string; chatId: string | null } | null>(null);
  const setView = chatView.setView;
  const viewNow = chatView.view;
  // Every open agent tab, published for the roster host (a spoken turn to a
  // workspace not on screen goes to an open tab of it first).
  const setOpenAgentChats = chatView.setOpenAgentChats;
  const openAgentTabs = useMemo(
    () => tabsState.tabs.flatMap((t) => (t.kind === 'agent' ? [{ workspaceId: t.workspaceId, chatId: t.chatId }] : [])),
    [tabsState.tabs],
  );
  useEffect(() => { setOpenAgentChats(openAgentTabs); }, [openAgentTabs, setOpenAgentChats]);
  // Publish WHICH CHAT of an agent is on screen (the view names only the
  // workspace), so a spoken turn to the displayed agent reaches this chat.
  const setDisplayedAgentChat = chatView.setDisplayedAgentChat;
  const activeAgentWs = activeAgent?.workspaceId ?? null;
  const activeAgentChat = activeAgent?.chatId ?? null;
  useEffect(() => {
    setDisplayedAgentChat(activeAgentWs && activeAgentChat ? { workspaceId: activeAgentWs, chatId: activeAgentChat } : null);
  }, [activeAgentWs, activeAgentChat, setDisplayedAgentChat]);
  // Latest values for the two sync effects below, which must each fire on ONE
  // trigger only (a tab change, a view change) yet read the other side fresh.
  // Declared first, so they are current when those effects run.
  const viewNowRef = useRef(viewNow);
  const activeRef = useRef(active);
  useEffect(() => {
    viewNowRef.current = viewNow;
    activeRef.current = active;
  });
  // Two effects because each must fire on ONE trigger: syncing with
  // ChatViewContext, an external store that both sides move.
  useEffect(() => {
    setPendingAgentView(null);
    const want = viewOfTab(activeRef.current);
    if (!isSameChatView(viewNowRef.current, want)) setView(want);
  }, [activeKey, setView]);
  useEffect(() => {
    if (isSameChatView(viewNow, viewOfTab(activeRef.current))) return;
    if (viewNow.kind === 'main') showMain();
    else setPendingAgentView({ workspaceId: viewNow.workspaceId, chatId: viewNow.chatId ?? null });
  }, [viewNow, showMain]);
  // Open the pending agent view's chat once the list shows it -- the NAMED
  // chat, else the picker's -- and ask the list to refetch ONCE if it does not
  // (the roster socket may have just created it; a tab for a chat the list
  // lacks would be pruned).
  const askedPendingFor = useRef<string | null>(null);
  const pendingWs = pendingAgentView?.workspaceId ?? null;
  const pendingNamedChat = pendingAgentView?.chatId ?? null;
  const pendingProject = pendingWs ? projects.find((p) => p.id === pendingWs) : undefined;
  const pendingChat = !pendingProject ? null
    : pendingNamedChat
      ? (pendingProject.chats.some((c) => c.id === pendingNamedChat) ? pendingNamedChat : null)
      : pickWorkspaceChat(pendingProject, { displayed: null, openChats: openAgentTabs });
  useEffect(() => {
    if (!pendingWs) return;
    if (pendingChat) {
      openTab({ kind: 'agent', workspaceId: pendingWs, chatId: pendingChat });
      return;
    }
    const asked = `${pendingWs}/${pendingNamedChat ?? ''}`;
    if (askedPendingFor.current !== asked) {
      askedPendingFor.current = asked;
      refreshProjects();
    }
  }, [pendingWs, pendingNamedChat, pendingChat, openTab, refreshProjects]);

  // --- What the active tab is part of ---
  const activeProjectId = projectIdOfTab(active);
  const activeProject = navProjects.find((p) => p.id === activeProjectId)
    ?? { id: GENERAL_PROJECT_ID, name: 'General', kind: 'general' as const, chats: [] };
  const selectedChatKey = navKeyOfTab(active, chatId);
  // Every OPEN navigator row -- in a tab, or a live terminal: the open marker,
  // the Active group and the Open filter all read this (chat-tabs#openNavKeys).
  const openChatKeys = useMemo(() => {
    const keys = openNavKeys(tabsState.tabs, chatId, navProjects);
    // A pinned General pane is on screen, so its row is open too.
    return otherGeneralChat ? [...keys, chatNavKey(GENERAL_PROJECT_ID, otherGeneralChat)] : keys;
  }, [tabsState.tabs, chatId, navProjects, otherGeneralChat]);
  // The agent the chat on screen is bound to (an agent group's chat, or a chat with a role set): the header's Edit persona.
  const boundAgentSlug = useMemo(() => {
    if (!selectedChatKey) return null;
    for (const p of navProjects) {
      const c = p.chats.find((x) => x.key === selectedChatKey);
      if (c) return p.kind === 'agent' ? p.id : (c.agent ?? null);
    }
    return null;
  }, [navProjects, selectedChatKey]);
  const projectAgents = activeProject.chats.filter((c) => c.harness !== 'terminal' && c.state !== 'idle' && !c.archived);

  // The active workspace chat's live diff, lifted out of AgentChatView (whose
  // socket receives it). Tagged with the tab it came from, so a switch never
  // shows one chat's diff under another.
  const [agentChanges, setAgentChanges] = useState<{ key: string; diff: ThreadDiff | null } | null>(null);
  const onAgentChanges = useCallback((diff: ThreadDiff | null) => setAgentChanges({ key: activeKey, diff }), [activeKey]);
  const activeChanges = agentChanges && agentChanges.key === activeKey ? agentChanges.diff : null;

  // --- Navigator actions ---
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [navQuery, setNavQuery] = useState('');
  const navProjectIds = useMemo(() => navProjects.map((p) => p.id), [navProjects]);
  const navMatchingProjectIds = useMemo(() => projectsMatchingQuery(navProjects, navQuery), [navProjects, navQuery]);
  // List density + the Folders focus toggle, persisted server-side per panel
  // mode (components/chat/AGENTS.md "Folders"): see hooks/useChatNavView.ts.
  const chatNavView = useChatNavView({
    panelMode, isMobile, projectIds: navProjectIds, activeProjectId, matchingProjectIds: navMatchingProjectIds,
  });
  const { expandedProjectIds, toggleProject } = chatNavView;
  // The Agents tab's Paused chip (the wake switch of the pause feature) and the Workspaces tab's
  // Private chip: both read what the server already reports, never a client guess.
  const { data: wakeState } = useWakeState();
  const pausedAgentIds = useMemo(() => new Set((wakeState ?? []).filter((w) => w.state === 'paused').map((w) => w.slug)), [wakeState]);
  // The agent bands' wake buttons: undefined until the list loads, so no band guesses a state.
  const agentWakes = useMemo(() => (wakeState ? new Map(wakeState.map((w) => [w.slug, w.state])) : undefined), [wakeState]);
  const wakeChange = useWakeChange();
  const { data: workspaceList } = useWorkspaces();
  const privateProjectIds = useMemo(() => new Set((workspaceList ?? []).filter((w) => w.private).map((w) => w.id)), [workspaceList]);
  // The side panel flags of the workspace records (server: workspace-manager.js PANEL_FLAGS).
  const hiddenProjectIds = useMemo(() => new Set((workspaceList ?? []).filter((w) => w.hidden).map((w) => w.id)), [workspaceList]);
  const pinnedProjectIds = useMemo(() => new Set((workspaceList ?? []).filter((w) => w.pinned).map((w) => w.id)), [workspaceList]);
  const [viewMenu, setViewMenu] = useState<{ anchor: HTMLElement } | null>(null);

  // A tab picked in the STRIP (click or Alt+N) reveals its row in the left pane
  // (ChatNavigator `revealRequest`). A pick made IN the left pane sends none, so the
  // list never scrolls under the click; ChatTabs scrolls its own strip either way.
  const [navReveal, setNavReveal] = useState<NavRevealRequest | undefined>(undefined);
  const revealNextRef = useRef(false);
  const requestNavReveal = useCallback((target: { key: string } | { projectId: string }) => {
    setNavReveal((prev) => ({ ...target, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!revealNextRef.current) return;
    revealNextRef.current = false;
    if (selectedChatKey) requestNavReveal({ key: selectedChatKey });
  }, [selectedChatKey, requestNavReveal]);
  const activateFromStrip = useCallback((key: string) => {
    // Re-clicking the tab already active changes nothing, so reveal directly.
    if (key === activeKey) {
      if (selectedChatKey) requestNavReveal({ key: selectedChatKey });
      return;
    }
    revealNextRef.current = true;
    dispatchTabs({ type: 'activate', key });
  }, [activeKey, selectedChatKey, requestNavReveal]);

  /** An overlaid pane covers the chat; picking something in it should reveal the chat. */
  const closeLeftIfOverlay = useCallback(() => {
    if (layout.left === 'overlay') panes.toggleLeft();
  }, [layout.left, panes]);
  const closeRightIfOverlay = useCallback(() => {
    if (layout.right === 'overlay') panes.toggleRight();
  }, [layout.right, panes]);

  /** A General chat into the FOCUSED pane (a row pick, or a pinned General
   *  pane's "Use mic here"): the main surface ends focused on it (chat-tabs#pickGeneral). */
  // The switch main is making: `open_chat` is answered asynchronously, so until
  // `chatId` leaves `from`, main still shows the chat being left and is already
  // headed for `to`.
  const mainSwitchRef = useRef<{ from: string; to: string } | null>(null);
  const pickGeneral = useCallback((pickedId: string) => {
    const headedFor = mainSwitchRef.current?.to ?? chatId;
    dispatchTabs({ type: 'pickGeneral', chatId: pickedId, mainChatId: headedFor });
    if (pickedId === headedFor) return;
    mainSwitchRef.current = chatId && pickedId !== chatId ? { from: chatId, to: pickedId } : null;
    openChat(pickedId);
  }, [chatId, openChat]);
  // One chat is never shown twice: once main shows a pinned pane's chat -- by any
  // path, or because a restored split pinned it -- the pinned pane goes. Not while
  // a switch is still on the chat being left: pickGeneral pins that chat on purpose.
  const pinnedKey = tabsState.split.otherKey;
  useEffect(() => {
    if (!chatId) return;
    if (mainSwitchRef.current && chatId === mainSwitchRef.current.from) return;
    mainSwitchRef.current = null;
    dispatchTabs({ type: 'unpinGeneral', chatId });
  }, [chatId, pinnedKey]);

  const selectNavChat = useCallback((c: NavChat, opts?: { toSide: boolean }) => {
    // Ctrl/Cmd+click: the OTHER pane (full screen only). A terminal goes there too
    // (docs/plans/2026-11-09-split-terminal-pane.md); never beside another terminal.
    // Any chat may go there, a second General chat included (pinned pane).
    const toSide = opts?.toSide && splitAvailable;
    // A second terminal of a project whose terminal is already on screen in ANOTHER
    // pane than this pick fills: two of one project never split (chat-tabs), so its
    // surface shows both side by side instead (two-terminal-panes.md AC4).
    if (c.harness === 'terminal' && pairInstead(c.projectId, c.chatId, toSide ? otherKey : activeKey)) {
      closeLeftIfOverlay();
      return;
    }
    if (toSide) {
      if (c.harness === 'terminal') {
        dispatchTabs({ type: 'openToSide', tab: { kind: 'terminal', id: c.chatId, projectId: c.projectId } });
      } else if (c.projectId === GENERAL_PROJECT_ID) {
        dispatchTabs({ type: 'generalToSide', chatId: c.chatId, mainChatId: chatId });
      } else {
        dispatchTabs({ type: 'openToSide', tab: { kind: 'agent', workspaceId: c.projectId, chatId: c.chatId, hint: { title: c.title, harness: c.harness } } });
      }
      closeLeftIfOverlay();
      return;
    }
    if (c.harness === 'terminal') {
      openTab({ kind: 'terminal', id: c.chatId, projectId: c.projectId });
    } else if (c.projectId === GENERAL_PROJECT_ID) {
      pickGeneral(c.chatId);
    } else {
      openTab({ kind: 'agent', workspaceId: c.projectId, chatId: c.chatId, hint: { title: c.title, harness: c.harness } });
    }
    closeLeftIfOverlay();
  }, [openTab, pickGeneral, chatId, closeLeftIfOverlay, splitAvailable, otherKey, activeKey, pairInstead]);

  /**
   * "Ask manager" (the Active group's header): open the General Manager chat, the most
   * recently updated one. With none, make one on the main socket: a new chat, then
   * `set_agent` general-manager with `pin` -- the socket runs them in order, so the
   * role lands on the new chat (server: lib/general-manager.js is the rule).
   * The list learns of the new GM only at `chat_list_updated`, so until then a second
   * click would make a second GM: `makingManager` holds every click in between, and is
   * released when the list shows a GM, or when the socket answers an error.
   */
  const makingManager = useRef(false);
  const listedManager = useMemo(() => managerChatOf(navProjects), [navProjects]);
  useEffect(() => {
    if (listedManager) makingManager.current = false;
  }, [listedManager]);
  // A refused attempt (e.g. no AGENTS/general-manager.md on the data root) answers with
  // a socket error and no GM ever lists: release the hold so the next click retries
  // instead of doing nothing until a reload.
  useEffect(() => {
    makingManager.current = false;
  }, [errorCount]);
  const askManager = useCallback(() => {
    if (listedManager) { selectNavChat(listedManager); return; }
    if (makingManager.current) return;
    makingManager.current = true;
    showMain();
    newSession();
    setAgent(GENERAL_MANAGER_AGENT, { pin: true });
    closeLeftIfOverlay();
  }, [listedManager, selectNavChat, showMain, newSession, setAgent, closeLeftIfOverlay]);

  /**
   * The right pane's OWN Agents tab picks from here, not the navigator --
   * `selectNavChat` only closes the LEFT overlay, so picking an agent from a
   * phone/overlaid right sheet used to switch the chat underneath while the
   * sheet stayed on screen covering it.
   */
  const selectAgentFromSidePane = useCallback((c: NavChat) => {
    selectNavChat(c);
    closeRightIfOverlay();
  }, [selectNavChat, closeRightIfOverlay]);

  /** Open the navigator on one project: a Ctrl+K project pick. */
  const focusNavProject = useCallback((projectId: string) => {
    chatNavView.ensureExpanded(projectId);
    if (!panes.leftOpen) panes.toggleLeft();
  }, [chatNavView, panes]);


  // Ctrl+K picks (lib/chat-open.ts openChatInPanel / openProjectInPanel). They
  // ride OPEN_CHAT_PANEL_EVENT, whose first listener above opens the panel; this
  // one routes the pick through the navigator's OWN row path, then reveals it.
  // The palette reads the same chat-projects query as this list, so a key it
  // offers and this list lacks means the list changed under it -- say so.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const { chat, project, toSide, fromLink } = (e as CustomEvent).detail ?? {};
      if (typeof chat === 'string') {
        const picked = navProjects.flatMap((p) => p.chats).find((c) => c.key === chat);
        if (!picked) { showChatNotice('error', 'That chat is no longer in the list'); return; }
        // A chat link (lib/chat-open#openChatFromLink) opens BESIDE the pane holding
        // it where two panes can show, or in the focused pane when it came from the
        // passive one. With ONE pane on screen it replaces the chat holding the link,
        // which then gets a way back -- once the linked chat is actually on screen.
        const beside = toSide === true && splitAvailable && !splitTooNarrow;
        if (fromLink === true && !beside && splitPanes === null && selectedChatKey && selectedChatKey !== picked.key) {
          setBackTo({ key: selectedChatKey, target: picked.key, left: false });
        }
        selectNavChat(picked, { toSide: beside });
        requestNavReveal({ key: picked.key });
      }
      if (typeof project === 'string') {
        focusNavProject(project);
        requestNavReveal({ projectId: project });
      }
    };
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
  }, [navProjects, selectNavChat, requestNavReveal, focusNavProject, splitAvailable, splitTooNarrow, splitPanes, selectedChatKey]);

  const reportError = useCallback((what: string) => (err: unknown) => {
    showChatNotice('error', `${what} failed: ${(err as Error).message}`);
  }, []);

  const [rowMenu, setRowMenu] = useState<{ chat: NavChat; anchor: HTMLElement } | null>(null);
  const [harnessMenu, setHarnessMenu] = useState<{ projectId: string; anchor: HTMLElement } | null>(null);
  // The "..." menus of the Agents, Rooms and Workspaces tabs, and the Edit persona drawer (+ its raw editor).
  const [scopeMenu, setScopeMenu] = useState<{ project: NavProject; anchor: HTMLElement } | { room: RoomSummary; anchor: HTMLElement } | null>(null);
  // The drawer's agent, and whether it opens at its Wake-ups section.
  const [persona, setPersona] = useState<{ slug: string; wake: boolean } | null>(null);
  const setPersonaFor = useCallback((slug: string) => setPersona({ slug, wake: false }), []);
  const setWakeFor = useCallback((slug: string) => setPersona({ slug, wake: true }), []);
  const [rawPersonaFor, setRawPersonaFor] = useState<string | null>(null);

  /** Row actions: General through the main socket (as ChatHistoryPanel did), a workspace over REST. */
  const chatActions = useMemo(() => ({
    rename: (c: NavChat, title: string) => {
      if (c.projectId === GENERAL_PROJECT_ID) renameChat(c.chatId, title);
      else updateProjectChat(c.projectId, c.chatId, { title }).then(refreshProjects, reportError('Rename'));
    },
    pin: (c: NavChat, pinned: boolean) => {
      if (c.projectId === GENERAL_PROJECT_ID) pinChat(c.chatId, pinned);
      else updateProjectChat(c.projectId, c.chatId, { pinned }).then(refreshProjects, reportError('Pin'));
    },
    archive: (c: NavChat, archived: boolean) => {
      if (c.projectId === GENERAL_PROJECT_ID) archiveChat(c.chatId, archived);
      else updateProjectChat(c.projectId, c.chatId, { archived }).then(refreshProjects, reportError('Archive'));
    },
    remove: (c: NavChat) => {
      if (c.projectId === GENERAL_PROJECT_ID) {
        deleteChat(c.chatId);
        return;
      }
      // Close its tab FIRST: the tab's bound socket must not outlive its chat.
      closeTab(tabKey({ kind: 'agent', workspaceId: c.projectId, chatId: c.chatId }));
      deleteProjectChat(c.projectId, c.chatId).then(refreshProjects, reportError('Delete'));
    },
    /** A workspace chat to another workspace (the server refuses General and agent chats, and a chat that is answering). */
    move: (c: NavChat, toProjectId: string) => {
      // Its tab closes once the chat HAS moved (the tab's socket is bound to the workspace it left);
      // a refused move (the chat is answering) leaves the tab as it was. A failure the server marks
      // `moved` did move it (chatDidMove): the tab goes and the list is re-read, and the error is shown.
      const moved = () => {
        closeTab(tabKey({ kind: 'agent', workspaceId: c.projectId, chatId: c.chatId }));
        refreshProjects();
      };
      moveProjectChat(c.projectId, c.chatId, toProjectId).then(moved, (err: unknown) => {
        if (chatDidMove(err)) moved();
        reportError('Move')(err);
      });
    },
  }), [renameChat, pinChat, archiveChat, deleteChat, refreshProjects, reportError, closeTab]);
  /** Where a chat row may move: the OTHER workspaces, for a workspace chat only (scope-model#moveTargetsOf). */
  const moveTargets = useMemo(() => (rowMenu ? moveTargetsOf(rowMenu.chat, navProjects) : []), [rowMenu, navProjects]);

  /** Create a chat in a (non-General) project over REST and open it as the active tab. */
  const openNewProjectChat = useCallback(async (projectId: string, harness: ChatHarness): Promise<ChatTab> => {
    const { chat } = await createProjectChat(projectId, harness);
    refreshProjects();
    const tab: ChatTab = { kind: 'agent', workspaceId: projectId, chatId: chat.id, hint: { harness } };
    openTab(tab);
    return tab;
  }, [refreshProjects, openTab]);

  /** New chat in a project on a harness. General: `new_session` on the main socket, naming the harness --
   *  never `set_backend`, which continues (or, when empty, converts) the chat on screen.
   *  Resolves true once the new chat is open, false when creating it failed (already reported). */
  const createChatIn = useCallback((projectId: string, harness: ChatHarness, opts?: { keepRole?: boolean }): Promise<boolean> => {
    if (projectId === GENERAL_PROJECT_ID || projectId === MANAGER_GROUP_ID) {
      if (opts) newSession(harness, opts); else newSession(harness);
      // The General Manager group's +: a NEW manager chat. The socket runs
      // `new_session` then `set_agent` in order, so the role lands on the new chat
      // (the "Ask manager" pattern) on the harness picked at the + (the server keeps
      // it for Chief); being the newest, it becomes the active manager.
      if (projectId === MANAGER_GROUP_ID) setAgent(GENERAL_MANAGER_AGENT, { harness });
      showMain();
      closeLeftIfOverlay();
      return Promise.resolve(true);
    }
    // An agent group's +: the server makes the chat in the agent's pack, on the harness
    // picked; it is a main-socket (General) chat to open (nav-adapter#chatProjectIdOf).
    if (navProjects.some((p) => p.id === projectId && p.kind === 'agent')) {
      return createProjectChat(projectId, harness).then(({ chat }) => {
        refreshProjects();
        showMain();
        pickGeneral(chat.id);
        closeLeftIfOverlay();
        return true;
      }, (err: unknown) => {
        reportError('New chat')(err);
        return false;
      });
    }
    return openNewProjectChat(projectId, harness).then(() => {
      closeLeftIfOverlay();
      return true;
    }, (err: unknown) => {
      reportError('New chat')(err);
      return false;
    });
  }, [newSession, setAgent, showMain, openNewProjectChat, closeLeftIfOverlay, reportError, navProjects, refreshProjects, pickGeneral]);

  /**
   * A General voice turn (lib/chat-open.ts#openGeneralChat): bring a General chat that
   * is NOT Chief onto the main surface (the one with the mic) -- `wanted` when named
   * ("chat N"); else keep the one already there; else the pinned General pane's ("Use
   * mic here"); else the most recent (nav-model#generalChatOf); else a new chat.
   * wakeTurnDelivery waits for it before sending (docs/plans/2026-11-09-chief-general-routing.md).
   */
  const openGeneral = useCallback((wanted?: string) => {
    if (wanted) { pickGeneral(wanted); return; }
    const isGeneral = (id: string | null) => !!id && !!navProjects.find((p) => p.id === GENERAL_PROJECT_ID)
      ?.chats.some((c) => c.chatId === id && c.agent !== GENERAL_MANAGER_AGENT);
    // A switch already on its way (a click a moment ago) is where main is going.
    if (isGeneral(mainSwitchRef.current?.to ?? chatId)) return;
    if (isGeneral(otherGeneralChat)) { pickGeneral(otherGeneralChat as string); return; }
    const recent = generalChatOf(navProjects);
    if (recent) { pickGeneral(recent.chatId); return; }
    // No harness named: the server's "Default for new chats", not the one Chief is on.
    showMain();
    newSession();
  }, [pickGeneral, navProjects, chatId, otherGeneralChat, showMain, newSession]);

  // Intents from outside the panel (lib/chat-open.ts, SHELL-04): the sidebar's
  // "New chat", More > "Chat history" and the palette's Ambient mode. The open listener above opens the
  // panel; this one does what was asked. "new" is the navigator "+" in General
  // on the harness already in use -- the same `createChatIn`, so there is one
  // new-chat path -- then the caret goes to the composer. "history" shows the
  // navigator (on a phone, its sheet) and never toggles an open one shut.
  useEffect(() => {
    const onIntent = (e: Event) => {
      const { intent, agent, project, harness, chatId } = (e as CustomEvent).detail ?? {};
      if (intent === 'new') {
        // General's createChatIn sends `new_session` synchronously; `set_agent`
        // goes right after it on the same socket, which runs them in order, so
        // the role lands on the NEW chat (the "Ask manager" pattern) -- never
        // on the chat that was open (LIBA-13, the Expert Page's Talk).
        // `project` / `harness` (the palette's "New Claude Code chat in <project>")
        // name where the chat goes and on what; absent, General on the harness in use.
        const target: ChatHarness = harness === 'pi' || harness === 'claude-code' ? harness : backend;
        const made = createChatIn(typeof project === 'string' && project ? project : GENERAL_PROJECT_ID, target);
        if (typeof agent === 'string' && agent) setAgent(agent);
        void made.then((ok) => {
          if (ok) setTimeout(() => focusComposer(), 0);
        });
      } else if (intent === 'history') {
        if (!panes.leftOpen) panes.toggleLeft();
      } else if (intent === 'open-chats') {
        // A long-press on the phone's Chat tab (lib/chat-open#openChatsSheet).
        setTabsSheetOpen(true);
      } else if (intent === 'manager') {
        // "Hey Chief" (lib/chat-open.ts#openManagerChat): the Active group's
        // "Ask manager", so voice and the button open the same chat by one rule.
        askManager();
      } else if (intent === 'general') {
        openGeneral(typeof chatId === 'string' && chatId ? chatId : undefined);
      } else if (intent === 'ambient') {
        // The palette's Ambient action (SHELL-10): the same opener as the
        // header's Ambient button.
        setAmbientOpen(true);
      }
    };
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, onIntent);
    return () => window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onIntent);
  }, [createChatIn, backend, focusComposer, panes, setAgent, askManager, openGeneral]);

  /**
   * "Discard this chat and start new" (HarnessMenu): offered for the chat ON
   * SCREEN when it is in the menu's project and has messages; a running reply
   * blocks it. The new chat comes FIRST and the delete only after it opened, so
   * the screen never points at a deleted chat and a failed create deletes
   * nothing. The delete is the row menu's own (`chatActions.remove`).
   */
  const onScreenRow = () => (selectedChatKey ? navChatByKey.get(selectedChatKey) : undefined);
  const discardOfferFor = (projectId: string): DiscardOffer | undefined => {
    const row = onScreenRow();
    if (!row || !isDiscardable(row) || row.projectId !== projectId) return undefined;
    const harness = row.harness;
    return {
      title: row.title,
      blockedReason: isReplying(row) ? 'Stop the reply first' : undefined,
      onConfirm: () => {
        createChatIn(row.projectId, harness, { keepRole: true }).then((ok) => { if (ok) chatActions.remove(row); });
      },
    };
  };

  /**
   * The header's New session (the General chat and an agent tab alike) KEEPS the
   * chat that was on screen, then a line under the chat (`PreviousChatOffer`)
   * offers to discard it -- one more tap, never a dialog, and never a toast: the
   * toast region covered the chat header whenever the panel was full width
   * (2026-11-08). Not offered for an empty chat or one still replying (same rule
   * as above).
   * - The line shows only once the NEW chat is on screen (`newKey`): General's New
   *   opens it on the main socket, an agent tab's New gets it from the server's
   *   `reset` (`chat_created`, `onAgentChatCreated`) at once. A New that fails
   *   never shows it.
   *   A chat that already had messages when New was pressed (`hadMessages`) is
   *   never taken for the new one.
   * - A discard hides the row at once; the delete (permanent on the server) runs
   *   only when the offer ENDS with the discard standing: the new chat gets its
   *   first message, or it is on screen in neither pane (another chat or a
   *   terminal opened in its place -- focusing the other split pane is not that).
   *   "First message" is the first USER message (`preview`, which both stores
   *   build from it) or a reply running -- never a message count: a General
   *   Manager's new chat opens holding its role (a stored system message, which
   *   chat-store counts, landing just after the row is listed), so its count goes
   *   0 -> 1 unsent; reading that as a send closed the line at once on the owner's
   *   phone (2026-11-08).
   * - Undo, Keep, and opening the discarded chat itself end it with nothing
   *   deleted; a page closed first keeps the chat.
   */
  // The chat a chat link was tapped in (`key`), while the linked chat (`target`)
  // replaced it on screen (BackToChat). `left` turns true once `target` is ON
  // SCREEN: a General -> General pick switches the main socket ASYNCHRONOUSLY
  // (found by test/manual/chat-links-walk.mjs), and one that never lands must not
  // surface a stray row on some later, unrelated open. Cleared on the way back,
  // on dismiss, and when `key` is on screen again by any path.
  const [backTo, setBackTo] = useState<{ key: string; target: string; left: boolean } | null>(null);
  useEffect(() => {
    if (backTo === null) return;
    if (!backTo.left && selectedChatKey === backTo.target) setBackTo({ ...backTo, left: true });
    else if (backTo.left && selectedChatKey === backTo.key) setBackTo(null);
  }, [backTo, selectedChatKey]);
  /** A chat link's name (ChatTitles), or null for a chat the list does not know. */
  const chatTitleOf = useCallback((key: string) => {
    const c = navChatByKey.get(key);
    return c ? linkTitleOf(c) : null;
  }, [navChatByKey]);
  const backRow = backTo?.left && backTo.key !== selectedChatKey ? navChatByKey.get(backTo.key) ?? null : null;

  const [prevOffer, setPrevOffer] = useState<{
    row: NavChat; discarded: boolean; newKey: string | null; hadMessages: ReadonlySet<string>;
  } | null>(null);
  const otherPaneKey = otherGeneralChat
    ? chatNavKey(GENERAL_PROJECT_ID, otherGeneralChat)
    : otherTab ? navKeyOfTab(otherTab, chatId) : undefined;
  const markDiscarding = (key: string, on: boolean) => {
    setChatPendingDiscard(key, on);
    setDiscarding((prev) => {
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  };
  const endOffer = useCallback((offer: NonNullable<typeof prevOffer>) => {
    setPrevOffer(null);
    if (offer.discarded) chatActions.remove(offer.row);
  }, [chatActions]);
  const offerDiscardOf = useCallback((row: NavChat | undefined) => {
    if (prevOffer) endOffer(prevOffer);
    if (!row || !isDiscardable(row) || isReplying(row)) return;
    const hadMessages = new Set([...navChatByKey.values()].filter((c) => (c.messageCount ?? 0) > 0).map((c) => c.key));
    setPrevOffer({ row, discarded: false, newKey: null, hadMessages });
  }, [prevOffer, endOffer, navChatByKey]);
  const setOfferDiscarded = (discarded: boolean) => {
    if (!prevOffer) return;
    markDiscarding(prevOffer.row.key, discarded);
    setPrevOffer(discarded ? { ...prevOffer, discarded: true } : null);
  };
  useEffect(() => {
    if (!prevOffer || !selectedChatKey) return;
    const { row, newKey } = prevOffer;
    if (newKey === null) {
      // Not shown yet: waiting for New to put the new chat on screen.
      if (selectedChatKey === row.key) return;
      const isNew = activeProjectId === row.projectId && !prevOffer.hadMessages.has(selectedChatKey);
      setPrevOffer(isNew ? { ...prevOffer, newKey: selectedChatKey } : null);
      return;
    }
    if (selectedChatKey === row.key) {
      // The previous chat itself is back on screen: it is wanted after all.
      if (prevOffer.discarded) markDiscarding(row.key, false);
      setPrevOffer(null);
      return;
    }
    const onScreen = selectedChatKey === newKey || otherPaneKey === newKey;
    if (!onScreen) { endOffer(prevOffer); return; }
    const fresh = navChatByKey.get(newKey);
    if (fresh && (fresh.preview || isReplying(fresh))) endOffer(prevOffer);
  }, [prevOffer, selectedChatKey, otherPaneKey, activeProjectId, navChatByKey, endOffer]);

  // A terminal row's Rename / Color / Close terminal, and "+ Terminal": the ONE
  // definition shared with the project page's history pane. Close ends the
  // shell (a running command asks first); the live list then drops the row
  // here, in that pane and on every terminal surface.
  const terminalActions = useTerminalRowActions();

  // "Terminal" in a project's + menu: the SERVER makes a shell in that
  // project's directory (General's in the data root), then the terminal tab
  // shows that project focused on it. Each pick is one more terminal; past the
  // per-project cap the server refuses and the toast says so.
  const newTerminalIn = useCallback((projectId: string) => {
    closeLeftIfOverlay();
    terminalActions.create(projectId)
      .then((row) => { if (row) openTab({ kind: 'terminal', id: row.id, projectId }); });
  }, [openTab, terminalActions, closeLeftIfOverlay]);

  const projectNameOf = (id: string) => navProjects.find((p) => p.id === id)?.name ?? 'General';


  // A workspace chat made FROM an open one (New chat, a backend switch, a fork)
  // opens as its own tab; a deleted one closes its tab.
  const onAgentChatCreated = useCallback((workspaceId: string, newChatId: string, harness: AgentBackendName | null, continuedFrom?: ContinuedFrom) => {
    refreshProjects();
    openTab({ kind: 'agent', workspaceId, chatId: newChatId, hint: harness ? { harness } : undefined });
    if (continuedFrom && harness) toastContinued(continuedFrom, harness);
  }, [refreshProjects, openTab, toastContinued]);
  const onAgentChatDeleted = useCallback((workspaceId: string, deletedId: string) => {
    closeTab(tabKey({ kind: 'agent', workspaceId, chatId: deletedId }));
    refreshProjects();
  }, [refreshProjects, closeTab]);

  // Shared with both the phone sheet and the desktop pane below: only
  // `onCollapse` differs (a sheet has its own Close), so it is added at the
  // call site instead of duplicating everything else.
  const roomsHost = useRoomsHost({ onPicked: () => { if (isMobile) panes.toggleLeft(); else closeLeftIfOverlay(); } });
  const navigatorProps = {
    ...roomsHost.navProps,
    needsYouLine: <NeedsYouLine />,
    projects: navProjects,
    archivedCount: navProjects.reduce((n, p) => n + p.chats.filter((c) => c.archived).length, 0),
    filter: navFilter,
    onFilterChange: setNavFilter,
    query: navQuery,
    onQueryChange: setNavQuery,
    now,
    selectedChatKey,
    expandedProjectIds,
    onToggleProject: toggleProject,
    // A phone sheet closes on a pick, so a kept query would greet the next visit
    // with a filtered list; desktop keeps it, the pane stays in view there.
    onSelectChat: (c: NavChat, opts?: { toSide: boolean }) => { selectNavChat(c, { toSide: !!opts?.toSide || picksToOther }); if (isMobile) setNavQuery(''); },
    onMenuChat: (c: NavChat, e: React.MouseEvent | React.KeyboardEvent) => setRowMenu({ chat: c, anchor: e.currentTarget as HTMLElement }),
    onCloseTerminal: (c: NavChat) => { void terminalActions.close(terminalTargetOf(c)); },
    onDeleteChats: (chats: NavChat[]) => chats.forEach(chatActions.remove),
    onNewChat: (anchor: HTMLElement) => setHarnessMenu({ projectId: activeProjectId, anchor }),
    // Chief's + offers Pi or Claude Code too (no terminal); set_agent keeps the pick
    // for Chief (docs/plans/2026-11-09-chief-general-routing.md).
    onNewProjectChat: (projectId: string, anchor: HTMLElement) => setHarnessMenu({ projectId, anchor }),
    onNewProject: () => { navigate('/workspaces?new=1'); closeLeftIfOverlay(); },
    detail: chatNavView.detail,
    onOpenViewMenu: (anchor: HTMLElement) => setViewMenu({ anchor }),
    openChatKeys,
    activeGroupExpanded: chatNavView.activeGroupExpanded,
    onToggleActiveGroup: chatNavView.toggleActiveGroup,
    revealRequest: navReveal,
    onAskManager: askManager,
    // Findability (docs/plans/2026-11-06-chat-nav-findability.md): the row cap, the
    // Quiet projects fold and the owner's project order, all in chat_nav.
    showAllProjectIds: chatNavView.showAllProjectIds,
    onToggleShowAll: chatNavView.toggleShowAll,
    quietOpen: chatNavView.quietOpen,
    onToggleQuietOpen: chatNavView.toggleQuietOpen,
    projectOrder: chatNavView.projectOrder,
    onReorderProjects: chatNavView.setProjectOrder,
    // The scope tabs and the sliders (Harness and Recency chips), saved per panel mode in chat_nav.
    scope: chatNavView.scope,
    onScopeChange: chatNavView.setScope,
    filtersOpen: chatNavView.filtersOpen,
    onToggleFilters: chatNavView.toggleFilters,
    pausedAgentIds,
    agentWakes,
    // Running: pause. Paused or partly paused: play. None: open the drawer at Wake-ups.
    onAgentWake: (slug: string, wake: AgentWake) => (wake === 'none'
      ? setWakeFor(slug)
      : wakeChange.mutate({ slug, action: wakeActionFor(wake) })),
    privateProjectIds,
    hiddenProjectIds,
    pinnedProjectIds,
    onMenuProject: (project: NavProject, anchor: HTMLElement) => setScopeMenu({ project, anchor }),
    onMenuRoom: (room: RoomSummary, anchor: HTMLElement) => setScopeMenu({ room, anchor }),
  };
  const sidePaneProps = {
    tab: panes.rightTab,
    onTabChange: panes.setRightTab,
    project: { id: activeProject.id, name: activeProject.name, kind: activeProject.kind === 'workspace' ? 'workspace' as const : 'general' as const },
    changes: activeChanges,
    agents: projectAgents,
    onOpenAgent: selectAgentFromSidePane,
    subagentTrace,
    mainActive,
    now,
  };

  // ONE name for the main chat everywhere (CHAT-11): its own title, else the
  // name the navigator derives for an untitled chat (its first message), so
  // the header, the tab and the row never disagree.
  const mainChatTitle = chatTitle
    || (chatId ? navChatByKey.get(chatNavKey(GENERAL_PROJECT_ID, chatId))?.title : undefined)
    || EMPTY_CHAT_TITLE;

  // --- The tab strip ---
  const tabViews: ChatTabView[] = tabsState.tabs.map((tab) => {
    const key = tabKey(tab);
    if (tab.kind === 'main') {
      const row = chatId ? activity[chatNavKey(GENERAL_PROJECT_ID, chatId)] : undefined;
      return {
        key,
        title: mainChatTitle,
        projectId: GENERAL_PROJECT_ID,
        harness: backend,
        state: isStreaming ? 'running' : (row?.state ?? 'idle'),
        closable: false,
        voiceNumber: chatId ? voiceNumbers.get(chatNavKey(GENERAL_PROJECT_ID, chatId)) : undefined,
      };
    }
    if (tab.kind === 'terminal') {
      const row = tab.id ? navChatByKey.get(terminalNavKey(tab.projectId, tab.id)) : undefined;
      return {
        key,
        title: row?.title ?? 'Terminal',
        project: navProjects.find((p) => p.id === tab.projectId)?.name,
        projectId: tab.projectId,
        harness: 'terminal',
        state: 'idle',
        closable: true,
      };
    }
    const row = navChatByKey.get(chatNavKey(tab.workspaceId, tab.chatId));
    return {
      key,
      title: row?.title ?? tab.hint?.title ?? EMPTY_CHAT_TITLE,
      // Absent until the list names the workspace; the tab then shows the title alone.
      project: navProjects.find((p) => p.id === tab.workspaceId)?.name,
      projectId: tab.workspaceId,
      // Until the list has the row, the harness the tab was opened with. Every
      // opener passes one except the voice default, whose id came FROM the
      // list; 'pi' is only the server's own default for a brand-new chat.
      harness: row?.harness ?? tab.hint?.harness ?? 'pi',
      state: row?.state ?? 'idle',
      closable: true,
      voiceNumber: voiceNumbers.get(chatNavKey(tab.workspaceId, tab.chatId)),
    };
  });

  // --- Where a Run from the Prompts page lands (lib/prompt-run-target.ts) ---
  // The ACTIVE tab as a destination, published so a Run button anywhere can
  // name where 'current' and 'new' would go. Memoised on its fields: the
  // publish re-renders this panel, and a fresh object each time would loop.
  const activeView = tabViews.find((t) => t.key === activeKey);
  const destProjectId = projectIdOfTab(active);
  const destProjectName = destProjectId === GENERAL_PROJECT_ID
    ? 'General'
    : navProjects.find((p) => p.id === destProjectId)?.name ?? destProjectId;
  const destTitle = activeView?.title ?? '';
  const destHarness: ChatHarness = active.kind === 'agent' && activeView && activeView.harness !== 'terminal'
    ? activeView.harness
    : backend;
  const activeKind = active.kind;
  const destWorkspaceId = active.kind === 'agent' ? active.workspaceId : null;
  const destChatId = active.kind === 'agent' ? active.chatId : null;
  const destination = useMemo<ChatDestination>(() => {
    if (destWorkspaceId && destChatId) {
      return {
        kind: 'agent', workspaceId: destWorkspaceId, chatId: destChatId,
        projectName: destProjectName, label: `${destProjectName} / ${destTitle}`, harness: destHarness,
      };
    }
    if (activeKind === 'terminal') {
      return { kind: 'terminal', projectId: destProjectId, projectName: destProjectName, label: `${destProjectName} / ${destTitle}`, harness: destHarness };
    }
    return { kind: 'main', projectName: 'General', label: chatTitle ? `General / ${chatTitle}` : 'General', harness: destHarness };
  }, [destWorkspaceId, destChatId, activeKind, destProjectId, destProjectName, destTitle, destHarness, chatTitle]);
  const chatTriggerCtx = useChatTrigger();
  const publishDestination = chatTriggerCtx.setDestination;
  useEffect(() => { publishDestination(destination); }, [destination, publishDestination]);

  // A prompt queued for an agent chat. Only the ACTIVE tab's view is mounted,
  // so the send rides a prop to that view (AgentChatView#pendingSend), which
  // waits for its history snapshot and releases it by id.
  const [agentSend, setAgentSend] = useState<{ key: string; id: number; text: string } | null>(null);
  const agentSendSeq = useRef(0);
  const queueAgentSend = useCallback((tab: ChatTab, text: string) => {
    agentSendSeq.current += 1;
    setAgentSend({ key: tabKey(tab), id: agentSendSeq.current, text });
  }, []);
  const onAgentSendDone = useCallback((id: number) => {
    setAgentSend((s) => (s && s.id === id ? null : s));
  }, []);
  // Consume a pending chat trigger (PromptLibrary, Ctrl+K, favorites, WorkflowsPage...).
  useEffect(() => {
    const t = chatTriggerCtx.pendingTrigger;
    if (!t) return;
    chatTriggerCtx.clearTrigger();
    setIsOpen(true);
    if (!t.autoSend) {
      showMain();
      if (t.append) setInput(prev => prev ? prev + '\n\n---\n\n' + t.message : t.message);
      else setInput(t.message);
      return;
    }
    const plan: PromptRunPlan = t.target ? planPromptRun(t.target, destination, t.workspace) : { kind: 'send-main' };
    switch (plan.kind) {
      case 'refuse':
        showChatNotice('error', plan.reason);
        return;
      case 'send-main':
        showMain();
        if (!sendPrompt(t.message)) setInput(t.message);
        return;
      case 'new-main':
        showMain();
        // The socket sends once the NEW chat's history lands (useChatSocket#newSessionThenSend).
        if (!newSessionThenSend(t.message)) setInput(t.message);
        return;
      case 'send-agent': {
        const tab: ChatTab = { kind: 'agent', workspaceId: plan.workspaceId, chatId: plan.chatId };
        queueAgentSend(tab, t.message);
        openTab(tab);
        return;
      }
      case 'new-agent':
        openNewProjectChat(plan.workspaceId, plan.harness)
          .then((tab) => queueAgentSend(tab, t.message), reportError('New chat'));
        return;
    }
  }, [chatTriggerCtx.pendingTrigger]); // eslint-disable-line react-hooks/exhaustive-deps

  // The previous / next open chat, in the order Alt+N numbers them, wrapping:
  // Alt+[ / Alt+] and a sideways swipe on a phone's chat header (2026-11-09).
  // Ctrl+Tab would be the natural key, but it is the browser's and a page never sees it.
  const cycleTab = useCallback((delta: 1 | -1) => {
    const n = tabsState.tabs.length;
    if (n < 2) return;
    const i = tabsState.tabs.findIndex((t) => tabKey(t) === tabsState.activeKey);
    let index = (i + delta + n) % n;
    // No active tab in the list: step in from the matching end.
    if (i < 0) index = delta > 0 ? 0 : n - 1;
    revealNextRef.current = true;
    dispatchTabs({ type: 'activateIndex', index });
  }, [tabsState]);
  /** A phone's header swipe: left = the next chat, right = the previous one. */
  const onHeaderSwipe = isMobile ? (dir: SwipeDir) => cycleTab(dir === 'left' ? 1 : -1) : undefined;

  // Alt+1..9 jumps to open tab N while the panel is open; Alt+[ / Alt+] step. A
  // key typed INSIDE a terminal or editor is its own (Alt+N's rule): xterm has
  // already sent ESC [ to the shell. A held bracket steps once -- every step
  // writes the shared chat_tabs, and a key repeats ~30 times a second.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if ((document.activeElement as HTMLElement | null)?.closest('.xterm, .monaco-editor')) return;
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        e.preventDefault();
        if (!e.repeat) cycleTab(e.code === 'BracketRight' ? 1 : -1);
        return;
      }
      const m = /^Digit([1-9])$/.exec(e.code);
      if (!m) return;
      e.preventDefault();
      revealNextRef.current = true;
      dispatchTabs({ type: 'activateIndex', index: Number(m[1]) - 1 });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, cycleTab]);

  // Ctrl+\ splits / unsplits in full screen. Nothing to do (one chat open) leaves
  // the key alone, and a key typed INSIDE a terminal is the shell's, never the panel's.
  useEffect(() => {
    if (!isOpen || !splitAvailable || splitTooNarrow) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.code !== 'Backslash') return;
      if (e.target instanceof Node && [...terminalHosts.values()].some((h) => h.contains(e.target as Node))) return;
      if (!canSplit(tabsState)) return;
      e.preventDefault();
      dispatchTabs({ type: 'toggleSplit' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, splitAvailable, splitTooNarrow, tabsState, terminalHosts]);
  const tabSplit = splitAvailable ? {
    panes: splitPanes,
    // Too narrow: the saved split waits for a wider window (AC9), so the
    // control must not quietly close it.
    canSplit: !splitTooNarrow && canSplit(tabsState),
    disabledReason: splitTooNarrow ? 'Too narrow for two chats' : 'Open a second chat first',
    onToggle: () => dispatchTabs({ type: 'toggleSplit' }),
    onOpenToSide: (key: string) => {
      const tab = tabsState.tabs.find((t) => tabKey(t) === key);
      if (!tab) return;
      if (tab.kind === 'terminal' && pairInstead(tab.projectId, tab.id, otherKey)) return;
      dispatchTabs({ type: 'openToSide', tab });
    },
  } : undefined;
  /** Focus the other pane: a press in a passive AGENT pane, or a pinned General
   *  pane's "Use mic here" (a press there moves nothing). */
  const focusPane = (key: string) => {
    if (key === activeKey) return;
    const pinned = pinnedGeneralChatId(key);
    if (pinned !== null) pickGeneral(pinned);
    else dispatchTabs({ type: 'activate', key });
  };

  const terminalVisible = (activeTab === 'terminal' || paneTerminals.length > 0) && isOpen;
  const mainTerminalSlot = useRef<HTMLDivElement>(null);
  /** Each terminal pane's slot, by its SIDE (a callback ref fills it): keyed by side,
   *  a pane keeps its node when the terminal shown in it changes. */
  const paneTerminalSlots = useRef(new Map<SplitSide, HTMLDivElement>());
  useLayoutEffect(() => {
    // Moving a node blurs whatever inside it had focus: give it back (typing in a
    // terminal must survive the split closing under it).
    const focused = document.activeElement;
    for (const projectId of terminalProjects) {
      const host = terminalHostOf(projectId);
      // A host not on screen takes no space: the main slot holds every one that is
      // not in a pane, and a visible empty one would push the shown terminal down.
      host.className = shownTerminalOf(projectId) ? 'h-full' : 'hidden';
      const pane = paneTerminals.find((t) => t.projectId === projectId);
      const side = pane ? paneSideOf(tabKey(pane)) : null;
      const slot = side ? paneTerminalSlots.current.get(side) : mainTerminalSlot.current;
      if (!slot || host.parentElement === slot) continue;
      const hadFocus = focused instanceof HTMLElement && host.contains(focused);
      slot.appendChild(host);
      if (hadFocus) focused.focus({ preventScroll: true });
    }
  });

  // A MAXIMIZED panel is the page, so the app header names the chat on screen
  // (CHAT-10); docked or floating, the page beside it keeps its own title.
  const activeTitle = tabViews.find((t) => t.key === activeKey)?.title;
  usePageTitle(isOpen && !isMobile && panelMode === 'fullscreen' ? activeTitle : null);

  // ONE HEADER ROW (CHAT-03 on a phone, calm D11 on desktop): no tab strip
  // except in full screen; the header's title opens Open chats -- a sheet on a
  // phone, a menu on desktop, the same OpenChatsList either way.
  const [tabsSheetOpen, setTabsSheetOpen] = useState(false);
  const openTabsSheet = useCallback(() => setTabsSheetOpen(true), []);
  const openNavigator = () => { if (!panes.leftOpen) panes.toggleLeft(); };
  // Open chats' "New chat": a new chat in the project on screen, on its
  // harness -- the navigator's own `createChatIn`, so there is one new-chat path.
  const newChatHere = () => {
    const onScreen = tabViews.find((t) => t.key === activeKey)?.harness;
    const harness: ChatHarness = activeAgent && (onScreen === 'pi' || onScreen === 'claude-code') ? onScreen : backend;
    void createChatIn(activeAgent ? activeAgent.workspaceId : GENERAL_PROJECT_ID, harness, { keepRole: true }).then((ok) => {
      if (ok && !activeAgent) setTimeout(() => focusComposer(), 0);
    });
  };
  // Alt+N: the header's New, from anywhere (Chrome keeps Ctrl+N). Like Ctrl+J it
  // leaves a terminal or code editor alone, where Alt+N belongs to the program.
  const newChatHereRef = useRef(newChatHere);
  useEffect(() => { newChatHereRef.current = newChatHere; });
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyN') return;
      if ((document.activeElement as HTMLElement | null)?.closest('.xterm, .monaco-editor')) return;
      e.preventDefault();
      newChatHereRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen]);
  // Open chats' "Running elsewhere": running agents not open in a tab, opened
  // through the navigator's own pick (selectNavChat).
  const runningChats = useMemo(() => runningElsewhere(navProjects, openChatKeys), [navProjects, openChatKeys]);
  const runningViews: RunningChatView[] = runningChats.map((c) => ({
    key: c.key, title: c.title, project: navProjects.find((p) => p.id === c.projectId)?.name ?? c.projectId,
  }));
  const openRunning = (key: string) => {
    const chat = runningChats.find((c) => c.key === key);
    if (chat) selectNavChat(chat);
  };
  const openChatsMenu = (close: () => void) => (
    <OpenChatsList
      variant="menu"
      tabs={tabViews}
      activeKey={activeKey}
      onActivate={activateFromStrip}
      onClose={closeTab}
      running={runningViews}
      onOpenRunning={openRunning}
      onAllChats={openNavigator}
      onNewChat={newChatHere}
      onOpenTerminal={showTerminal}
      onDone={close}
    />
  );
  const stageView = useMemo(
    () => ({ onStage: (block: string) => setInput((prev) => (prev ? `${prev}

${block}` : block)) }),
    [],
  );
  // This header sits on the MAIN surface -- General or a terminal; an agent chat
  // brings its own header. So it names its own surface, not the focused tab: in
  // a split the focused tab can be the agent chat, or a terminal pane, in the
  // OTHER pane -- then the main surface shows General.
  const headerTab = active.kind === 'agent' || paneTerminals.length > 0 ? MAIN_TAB : active;
  const headerView = tabViews.find((t) => t.key === tabKey(headerTab));
  const titleButton = {
    title: headerView?.title ?? mainChatTitle,
    // "General - Pi": where the chat on screen lives and what runs it (chat UX F).
    identity: chatIdentity(headerTab === active ? destProjectName : 'General', headerView?.harness ?? backend),
    onOpen: openTabsSheet,
    menu: openChatsMenu,
    // The OTHER open chats with a reply waiting: a dot and a number on the title.
    news: tabViews.filter((t) => t.key !== activeKey && t.state === 'unread').length,
  };
  // Docked and floating end the header row with the window controls; full
  // screen keeps them on its tab strip.
  const windowControls = { panelMode, onToggleFullscreen: toggleFullscreen, onToggleMode: toggleMode, onClose: () => setIsOpen(false) };

  return (
    <ChatTitles.Provider value={chatTitleOf}>
      {/* The panel opens from the header's chat toggle and the chat pill on
          desktop (D10, components/chat/ChatPill.tsx) and the Chat tab on a
          phone, all of which read the open state this panel publishes. */}
      {/* Panel -- always mounted so terminal session survives close/reopen */}
      <div
        ref={panelRef}
        className={panelClasses}
        style={panelStyle}
        data-chat-panel-open={isOpen ? 'true' : 'false'}
        {...{ [PAGE_CONTEXT_EXCLUDE_ATTR]: '' }}
      >
        {/* Resize handle on left edge (hidden on mobile and fullscreen) */}
        {!isMobile && panelMode !== 'fullscreen' && (
          <div
            className="panel-resize-handle touch-none"
            {...resizeDrag}
            onDoubleClick={cycleWidth}
            title="Drag to resize; double-click for 1/3, 1/2, 2/3"
          />
        )}

        {/* THREE PANES (mock D): Projects > Chats | the chat | Files /
            Changes / Agents / Subagents. A closed side pane takes no width (no
            rails since calm D11). Docked or floating, the navigator PUSHES the
            chat when both fit and overlays otherwise, and Files overlays; in
            full screen both PUSH while the chat keeps CHAT_MIN_WIDTH, else
            overlay (chat-pane-layout.ts). */}
        <div
          className="relative flex flex-1 min-h-0 min-w-0"
          data-testid="chat-panes"
          onPointerDownCapture={(e) => {
            if (!splitPanes) return;
            const pane = (e.target as Element).closest('[data-split-pane]');
            if (pane) setPickOtherFor(pane.hasAttribute('data-pinned-general') ? activeKey : null);
          }}
        >
        {/* A desktop overlay dims the chat behind it (not on a phone -- the
            sheet already covers the whole panel, there is nothing to dim). */}
        {layout.left === 'overlay' && !isMobile && (
          <div className={PANE_OVERLAY_BACKDROP_CLASS} onClick={panes.toggleLeft} aria-hidden="true" />
        )}
        {panes.leftOpen && (
          <div
            ref={leftPaneRef}
            data-testid="chat-left-pane"
            data-placement={layout.left}
            className={paneWrapperClass(layout.left, isMobile)}
            style={paneWrapperStyle(layout.left, isMobile, 'left', panes.leftWidth)}
          >
            {isMobile ? (
              <ChatMobileSheet title="Chats" onClose={panes.toggleLeft} closeLabel="Close chats">
                <ChatNavigator {...navigatorProps} />
              </ChatMobileSheet>
            ) : (
              <ChatNavigator {...navigatorProps} onCollapse={panes.toggleLeft} />
            )}
            {layout.left === 'push' && (
              <PaneResizeHandle
                side="left"
                paneRef={leftPaneRef}
                width={panes.leftWidth}
                min={CHAT_PANE_WIDTH_MIN}
                max={CHAT_PANE_WIDTH_MAX}
                onCommit={panes.setLeftWidth}
                onReset={() => panes.setLeftWidth(CHAT_PANE_LEFT_WIDTH_DEFAULT)}
                label="Resize projects pane"
              />
            )}
          </div>
        )}

        {/* CENTRE: ONE active view, under a quiet tab strip in full screen
            only. Docked, floating and a phone reach their tabs from the header
            title's Open chats (calm D11, CHAT-03). */}
        <div className="relative flex flex-col flex-1 min-w-0 min-h-0">
        {roomsHost.overlay}
        {!isMobile && panelMode === 'fullscreen' && (
        <ChatTabs
          tabs={tabViews}
          activeKey={activeKey}
          onActivate={activateFromStrip}
          onClose={closeTab}
          windowControls={windowControls}
          visible={isOpen}
          split={tabSplit}
        />
        )}

        {/* The chat panes: one, or two side by side (split view). Each is placed
            by CSS `order` from its side, so focus moving between them never
            remounts either view. */}
        <div className="flex flex-1 min-h-0 min-w-0">

        {/* THE MAIN SURFACE. Hidden -- never unmounted -- while an agent tab
            is active, exactly as the chat is hidden behind the terminal: the
            composer draft, the command history, the main TTS and the PTY all
            live here, and the panel owns them for its whole life. */}
        <div
          data-split-pane={paneSideOf(MAIN_TAB_KEY) ?? 'single'}
          data-focused={String(!mainPassive)}
          data-pick-target={String(pickTargetKey === MAIN_TAB_KEY)}
          className={mainHidden ? 'hidden' : `flex flex-col flex-1 min-w-0 min-h-0 ${paneFrame(MAIN_TAB_KEY).className}`}
          style={paneFrame(MAIN_TAB_KEY).style}
          onPointerDownCapture={mainPassive ? () => focusPane(MAIN_TAB_KEY) : undefined}
        >
        <ChatSurfaceHeader
          caps={FULL_CHAT_CAPS}
          onSwipe={onHeaderSwipe}
          /* The inline switcher is WIDE-mode only: a collapsed header (docked
             399px is always collapsed) has zero spare inline pixels, so there
             the ring rides as rows in the kebab overflow menu instead --
             measured rationale in ChatViewSwitcherMenu.

             overflowExtras needs no gate, but NOT for the reason this comment
             used to give ("only ever invoked by the collapsed menu"): since
             2026-09-18 the kebab renders at every width, so the menu form is
             live in a wide header too. That is what makes the ring reachable
             when the inline form declines a roster past
             INLINE_SWITCHER_MAX_VIEWS -- the two gates are complements, and
             between them the ring always has exactly one home. */
          headerExtras={showCollapsed ? undefined : <ChatViewSwitcher />}
          overflowExtras={(close) => (
            <>
              {boundAgentSlug && <EditPersonaRow agent={boundAgentSlug} onOpen={setPersonaFor} close={close} />}
              <ChatViewSwitcherMenu close={close} />
            </>
          )}
          panelMode={panelMode}
          isMobile={isMobile}
          showCollapsed={showCollapsed}
          onHeaderPointerDown={handleHeaderPointerDown}
          onHeaderDoubleClick={toggleFullscreen}
          activeTab={mainShows}
          isConnected={isConnected}
          onSelectChat={showMain}
          onSelectTerminal={showTerminal}
          ttsEnabled={tts.enabled}
          ttsIsPlaying={tts.isPlaying}
          ttsSpeaking={tts.speaking}
          hasAssistantMessage={messages.some(m => m.role === 'assistant')}
          onOpenVoiceSettings={() => setShowVoiceSettings(true)}
          onToggleVoiceEnabled={() => tts.setEnabled(!tts.enabled)}
          autoPlayEnabled={tts.autoPlay}
          deviceNamed={tts.deviceNamed}
          onToggleAutoPlay={() => tts.setAutoPlay(!tts.autoPlay)}
          onStopMessage={tts.stopMessage}
          onPlayLastMessage={tts.playLastMessage}
          chimeEnabled={tts.chimeEnabled}
          onToggleChime={tts.toggleChime}
          backend={backend}
          onBackendChange={setBackend}
          fastOverride={fastOverride}
          fastGlobal={fastGlobal}
          onCycleFast={() => setFastOverride(nextFastOverride(fastOverride))}
          chatModel={chatModel}
          models={models}
          defaultModelSpec={defaultModelSpec}
          onChangeModel={(spec) => { setChatModel(spec); reloadModel(spec); }}
          onOpenMobileModelPicker={() => setShowMobileModelPicker(true)}
          includeGraph={includeGraph}
          onToggleGraph={() => setIncludeGraph(g => { const next = !g; localStorage.setItem('chat_include_graph', String(next)); return next; })}
          includeInsights={includeInsights}
          onToggleInsights={() => setIncludeInsights(g => { const next = !g; localStorage.setItem('chat_include_insights', String(next)); return next; })}
          factoryConfig={factoryConfig}
          onFactoryConfigChange={setFactoryConfig}
          historyOpen={historyOpen}
          onToggleHistory={toggleHistory}
          onNewSession={() => { const row = onScreenRow(); newSession(undefined, { keepRole: true }); offerDiscardOf(row); }}
          onToggleFullscreen={toggleFullscreen}
          onToggleMode={toggleMode}
          widthPresets={windowMode ? widthPresetsProp : undefined}
          onOpenAmbient={() => setAmbientOpen(true)}
          onClose={() => setIsOpen(false)}
          pickersInComposer
          titleButton={titleButton}
          terminalSwitch={!isMobile && panelMode === 'fullscreen'}
          windowControls={windowMode ? windowControls : undefined}
          newChat
          onToggleFiles={panes.toggleRight}
          filesOpen={panes.rightOpen}
          filesInline={!isMobile && panelMode === 'fullscreen'}
          onRenameChat={chatId ? () => { setTitleDraft(chatTitle || ''); setTitleEditing(true); } : undefined}
        />

        {/* Main chat content. Its history is the navigator on the left now. */}
        <div className={`flex-1 flex min-h-0 ${mainShows === 'chat' ? '' : 'hidden'}`}>
          <ChatContentView
            factoryStages={factoryPipeline}
            isFactoryRunning={isFactoryRunning}
            onSkipFactory={skipFactory}
            subagentTrace={subagentTrace}
            chatId={chatId}
            chatTitle={chatTitle}
            fallbackTitle={mainChatTitle}
            /* The header names the chat (one header row, calm D11); the
               title row appears only while renaming (kebab: Rename chat). */
            showTitle={!isMobile && titleEditing}
            titleEditing={titleEditing}
            titleDraft={titleDraft}
            onTitleDraftChange={setTitleDraft}
            onStartTitleEdit={() => { setTitleDraft(chatTitle || ''); setTitleEditing(true); }}
            onCommitTitleEdit={commitTitleEdit}
            onCancelTitleEdit={cancelTitleEdit}
            parentChatId={parentChatId}
            onOpenParent={openChat}
            rewindUndo={rewindUndo}
            onUndoRewind={handleUndoRewind}
            messageListProps={{
              messages,
              isStreaming,
              currentStreamText,
              liveActivity,
              agentPhase,
              phaseStartedAt,
              messagesContainerRef,
              messagesEndRef,
              onScroll: handleScroll,
              emptySuggestions: <EmptyChatSuggestions onPick={handleQuickPrompt} />,
              onPlayMessage: tts.enabled ? tts.playMessage : undefined,
              onStopMessage: tts.enabled ? tts.stopMessage : undefined,
              playingMessageId: tts.enabled ? tts.playingMessageId : null,
              onAbort: abort,
              onRewindToMessage: rewindToMessage,
              onForkFromMessage: forkFromMessage,
              queuedIds,
              onRemoveQueued: cancelQueued,
              onEditQueued: editQueued,
            }}
            composer={
              <ChatComposer
                remotePreview={remotePreview}
                input={input}
                isConnected={isConnected}
                isStreaming={isStreaming}
                isStopping={isStopping}
                isMobile={isMobile}
                hasAttachments={hasAttachments}
                attachments={attachments}
                imagesSupported={imagesSupported}
                isDragOver={drop.isDragOver}
                textareaRef={textareaRef}
                fileInputRef={fileInputRef}
                onInputChange={handleInputChange}
                onKeyDown={handleKeyDown}
                onPaste={drop.onPaste}
                onSend={handleSend}
                onAbort={abort}
                onFilePick={handleFilePick}
                onScreenCapture={onScreenCapture}
                screenShare={screenShareControl(screenShare)}
                onFileInputChange={handleFileInputChange}
                onRemoveAttachment={removeAttachment}
                onDragOver={drop.onDragOver}
                onDragLeave={drop.onDragLeave}
                onDrop={drop.onDrop}
                onVoiceTextUpdate={handleVoiceTextUpdate}
                onVoiceAutoSend={handleVoiceAutoSend}
                serverStt={serverSttProps}
                headsetTarget={!mainPassive}
                voice={!mainPassive}
                onOpenVoiceSettings={() => setShowVoiceSettings(true)}
                onTextareaFocus={handleTextareaFocus}
                inputAreaRef={inputAreaRef}
                dropdownRef={dropdownRef}
                dropdownItems={dropdownItems}
                dropdownVisible={parseResult.active}
                onDropdownSelect={handleDropdownSelect}
                onDropdownDismiss={() => { setInput(''); setCursor(0); }}
                hint="commands"
                /* Attach current view is the last row of "+" (calm D11), staged
                   into the composer and never sent from there. Not on a phone
                   (CHAT-03): the sheet covers the page it would describe. */
                attachView={isMobile ? undefined : stageView}
                tools={
                  <ComposerPickers
                    caps={FULL_CHAT_CAPS}
                    isMobile={isMobile}
                    backend={backend}
                    onBackendChange={setBackend}
                    fastOverride={fastOverride}
                    fastGlobal={fastGlobal}
                    onCycleFast={() => setFastOverride(nextFastOverride(fastOverride))}
                    chatModel={chatModel}
                    models={models}
                    defaultModelSpec={defaultModelSpec}
                    onChangeModel={(spec) => { setChatModel(spec); reloadModel(spec); }}
                    factoryConfig={factoryConfig}
                    onFactoryConfigChange={setFactoryConfig}
                  />
                }
              />

            }
          />
        </div>

        {/* The terminal's place inside the main surface; `terminalHost` sits here
            unless a terminal pane holds it. */}
        <div ref={mainTerminalSlot} className={`flex-1 min-h-0 ${mainShows === 'terminal' ? '' : 'hidden'}`} />
        </div>

        {/* THE TERMINAL PANES: the terminals in the split, focused or not. */}
        {paneTerminals.map((t) => {
          const key = tabKey(t);
          const side = paneSideOf(key) ?? 'left';
          return (
            <div
              key={`terminal-pane-${side}`}
              data-split-pane={paneSideOf(key) ?? 'single'}
              data-focused={String(key === activeKey)}
              data-pick-target={String(pickTargetKey === key)}
              className={`flex flex-col flex-1 min-w-0 min-h-0 ${paneFrame(key).className}`}
              style={paneFrame(key).style}
            >
              <div
                ref={(el) => { if (el) paneTerminalSlots.current.set(side, el); else paneTerminalSlots.current.delete(side); }}
                className="flex-1 min-h-0"
              />
            </div>
          );
        })}

        {/* Terminal content -- always mounted, hidden via CSS to preserve session.
            One surface per project, each in its own host (`terminalHostOf`); a
            surface is visible while its project has a terminal on screen, focused
            on that terminal. A terminal in the split but not focused gets no voice. */}
        {terminalProjects.map((projectId) => {
          const shown = shownTerminalOf(projectId);
          const paneKey = shown && paneTerminals.includes(shown as Extract<ChatTab, { kind: 'terminal' }>) ? tabKey(shown) : null;
          const passive = paneKey !== null && paneKey !== activeKey;
          return createPortal(
            <div
              className={`h-full ${shown ? '' : 'hidden'}`}
              // Here, not on the pane: React routes a portal's events through
              // the component tree, where the pane is not an ancestor.
              onPointerDownCapture={passive ? () => focusPane(paneKey) : undefined}
            >
              <ProjectTerminals
                workspaceId={projectId === GENERAL_PROJECT_ID ? null : projectId}
                isVisible={terminalVisible && shown !== null}
                serverStt={projectId === frontTerminalProject && shown !== null && !passive ? serverSttProps : undefined}
                focusTerminalId={shown ? shown.id : null}
                showPair={pairRequest?.projectId === projectId ? pairRequest : null}
                onFocusedTerminalChange={(id) => onTerminalFocused(projectId, id)}
              />
            </div>,
            terminalHostOf(projectId),
            projectId,
          );
        })}

        {/* A SECOND GENERAL CHAT in the other pane: shown on its own pinned
            socket, always passive. It types for itself, so a press moves nothing
            (it only becomes the pick target, pickOtherFor) and its text selects;
            only its "Use mic here" moves the main surface
            (the one with voice) onto that chat (chat-tabs#pickGeneral). */}
        {otherGeneralChat && otherKey !== null && (
          <div
            key={otherKey}
            data-split-pane={paneSideOf(otherKey) ?? 'single'}
            data-focused="false"
            data-pinned-general=""
            data-pick-target={String(pickTargetKey === otherKey)}
            className={`flex flex-col flex-1 min-w-0 min-h-0 ${paneFrame(otherKey).className}`}
            style={paneFrame(otherKey).style}
          >
            <GeneralPinnedPane
              chatId={otherGeneralChat}
              title={navChatByKey.get(chatNavKey(GENERAL_PROJECT_ID, otherGeneralChat))?.title}
              watching={chatOnScreen}
              onMoved={(to) => dispatchTabs({ type: 'repinGeneral', from: otherGeneralChat, to })}
              onUseVoice={() => focusPane(otherKey)}
            />
          </div>
        )}

        {/* THE AGENT VIEWS: the ACTIVE workspace chat, plus -- in a split -- the
            one in the other pane, and no others. Each mounted AgentChatView owns
            a TTS consumer and a microphone with capture claims, so the second
            one is PASSIVE (no mic, no speech, no dictation) on the other
            read-aloud channel; a background chat needs no view -- its status
            rides the chat-activity topic and the server keeps its turn running
            with no socket. Keyed per CHAT so switching tabs starts a clean
            surface on a socket bound to that chat, and a focus move between two
            views only reorders them. */}
        {[
          activeAgent && { key: activeKey, tab: activeAgent, passive: false, side: focusedSide },
          otherAgent && otherKey !== null && { key: otherKey, tab: otherAgent, passive: true, side: otherSide },
        ].filter((p) => !!p)
          // Left before right, whatever is focused: a focus move must not move a
          // DOM node (it would lose its scroll position).
          .sort((a, b) => (a.side === 'left' ? 0 : 1) - (b.side === 'left' ? 0 : 1))
          .map(({ key, tab, passive, side }) => (
          <div
            key={key}
            data-split-pane={paneSideOf(key) ?? 'single'}
            data-focused={String(!passive)}
            data-pick-target={String(pickTargetKey === key)}
            className={`flex flex-col flex-1 min-w-0 min-h-0 ${paneFrame(key).className}`}
            style={paneFrame(key).style}
            onPointerDownCapture={passive ? () => focusPane(key) : undefined}
          >
          <AgentChatView
            workspaceId={tab.workspaceId}
            chatId={tab.chatId}
            passive={passive}
            ttsSource={ttsSourceFor(side)}
            watching={chatOnScreen}
            onChatCreated={(newId, harness, continuedFrom) => onAgentChatCreated(tab.workspaceId, newId, harness, continuedFrom)}
            onNewSession={() => offerDiscardOf(onScreenRow())}
            onChatDeleted={(deletedId) => onAgentChatDeleted(tab.workspaceId, deletedId)}
            initialDraft={draftsRef.current.get(key)}
            pendingSend={agentSend && agentSend.key === key ? agentSend : null}
            onPendingSendDone={onAgentSendDone}
            onDraftChange={(text) => {
              if (text) draftsRef.current.set(key, text);
              else draftsRef.current.delete(key);
            }}
            /* This view carries no tab pair of its own to say which chat is
               open (m5-answer.png: dot, refresh, kebab, close, nothing else
               on a phone) -- the tab's own title, and the project name muted
               beside it in wide mode. */
            title={tabViews.find((t) => t.key === key)?.title}
            subtitle={navProjects.find((p) => p.id === tab.workspaceId)?.name ?? activeProject.name}
            onChangesChange={passive ? undefined : onAgentChanges}
            onChatListChanged={refreshProjects}
            historyOpen={historyOpen}
            onToggleHistory={toggleHistory}
            isMobile={isMobile}
            showCollapsed={showCollapsed}
            panelMode={panelMode}
            onHeaderPointerDown={handleHeaderPointerDown}
            onHeaderDoubleClick={toggleFullscreen}
            onToggleFullscreen={toggleFullscreen}
            onToggleMode={toggleMode}
            widthPresets={windowMode ? widthPresetsProp : undefined}
            onClose={() => setIsOpen(false)}
            onOpenTabs={openTabsSheet}
            onHeaderSwipe={onHeaderSwipe}
            openChatsMenu={openChatsMenu}
            titleNews={titleButton.news}
            windowControls={windowMode ? windowControls : undefined}
            onToggleFiles={panes.toggleRight}
            filesOpen={panes.rightOpen}
            filesInline={!isMobile && panelMode === 'fullscreen'}
            /* Same fold as the main header: inline switcher only when wide,
               and only up to INLINE_SWITCHER_MAX_VIEWS; past that the ring is
               in the kebab, which now exists at every width. */
            headerExtras={showCollapsed ? undefined : <ChatViewSwitcher />}
            overflowExtras={(close) => <ChatViewSwitcherMenu close={close} />}
          />
          </div>
        ))}
        </div>
        {/* Under the panes, in its own row, so it never covers the chat header (offerDiscardOf). */}
        {prevOffer?.newKey && activeTab === 'chat' && (
          <PreviousChatOffer
            title={navChatByKey.get(prevOffer.row.key)?.title ?? prevOffer.row.title}
            discarded={prevOffer.discarded}
            onDiscard={() => setOfferDiscarded(true)}
            onUndo={() => setOfferDiscarded(false)}
            onKeep={() => setPrevOffer(null)}
          />
        )}
        </div>

        {/* RIGHT: Files / Changes / Agents / Subagents for the active tab's
            project. Same placement rules as the left pane. */}
        {layout.right === 'overlay' && !isMobile && (
          <div className={PANE_OVERLAY_BACKDROP_CLASS} onClick={panes.toggleRight} aria-hidden="true" />
        )}
        {panes.rightOpen && (
          <div
            ref={rightPaneRef}
            data-testid="chat-right-pane"
            data-placement={layout.right}
            className={paneWrapperClass(layout.right, isMobile)}
            style={paneWrapperStyle(layout.right, isMobile, 'right', panes.rightWidth)}
          >
            {isMobile ? (
              <ChatMobileSheet title={activeProject.name} onClose={panes.toggleRight} closeLabel="Close files">
                <ChatSidePane {...sidePaneProps} />
              </ChatMobileSheet>
            ) : (
              <ChatSidePane {...sidePaneProps} onCollapse={panes.toggleRight} />
            )}
            {layout.right === 'push' && (
              <PaneResizeHandle
                side="right"
                paneRef={rightPaneRef}
                width={panes.rightWidth}
                min={CHAT_PANE_WIDTH_MIN}
                max={CHAT_PANE_WIDTH_MAX}
                onCommit={panes.setRightWidth}
                onReset={() => panes.setRightWidth(CHAT_PANE_RIGHT_WIDTH_DEFAULT)}
                label="Resize explorer pane"
              />
            )}
          </div>
        )}
        </div>
        {/* Chat notices (lib/chat-notice) and the way back from a chat link: the
            panel's last rows, OUTSIDE the panes, which the phone navigator sheet
            and a desktop overlay pane cover. */}
        {backRow && (
          <BackToChat
            label={linkTitleOf(backRow)}
            onBack={() => { setBackTo(null); selectNavChat(backRow); }}
            onDismiss={() => setBackTo(null)}
          />
        )}
        <ChatNotices notices={chatNotices.notices} onHide={chatNotices.hide} />
      </div>

      {isMobile && tabsSheetOpen && (
        <ChatTabsSheet
          tabs={tabViews}
          activeKey={activeKey}
          onActivate={activateFromStrip}
          onClose={closeTab}
          navLoudest={navLoudest}
          running={runningViews}
          onOpenRunning={openRunning}
          onOpenNav={openNavigator}
          onOpenFiles={() => { if (!panes.rightOpen) panes.toggleRight(); }}
          onNewChat={newChatHere}
          onOpenTerminal={showTerminal}
          onDismiss={() => setTabsSheetOpen(false)}
        />
      )}

      {rowMenu && rowMenu.chat.harness === 'terminal' && (() => {
        const t = terminalTargetOf(rowMenu.chat);
        return (
          <TerminalRowMenu
            name={t.name}
            color={t.color}
            anchor={rowMenu.anchor}
            onClose={() => setRowMenu(null)}
            onRename={(name) => terminalActions.rename(t.id, name)}
            onSetColor={(color) => terminalActions.setColor(t.id, color)}
            onCloseTerminal={() => { void terminalActions.close(t); }}
          />
        );
      })()}
      {rowMenu && rowMenu.chat.harness !== 'terminal' && (
        <ChatRowMenu
          chat={rowMenu.chat}
          anchor={rowMenu.anchor}
          onClose={() => setRowMenu(null)}
          onRename={(title) => chatActions.rename(rowMenu.chat, title)}
          onSetPinned={(pinned) => chatActions.pin(rowMenu.chat, pinned)}
          onSetArchived={(archived) => chatActions.archive(rowMenu.chat, archived)}
          onDelete={() => chatActions.remove(rowMenu.chat)}
          moveTargets={moveTargets}
          onMove={(to) => chatActions.move(rowMenu.chat, to)}
        />
      )}
      {harnessMenu && (
        <HarnessMenu
          anchor={harnessMenu.anchor}
          projectName={projectNameOf(harnessMenu.projectId)}
          onClose={() => setHarnessMenu(null)}
          onPick={(harness) => (harness === 'terminal'
            ? newTerminalIn(harnessMenu.projectId)
            : createChatIn(harnessMenu.projectId, harness))}
          discard={discardOfferFor(harnessMenu.projectId)}
          chatsOnly={harnessMenu.projectId === MANAGER_GROUP_ID}
        />
      )}
      {scopeMenu && 'project' in scopeMenu && (() => {
        const Menu = scopeMenu.project.kind === 'agent' ? AgentRowMenu : WorkspaceRowMenu;
        return (
          <Menu
            project={scopeMenu.project}
            anchor={scopeMenu.anchor}
            onClose={() => setScopeMenu(null)}
            onNewChat={(projectId, anchor) => setHarnessMenu({ projectId, anchor })}
            onEditPersona={setPersonaFor}
            onEditWake={setWakeFor}
            onNavigate={(path) => { navigate(path); closeLeftIfOverlay(); }}
          />
        );
      })()}
      {scopeMenu && 'room' in scopeMenu && (
        <RoomRowMenu room={scopeMenu.room} anchor={scopeMenu.anchor} onClose={() => setScopeMenu(null)} onOpen={roomsHost.navProps.onSelectRoom} onDeleted={roomsHost.onRoomGone} />
      )}
      {persona && (
        <AgentPersonaDrawer
          key={`${persona.slug}:${persona.wake}`}
          agentName={persona.slug}
          focusWake={persona.wake}
          onClose={() => setPersona(null)}
          onViewRaw={() => { setRawPersonaFor(persona.slug); setPersona(null); }}
        />
      )}
      {rawPersonaFor && <AgentEditorModal isOpen agentName={rawPersonaFor} onClose={() => setRawPersonaFor(null)} />}
      {viewMenu && (
        <ViewMenu
          anchor={viewMenu.anchor}
          onClose={() => setViewMenu(null)}
          detail={chatNavView.detail}
          onSetDetail={chatNavView.setDetail}
          focus={chatNavView.focus}
          onSetFocus={chatNavView.setFocus}
          onCollapseAll={chatNavView.collapseAll}
          onExpandAll={chatNavView.expandAll}
        />
      )}

      {/* The kebab's Model row (every width; the composer has the picker
          when the panel is wide enough) */}
      {showMobileModelPicker && (
        <ModelSheet
          claudeCode={backend === 'claude-code'}
          value={chatModel}
          onChange={(spec) => { setChatModel(spec); reloadModel(spec); }}
          models={models}
          defaultSpec={defaultModelSpec}
          onClose={() => setShowMobileModelPicker(false)}
        />
      )}

      {ambientOpen && (
      <AmbientOverlay
        onClose={() => setAmbientOpen(false)}
        connected={isConnected}
        agentPhase={agentPhase}
        lastQuestion={lastQuestion}
        answer={ambientAnswer}
      />
      )}

      {/* The one Voice settings panel: input, wake word and output */}
      <VoiceSettingsPanel
        isOpen={showVoiceSettings}
        onClose={() => setShowVoiceSettings(false)}
        onTestVoice={tts.testVoice}
        onOutputChange={tts.onVoiceOutputChange}
      />
    </ChatTitles.Provider>
  );
}
