import { createContext } from 'react';
import type { ChatView } from '../lib/chatViewModel';
import type { RosterTarget } from '../lib/roster-target';
import type { LivePreview, RemotePreviewSource } from '../lib/livePreview';

/**
 * The raw context object lives in its own non-component file so
 * ChatViewContext.tsx can export only components
 * (satisfies react-refresh/only-export-components). Mirrors
 * `chat-socket-context-value.ts`.
 */
export interface ChatViewValue {
  /** Which conversation the chat window is showing right now. */
  view: ChatView;
  /**
   * The workspace CHAT the chat window shows when an agent tab is active (the
   * view above names only the workspace). Published by ChatPanel from its
   * active tab; read by the roster host so a spoken turn to the displayed agent
   * reaches the chat on screen, not a server-picked default (2026-10-15).
   */
  displayedAgentChat: RosterTarget | null;
  setDisplayedAgentChat: (chat: RosterTarget | null) => void;
  /**
   * Every agent chat OPEN in a chat-panel tab, published by ChatPanel like
   * `displayedAgentChat` (2026-10-29). A spoken turn to a workspace that is not
   * on screen goes to an open tab of it before its default chat
   * (lib/workspace-chat#pickWorkspaceChat). An equal list keeps its identity.
   */
  openAgentChats: readonly RosterTarget[];
  setOpenAgentChats: (chats: readonly RosterTarget[]) => void;
  /**
   * Move the view. This is the ONLY state a switch changes: in multi mode
   * there is no persistent voice target for it to touch -- every spoken turn
   * names its own agent in its head phrase. The view follows voice, never the
   * reverse.
   */
  setView: (view: ChatView) => void;
  /**
   * A chat surface offers its composer as the destination for spoken text.
   *
   * The seam a `dictate` turn writes to, and the one a `view` turn spoken WITH
   * a payload uses to preserve it. It lives on the VIEW context because the
   * destination is "whatever is on screen", and only this context knows that --
   * the alternative was a second window event per surface, which is how two
   * copies of a rule start disagreeing.
   *
   * A REGISTRATION rather than a piece of state, for the same reason
   * `noteViewActivity` is: a seed held as state would have to be watched by an
   * effect that then calls setState, which is a real lint error in this tree and
   * a re-render nobody needs. Returns its own unregister.
   */
  registerComposer: (viewKey: string, append: (text: string) => void) => () => void;
  /**
   * APPEND text to the composer of whatever view is displayed RIGHT NOW.
   *
   * Reads the displayed key at CALL time, which is what makes a `view` action
   * work: it switches first and seeds second, so the payload lands in the chat
   * being entered rather than the one being left.
   *
   * THE ENTERING SURFACE HAS NOT RENDERED YET at that moment -- the switch is a
   * scheduled state update and this call is not a React event -- so a composer
   * that is not registered is the NORMAL case, not a failure. The seed is then
   * HELD for that view and delivered when its composer registers (bounded by a
   * short TTL, so a seed nobody ever collects cannot ambush a much later
   * mount). jsdom flushes synchronously and Chrome does not; holding the seed
   * is what makes the two agree.
   *
   * Returns true when the words are SAFE -- landed now, or held for the
   * displayed view's composer -- and false only for empty text. A false must be
   * treated as the words being gone. DELIBERATELY NOT ChatPanel's
   * `openChatPanel(seed)` path, which REPLACES the composer and opens the
   * panel: appending is what keeps a second dictation from destroying the
   * first.
   */
  seedDisplayedComposer: (text: string) => boolean;
  /**
   * A chat surface offers its composer for the LIVE dictation preview: the
   * words a wake turn or desk dictation is hearing, before its final lands
   * (docs/plans/2026-10-29-live-preview-everywhere.md). A registration, like
   * `registerComposer` and for the same reasons; returns its own unregister.
   */
  registerComposerPreview: (
    viewKey: string,
    show: (source: RemotePreviewSource, preview: LivePreview | null) => void,
  ) => () => void;
  /**
   * Draw (or, with null, clear) `source`'s live preview in the composer of the
   * view displayed RIGHT NOW. When the view has moved since the last call, the
   * composer that showed it is cleared first, so a preview is never left behind
   * in a chat the words are no longer going to.
   */
  previewDisplayedComposer: (source: RemotePreviewSource, preview: LivePreview | null) => void;
  /** View keys (`chatViewKey`) with a turn in flight, for the working dots. */
  workingKeys: ReadonlySet<string>;
  /** View keys whose transcript grew while not displayed. Cleared on display. */
  unreadKeys: ReadonlySet<string>;
  /**
   * Report a view's live state; the provider derives the badge sets. Called by
   * the roster host for agent views and by ChatPanel for the main chat --
   * event-driven, so no consumer needs a setState-in-effect exemption.
   */
  noteViewActivity: (key: string, info: { busy?: boolean; messageCount?: number }) => void;
}

export const ChatViewContext = createContext<ChatViewValue | null>(null);
