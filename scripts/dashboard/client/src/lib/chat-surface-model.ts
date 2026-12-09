/**
 * What a chat surface can DO, so one shell can render three of them honestly.
 *
 * Phase 2 of docs/plans/2026-08-09-chat-surface-consolidation-design.md. The
 * three surfaces do not have the same capabilities and cannot be made to
 * without new server wiring: `routes/realtime/workspace-agent.js` handles
 * eleven message types and none of them is rename, pin, archive, delete, fast
 * mode or factory. Conversely the workspace agent has a context LEVEL where the
 * main chat has two independent toggles, plus a cost chip, Files, Changes and
 * "Run as isolated task" that the main chat has no concept of.
 *
 * So the shell reads this and renders the subset each surface actually
 * implements. Nothing is faked and nothing is disabled-and-mysterious -- a
 * control that is absent is absent because the socket behind it does not exist.
 *
 * When Phases 3 and 4 add the missing wiring, the flags flip; the shell does not
 * change. That is the point of naming them rather than branching on which
 * surface it happens to be.
 */
export interface ChatSurfaceCaps {
  /** The chat|terminal tab pair. ChatPanel only -- the workspace has Terminal
   *  as a sibling surface, not a tab inside the chat. */
  tabs: boolean;
  /** Per-chat Fast override (tri-state). No workspace-agent equivalent yet. */
  fast: boolean;
  /** The two independent context toggles (knowledge graph, insights). The
   *  workspace agent has a 4-level Context selector instead; both render
   *  through the same header slot. */
  contextToggles: boolean;
  /** The multi-agent factory pipeline menu. */
  factory: boolean;
  /** The 280px history panel toggle. */
  historyPanel: boolean;
  /** Fullscreen / dock-mode / close. Only the floating panel has these; the
   *  workspace surfaces are laid out by their page. */
  layoutControls: boolean;
  /** TTS controls in the header (voice settings, play last, chime). */
  voice: boolean;
  /**
   * The ambient-mode button. TRUE only where the surface can answer the
   * questions that surface asks -- it reads the chat socket's `agentPhase`
   * and `isConnected`, and the microphone through `lib/ambient/voice-bus.ts`.
   *
   * It is a capability rather than an optional callback because the overlay is
   * a TAKEOVER: it covers the whole viewport at z-10000, above every modal
   * tier in the app. A surface that is itself embedded in a page (the
   * workspace lane, the lesson dock) would be putting a full-screen surface
   * over its own host from a control the host does not know about.
   */
  ambient: boolean;
}

/** Every capability on. ChatPanel's shape, and the base to subtract from. */
export const FULL_CHAT_CAPS: ChatSurfaceCaps = {
  tabs: true,
  fast: true,
  contextToggles: true,
  factory: true,
  historyPanel: true,
  layoutControls: true,
  voice: true,
  ambient: true,
};

/**
 * The workspace agent as it stands TODAY, before Phases 3-4.
 *
 * Both `fast` and the chat CRUD behind the history panel arrived in Phase 3.
 * `factory` is the one capability deliberately NOT ported -- see the flag.
 */
export const WORKSPACE_AGENT_CAPS: ChatSurfaceCaps = {
  tabs: false,
  // TRUE since Phase 3: the chat record carries a fastOverride and
  // WorkspaceAgentManager injects the block per turn.
  fast: true,
  contextToggles: false,
  // FALSE, and NOT pending. The owner cancelled the factory port on 2026-08-09
  // after Phase 3. The pipeline's two hook points do exist in the workspace
  // path (beside buildAgentContextPrefix, and the turn_end subscription in
  // _buildEntry), so this is buildable -- it was simply judged not worth it.
  // Factory stays a main-chat capability.
  factory: false,
  // TRUE since ChatHistoryPanel took an external session list: the workspace
  // agent's chats arrive over its socket rather than from GET /chat/sessions,
  // and the panel now accepts either. Its per-row actions are gated separately
  // (rename/pin/archive/delete do not exist on the workspace wire), so the
  // panel renders with open-and-new only.
  historyPanel: true,
  layoutControls: false,
  voice: true,
  // FALSE: the workspace lane lives inside a page that owns its own layout,
  // and a full-viewport takeover launched from inside it would cover the very
  // surface it belongs to. Not an omission.
  ambient: false,
};

/**
 * The lesson dock: a scoped chat inside a panel that owns its own geometry, so
 * it draws no layout controls of its own and keeps no history panel (there is
 * no room beside a 320px minimum width).
 *
 * `voice` is false but the dock DOES have a microphone. The flag governs the
 * header's TTS controls, and the dock deliberately mounts no useChatTts:
 * onTurnEndRef/onAgentEndRef are single mutable-ref slots on the SHARED
 * workspace socket, so a second writer would silently steal AgentLane's
 * subscription. Speech IN, no speech OUT.
 */
/**
 * A rostered agent's conversation shown IN THE MAIN CHAT WINDOW
 * (`components/chat/AgentChatView.tsx`, displayed by the header's view switcher
 * or by a spoken address in multi-mode voice routing).
 *
 * Sibling of WORKSPACE_AGENT_CAPS -- same socket, same eleven message types --
 * minus the workspace-only chrome: no Changes panel, no cost chip, no file
 * rail. Those are `AgentLaneExtras` (header extras, not capabilities), which
 * this view simply does not pass; they stay on the mission page where the
 * diff and the file tree actually live.
 *
 * `layoutControls` is the ONE flag that differs, and it is true because this
 * surface REPLACES ChatPanel's header while displayed: the panel's layout
 * controls it carries (the kebab's Fullscreen/Dock items, a phone's Close) must
 * not vanish because the conversation shown inside the panel changed. On
 * desktop the inline window controls are on the panel's tab strip instead
 * (ChatTabs `windowControls`). The drift test pins this relationship.
 */
export const CHAT_WINDOW_AGENT_CAPS: ChatSurfaceCaps = {
  tabs: false,
  fast: true,
  contextToggles: false,
  factory: false,
  historyPanel: true,
  layoutControls: true,
  voice: true,
  ambient: false,
};

export const DOCK_CHAT_CAPS: ChatSurfaceCaps = {
  tabs: false,
  fast: false,
  contextToggles: false,
  factory: false,
  historyPanel: false,
  layoutControls: false,
  voice: false,
  // FALSE for the same reason as the workspace lane, and one more: the dock
  // has a microphone but no TTS, so half of what the surface would draw is
  // structurally absent here.
  ambient: false,
};
