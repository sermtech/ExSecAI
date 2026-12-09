/**
 * Which conversation the chat window is showing, and which agent sockets that
 * implies should be open.
 *
 * Pure on purpose. The arrows and a spoken turn move the same state, so the
 * movement rule must be one thing; and "which sockets should be open" is the
 * rule that decides how much server load an idle page carries, which is worth
 * being able to test without a WebSocket.
 */

import type { DeliveredKind } from '../hooks/wakeTurnDelivery';
import type { VoiceRoutingTarget } from './voiceRouting';
import type { VoiceRoutingAgent } from './voiceDefaults';
import { isReservedTarget } from './voiceRouting';

/**
 * An agent view names a WORKSPACE, and optionally ONE of its chats
 * (2026-10-29): a delivered spoken turn names the chat it went to, so the
 * window opens that chat rather than re-resolving one. A view with no
 * `chatId` (the switcher ring, a bare "switch to") leaves the chat choice to
 * the panel.
 */
export type ChatView =
  | { kind: 'main' }
  | { kind: 'agent'; workspaceId: string; chatId?: string };

export const MAIN_CHAT_VIEW: ChatView = { kind: 'main' };

export interface ChatViewRouting {
  mode?: string;
  agents?: readonly VoiceRoutingAgent[];
}

/**
 * The ring the arrows walk: main chat first, then the roster IN ITS OWN ORDER.
 *
 * Roster order is the user's mental model -- it is the order they typed the
 * agents in and the order the earcon motifs are keyed on -- so re-sorting here
 * would make the arrows and the sounds disagree.
 *
 * In single mode the ring is main chat alone, which is what makes the arrows
 * absent rather than disabled: a surface with one view has nothing to cycle.
 */
export function buildChatViews(routing: ChatViewRouting | null | undefined): ChatView[] {
  if (!routing || routing.mode !== 'multi') return [MAIN_CHAT_VIEW];
  const agents = routing.agents ?? [];
  // The main-chat sentinel gets NO agent entry: main chat is already index 0,
  // and a second home would make the arrows and the earcon motifs disagree
  // about how many stops the ring has.
  //
  // A row with NO workspaceId is a `dictate` row -- it names no agent, so it is
  // not a stop on the ring either. The test is the id rather than the action
  // type because that is the property the ring actually needs: a stop must have
  // somewhere to point.
  //
  // The roster has one row per CALL PHRASE, so an agent with three phrases is
  // three rows. A stop is a workspace: the first row naming it places it, and
  // later rows add nothing (CHAT-04 -- the chat menu listed each agent thrice).
  const stops: ChatView[] = [];
  const seen = new Set<string>();
  for (const a of agents) {
    if (!a.workspaceId || isReservedTarget(a.workspaceId)) continue;
    if (seen.has(a.workspaceId)) continue;
    seen.add(a.workspaceId);
    stops.push({ kind: 'agent', workspaceId: a.workspaceId });
  }
  return [MAIN_CHAT_VIEW, ...stops];
}

/**
 * Where the chat window goes when a routed turn LANDS. The view follows the
 * address (design criterion 9); a reserved target (main chat, manager) is a General chat, so it
 * goes home rather than to an agent panel wired to a workspace that does not
 * exist. Kept beside the ring so the two readings of the sentinel cannot
 * drift apart.
 */
export function deliveredTurnView(workspaceId: string, chatId?: string): ChatView {
  if (isReservedTarget(workspaceId)) return MAIN_CHAT_VIEW;
  return chatId ? { kind: 'agent', workspaceId, chatId } : { kind: 'agent', workspaceId };
}

/**
 * Same kind and workspace; for two agent views that BOTH name a chat, the same
 * chat too -- so a delivered turn to another chat of the displayed workspace
 * still switches. A view naming no chat matches any chat of its workspace.
 */
export function isSameChatView(a: ChatView, b: ChatView): boolean {
  if (a.kind === 'main' || b.kind === 'main') return a.kind === b.kind;
  if (a.workspaceId !== b.workspaceId) return false;
  return a.chatId === undefined || b.chatId === undefined || a.chatId === b.chatId;
}

/** The main chat's key in badge bookkeeping (working/unread sets). */
export const MAIN_CHAT_VIEW_KEY = 'main';

/**
 * A view's identity flattened to one string, for keying badge state.
 *
 * It is `isSameChatView` in another shape for views naming no chat -- equal
 * keys if and only if the same view -- which holds because workspace ids are
 * server-minted (`fw-*`) and can never be the literal 'main'. A view's
 * `chatId` is NOT in the key: the working/unread badges are per agent, and
 * every chat of a workspace shares one. Kept beside the identity rule so the
 * two cannot drift apart unnoticed; the test pins their agreement.
 */
export function chatViewKey(view: ChatView): string {
  return view.kind === 'main' ? MAIN_CHAT_VIEW_KEY : view.workspaceId;
}

/**
 * Step through the ring, wrapping.
 *
 * A current view that is NOT in the ring returns main chat rather than index 0
 * arithmetic on -1. That case is real and not defensive: the roster is editable
 * while the window is open, so the displayed agent can be deleted out from under
 * the view, and continuing to render an agent panel wired to a workspace nobody
 * routed to is worse than going home.
 */
function step(views: ChatView[], current: ChatView, delta: number): ChatView {
  const index = views.findIndex((v) => isSameChatView(v, current));
  if (index < 0) return MAIN_CHAT_VIEW;
  const next = (index + delta + views.length) % views.length;
  return views[next];
}

export function nextChatView(views: ChatView[], current: ChatView): ChatView {
  return step(views, current, 1);
}

export function prevChatView(views: ChatView[], current: ChatView): ChatView {
  return step(views, current, -1);
}

/**
 * The workspace ids whose sockets the host should hold open right now:
 * the DISPLAYED agent, plus anything still finishing a turn.
 *
 * "Selected plus settling" rather than one socket per rostered agent. Opening
 * them all would warm a live backend session per workspace on every page load --
 * `subscribe` calls `getOrCreateAgent` server-side -- whether or not anyone ever
 * speaks to them.
 *
 * The settling half is not an optimisation, it is correctness: a view that moves
 * away mid-answer must not close the socket carrying the reply the user asked
 * for, and that reply's AUDIO is what holds the wake detector disarmed. Closing
 * it early drops the answer and re-arms the detector into the app's own voice.
 *
 * The main chat socket never appears here -- it is owned by the provider and is
 * always mounted.
 *
 * STATED COST: an agent with no open socket has no live badge, so activity
 * between sockets is invisible until one reopens. Voice is the only thing that
 * starts a background agent turn, and voice moves the view to that agent, so the
 * blind spot is narrow -- but it is real.
 */
export function socketsToHold(displayed: ChatView, settling: ReadonlySet<string>): string[] {
  const ids = new Set<string>(settling);
  if (displayed.kind === 'agent') ids.add(displayed.workspaceId);
  return [...ids];
}

/**
 * The view a delivered turn leaves the window on, or null when nothing more is
 * to be set. A SEND names the chat it went to (the roster host records it). A
 * `switched` delivery is null: `deps.switchView` already set the view WITH the
 * chat id (a spoken "chat N"), and the delivery fact carries no chat, so setting
 * it again here is what dropped the number back to the picker. ONE place sets a
 * switch's view. Layout's onDelivered is the only caller. It lives here, not in
 * hooks/wakeTurnDelivery.ts, because the delivery fork must stay blind to the chat view
 * (components/chat/shell/ChatViewSwitcher.test.tsx).
 */
export function viewAfterDelivery(
  target: VoiceRoutingTarget,
  kind: DeliveredKind,
  sentChatId: string | undefined,
): ChatView | null {
  if (kind === 'switched') return null;
  return deliveredTurnView(target.workspaceId, sentChatId);
}
