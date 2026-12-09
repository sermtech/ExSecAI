/**
 * Decoupled way to open the global ChatPanel from anywhere (e.g. the workspace
 * header), without threading its private open-state through context. ChatPanel
 * is a single global instance mounted in Layout; it listens for this event and
 * sets itself open. Used so workspace pages -- where the desktop chat pill is
 * not drawn, so it never covers the thread Send button -- still have a chat
 * entry point.
 */
export const OPEN_CHAT_PANEL_EVENT = 'exsecai:open-chat-panel';

/**
 * Fire-and-forget: ask the global ChatPanel to open. Pass an optional `seed`
 * to prefill the composer (NOT auto-sent) and an optional `agent` to preselect
 * one expert; no arg still just opens the panel.
 *
 * `agent` rides the SAME event rather than a second one because the panel
 * already owns `set_agent` -- the Expert Page's Talk control adds a caller, not
 * a mechanism. Both stay optional and independent: the workspace header passes
 * neither, and switching the agent there would silently retarget the general chat.
 */
export function openChatPanel(seed?: string, agent?: string): void {
  const detail = { ...(seed ? { seed } : {}), ...(agent ? { agent } : {}) };
  const init = Object.keys(detail).length ? { detail } : undefined;
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, init));
}

/**
 * Open the panel ON ITS TERMINAL TAB -- the spoken "show terminal" action
 * (docs/plans/2026-08-28-voice-terminal-control-design.md). It rides the SAME
 * event for the reason `agent` does: the panel already owns its tab state,
 * so this adds a caller, not a mechanism. With a `pick` (a spoken "terminal two")
 * it opens THAT terminal's tab; without one the panel opens the last viewed.
 */
export function openTerminalWindow(pick?: { id: string; projectId: string }): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { tab: 'terminal', terminal: pick } }));
}

/**
 * Open the panel ON ONE CHAT -- the Ctrl+K palette's Chats group. `chatKey` is
 * the navigator's `<projectId>/<chatId>` (nav-adapter#chatNavKey). The panel
 * opens it exactly as a click on its navigator row does (tab, or the main chat
 * for General) and reveals the row. Same event as above: the panel owns its
 * tabs, so this adds a caller, not a mechanism.
 */
export function openChatInPanel(chatKey: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { chat: chatKey } }));
}

/**
 * Open a chat from a CHAT LINK in the chat panel (`chat/ChatLink`, 2026-11-09):
 * the same pick as `openChatInPanel`. `toSide` (the link is in the FOCUSED pane):
 * open it BESIDE that pane where the split view can show two; false (the link is
 * in the passive pane): open it in the focused pane, so the pane holding the link
 * stays. With one pane on screen it opens in place and ChatPanel offers a
 * "Back to" row naming the chat the link was in.
 */
export function openChatFromLink(chatKey: string, toSide: boolean): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { chat: chatKey, toSide, fromLink: true } }));
}

/** Where `openNewChat` creates its chat; both parts optional. */
export interface NewChatTarget {
  project?: string;
  harness?: 'pi' | 'claude-code';
}

/**
 * Open the panel on a FRESH main chat -- the sidebar's "New chat" (calm fixes,
 * 2026-10-27, SHELL-04). Before this, "New chat" called `openChatPanel()` and
 * the panel reopened whatever chat was last active, so a new topic landed in an
 * old conversation. The panel creates the chat; this only states the intent.
 */
export function openNewChat(agent?: string, target?: NewChatTarget): void {
  // `agent` binds the NEW chat to one expert in the same event (the Expert
  // Page's Talk, LIBA-13), so it can never retarget whatever chat was open.
  // `target` names the project and harness the chat is for (the palette's
  // "New Claude Code chat in <project>"); omitted, the panel uses General on
  // the harness in use.
  const detail = {
    intent: 'new',
    ...(agent ? { agent } : {}),
    ...(target?.project ? { project: target.project } : {}),
    ...(target?.harness ? { harness: target.harness } : {}),
  };
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail }));
}

/**
 * Open the panel on the General Manager chat -- "Ask manager" by voice ("Hey
 * Chief", docs/plans/2026-11-01-hey-chief-manager.md). The panel runs its own
 * `askManager`: the active GM chat, or a new one given the role when none exists.
 * Same event as above: this adds a caller, not a mechanism.
 */
export function openManagerChat(): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { intent: 'manager' } }));
}

/**
 * Open the panel on a GENERAL chat that is not Chief -- a General voice turn ("agent
 * chat", Hey Phoenix, an unaddressed Hey Jarvis; docs/plans/2026-11-09-chief-general-routing.md).
 * `chatId` = that chat (a spoken "chat N"); absent, ChatPanel keeps a General chat
 * already on the main surface, else takes the pinned General pane's ("Use mic here"),
 * else the most recent one (nav-model#generalChatOf), else makes one.
 */
export function openGeneralChat(chatId?: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { intent: 'general', chatId } }));
}

/**
 * Open the panel showing OPEN CHATS (the phone's tabs sheet, every open chat plus
 * "All chats") -- one gesture from anywhere to any open chat: a long-press on the
 * phone's Chat tab (BottomNav, 2026-11-09). ChatPanel owns the sheet.
 */
export function openChatsSheet(): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { intent: 'open-chats' } }));
}

/** Open the panel with its chat navigator (history) showing -- More > Chat history. */
export function openChatHistory(): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { intent: 'history' } }));
}

/**
 * Open AMBIENT MODE -- the Ctrl+K palette's Ambient action (SHELL-10). Its
 * opener is private state inside ChatPanel, so this states the intent and the
 * panel opens its own overlay; the panel opens underneath it, so closing
 * ambient lands on the conversation it was driving.
 */
export function openAmbient(): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { intent: 'ambient' } }));
}

/** Open the panel with its navigator on one project -- the palette's Projects group. */
export function openProjectInPanel(projectId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_PANEL_EVENT, { detail: { project: projectId } }));
}

/**
 * THE PANEL'S OPEN STATE, published (calm redesign, 2026-10-27). Desktop opens
 * the panel from a header toggle and the chat pill (D10, hidden while the panel
 * is open), the phone from the Chat tab, and each must know whether it is open. ChatPanel is
 * the one writer (`publishChatPanelOpen` from its isOpen effect); openers read
 * it through `hooks/useChatPanelOpen.ts`. A module store rather than context,
 * for the same reason the open event exists: ChatPanel is a single global
 * instance and its callers should not need its private state threaded to them.
 */
export const TOGGLE_CHAT_PANEL_EVENT = 'exsecai:toggle-chat-panel';

/** Fire-and-forget: open the panel if closed, close it if open. */
export function toggleChatPanel(): void {
  window.dispatchEvent(new CustomEvent(TOGGLE_CHAT_PANEL_EVENT));
}

/**
 * Close the panel; a closed panel stays closed. The phone's page tabs send it on
 * every tap: the panel yields to a PATHNAME change on its own, but a tap on the
 * tab of the page already under the chat changes nothing, so the chat stayed on
 * top (owner report, 2026-10-29). A toggle cannot stand in for it -- sent from a
 * stale open state it would OPEN the chat.
 */
export const CLOSE_CHAT_PANEL_EVENT = 'exsecai:close-chat-panel';

export function closeChatPanel(): void {
  window.dispatchEvent(new CustomEvent(CLOSE_CHAT_PANEL_EVENT));
}

let chatPanelOpen = false;
const openListeners = new Set<() => void>();

/** Called by ChatPanel only. A repeat of the current value notifies nobody. */
export function publishChatPanelOpen(open: boolean): void {
  if (open === chatPanelOpen) return;
  chatPanelOpen = open;
  openListeners.forEach((l) => l());
}

export function getChatPanelOpen(): boolean {
  return chatPanelOpen;
}

export function subscribeChatPanelOpen(listener: () => void): () => void {
  openListeners.add(listener);
  return () => { openListeners.delete(listener); };
}
