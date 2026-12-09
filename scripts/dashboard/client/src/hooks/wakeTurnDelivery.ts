/**
 * Where a finished wake turn goes -- the fork between the shared chat socket and
 * a rostered workspace agent.
 *
 * A pure function rather than logic inside `useWakeAgent`, for the reason the
 * voice reducer is pure: the branch that matters here is a FAILURE branch, and a
 * failure branch buried in a hook is one nobody can drive in a test without a
 * microphone, a socket and a mounted provider.
 *
 * THE RULE: an addressed turn that cannot be delivered is CANCELLED, never
 * re-routed. Falling back to the main chat would take a spoken instruction meant
 * for one agent -- with its own working directory and write powers -- and hand it
 * to a different one. That is worse than losing the turn, and losing it is
 * recoverable: the text is handed back so the composer can hold it.
 */

import {
  MAIN_CHAT_WORKSPACE_ID,
  MANAGER_WORKSPACE_ID,
  isReservedTarget,
  reservedTargetName,
  effectiveRoutingAgents,
  hasDeliverableTurn,
  parseBindPayload,
  type ParsedBind,
  type VoiceRoutingAgent,
  type VoiceRoutingTarget,
  type VoiceRoutedAction,
  type VoiceWakeRole,
} from '../lib/voiceRouting';
import type { WakeHead, WakeWords } from '../lib/voiceWakeSet';
import { chatCountLine, type ChatNumberPick } from '../lib/voiceChatNumber';
import type { ClipboardOutcome } from '../lib/clipboard';
import { MANAGER_NAME } from '../components/chat/nav/nav-model';

/**
 * Why a routed turn was not delivered. 'bind_refused' is a `bind` turn whose
 * change was not made (an unknown word or target, no catalog yet, or the
 * config save's own refusal); its reason travels as `onCancelled`'s detail.
 * 'manager_not_on_screen' is a turn to the manager when no General Manager chat
 * came on screen within MANAGER_WAIT_MS; 'general_not_on_screen' is the same for a
 * turn to General (a non-Chief General chat): nothing is sent (see sendToTarget).
 * 'unknown_terminal' is a terminal pick the server refused (no such number);
 * its spoken line travels as `onCancelled`'s detail, like 'bind_refused'.
 */
export type RoutedTurnCancelReason = 'no_host' | 'undeliverable' | 'bind_refused'
  | 'manager_not_on_screen' | 'general_not_on_screen' | 'unknown_chat' | 'unknown_terminal';

/**
 * What `selectTerminal` resolved a spoken name or number to: the terminal and
 * its project (so the panel can open it), or a refusal whose `line` (when the
 * server phrased one) is spoken as is.
 */
export type TerminalPick = { ok: true; id: string; projectId: string } | { ok: false; line?: string };

/**
 * The display phrase of a roster TARGET: the first ROUTE row naming the
 * workspace, or a reserved target's name ('main chat', 'manager') with no row; null when nothing
 * names it (a dangling binding). The same rule core's `finalizeBound` phrases
 * a bound turn with, so the pill lit at wake and the delivered address agree.
 */
export function bindingTargetPhrase(
  agents: readonly VoiceRoutingAgent[] | undefined,
  workspaceId: string,
): string | null {
  const row = effectiveRoutingAgents(agents)
    .find((a) => (a.action ?? 'route') === 'route' && a.workspaceId === workspaceId);
  if (row) return row.phrase;
  return reservedTargetName(workspaceId);
}

/**
 * A turn's first words, quoted, for the voice trace of a FALLBACK turn: enough to
 * see whether an address was misheard ("swiss to agent chat ..."), not the body.
 */
export function heardHeadOf(text: string, words = 6): string {
  const all = text.trim().split(/\s+/).filter(Boolean);
  return JSON.stringify(all.slice(0, words).join(' ') + (all.length > words ? '...' : ''));
}

/**
 * What a `bind` turn SAYS. None of these may name a wake word: a confirmation
 * that says "hey phoenix" wakes the app on its own voice (the cue lint refuses
 * such a line for the same reason), so the word is "that wake word" throughout,
 * and a target is named only by its roster phrase, which the config already
 * refuses to let contain a wake phrase.
 */
const BIND_PARSE_ERROR_LINES: Record<Extract<ParsedBind, { error: string }>['error'], string> = {
  unknown_wake_word: 'I do not know that wake word.',
  unknown_target: 'There is no agent by that name.',
  empty_payload: 'Say which wake word to bind.',
};
const BIND_NO_CATALOG_LINE = 'The wake word list has not loaded yet.';
const BIND_REFUSED_LINE = 'That change was refused.';

function bindConfirmation(role: VoiceWakeRole, agents: readonly VoiceRoutingAgent[]): string {
  if (role === null) return 'Done. That wake word is off.';
  if (role === 'general') return 'Done. That wake word is general now.';
  if (role.workspaceId === MAIN_CHAT_WORKSPACE_ID) return 'Done. That wake word now opens the main chat.';
  if (role.workspaceId === MANAGER_WORKSPACE_ID) return 'Done. That wake word now opens Chief.';
  // parseBindPayload only returns a workspace a route row names, so the phrase exists.
  return `Done. That wake word now goes to ${bindingTargetPhrase(agents, role.workspaceId)}.`;
}

/**
 * How a turn LANDED, for the spoken cue and the view move.
 *
 * 'sent' and 'sentFallback' are two stages and not one flag, because they must
 * SOUND different: with `unaddressed: 'current'` a misheard head phrase no
 * longer cancels, it delivers, and the only thing standing between that and a
 * silent misroute is a cue that does not sound like an addressed send.
 *
 * 'switched' and 'captured' exist for the opposite reason: their success is
 * that NOTHING was sent, which is exactly what a dead turn also sounds like.
 *
 * The terminal kinds are the cue-stage names ('typed' / 'ran' / 'stopped' /
 * 'terminalSwitched') for the same reason 'sent' is: the kind IS the stage, so
 * the delivery fact and the sound cannot disagree. `terminalRead` has NO kind
 * on purpose -- the read-back audio is the feedback, and a cue would talk over
 * it.
 */
/** The message a voice SEND became, named for Undo: its chat and the client
 *  message id the server persisted the prompt under (2026-10-29). */
export interface VoiceSentMessage {
  chatId: string;
  messageId: string;
}

/** A voice send as Undo names it: which workspace (or the main-chat
 *  sentinel), which chat, which message. */
export interface VoiceSendRecord extends VoiceSentMessage {
  workspaceId: string;
}

/**
 * What the "Sent to <name>" toast calls a voice send's destination: "General"
 * for the main chat, else the roster phrase, else the workspace name. A
 * fallback target carries phrase '' when no row names the displayed agent.
 */
export function voiceSendName(target: VoiceRoutingTarget, workspaceName: string | null): string {
  if (target.workspaceId === MAIN_CHAT_WORKSPACE_ID) return 'General';
  if (target.workspaceId === MANAGER_WORKSPACE_ID) return MANAGER_NAME;
  return target.phrase || workspaceName || 'the chat on screen';
}

/**
 * Undo one voice send: rewind THAT message in THAT chat (the server stops a
 * running turn first and hands the words back for the composer). Returns null
 * when the rewind was sent, else the honest reason it was not.
 *
 * The main chat's socket rewinds the chat it SHOWS, so a main-chat Undo is
 * refused once General shows another chat -- the message id would be looked
 * up in the wrong conversation. An agent send rewinds through the roster
 * host's socket for that chat, which may have closed.
 */
export function undoVoiceSend(
  sent: VoiceSendRecord,
  deps: {
    mainChatOnScreen: () => string | null;
    rewindMain: (messageId: string) => void;
    undoAgentSend: (sent: VoiceSendRecord) => boolean;
  },
): string | null {
  if (isReservedTarget(sent.workspaceId)) {
    if (deps.mainChatOnScreen() !== sent.chatId) {
      return 'General now shows another chat. Open the chat it went to and rewind the message there.';
    }
    deps.rewindMain(sent.messageId);
    return null;
  }
  return deps.undoAgentSend(sent)
    ? null
    : 'the connection to that chat is closed. Rewind the message from the chat itself.';
}

export type DeliveredKind =
  | 'sent' | 'sentFallback' | 'switched' | 'captured'
  | 'typed' | 'ran' | 'stopped' | 'terminalSwitched' | 'terminalShown';

/**
 * Whether the clipboard took the text.
 *
 * RE-EXPORTED, not restated. This was a hand copy of the union in
 * `lib/clipboard.ts`, and on 2026-08-27 the two copies did what two copies of a
 * rule do: a fourth outcome ('failed', a SERVER clipboard refusing) landed there
 * and the dep type here silently rejected the only function that can produce it.
 * One definition site, so the delivery fork and the outcome vocabulary cannot
 * drift again.
 */
export type { ClipboardOutcome } from '../lib/clipboard';

export interface RoutedTurnDeps {
  /** Today's path: the shared chat socket, carrying the per-turn voice flag. */
  /** The main chat socket's send. False = refused (no chat on screen yet, not
   *  connected): the turn cancels loudly with its words, never "sent". */
  sendToChat: (text: string) => boolean;
  /**
   * Deliver to one rostered workspace agent. Supplied by the roster socket host;
   * ABSENT when no host is mounted, which is a cancellation and not a silent
   * no-op. Resolves false when the agent's socket cannot take the turn.
   */
  deliverToAgent?: (workspaceId: string, text: string, chatId?: string) => Promise<boolean>;
  /**
   * "chat N" (core/voice-chat-number.js): the chat a spoken number names in a
   * workspace, or the refusal with its chat count. Asked only when the action
   * carries `chatNumber`; absent then = `no_host`. A throw (unreadable list) is
   * `undeliverable`.
   */
  resolveChatNumber?: (workspaceId: string, n: number) => Promise<ChatNumberPick>;
  /**
   * Where an UNADDRESSED turn goes: a ONE-SHOT snapshot of the chat the window
   * is currently showing, taken at delivery time.
   *
   * INJECTED, and that is the whole guard. The fallback makes the view an input
   * to routing for the first time, inverting the standing "the view follows
   * voice, never the reverse" contract. Three things stop it becoming a loop:
   * this is a snapshot and never a subscription, so a view change cannot re-run
   * a routing decision; the fallback target IS the current view, so the
   * resulting view move is a fixed point; and this module still never imports
   * `chatViewModel` -- the view-to-target conversion happens at the Layout call
   * site, pinned at source level by ChatViewSwitcher.test.tsx.
   */
  getFallbackTarget?: () => VoiceRoutingTarget;
  /**
   * Move the chat window. A `view` action's whole effect; sends nothing.
   *
   * OPTIONAL for the same reason `deliverToAgent` is, and absence means the
   * same thing: no host is mounted, which is a CANCELLATION and never a silent
   * no-op. A view phrase that quietly did nothing would be indistinguishable
   * from one the matcher never heard.
   */
  switchView?: (workspaceId: string, chatId?: string) => void;
  /**
   * The chat a `view` of a WORKSPACE opens when no "chat N" named one: the
   * picker's chat, CREATED when the workspace has none (lib/workspace-chat
   * #resolveWorkspaceChat). Without it a switch to a chat-less workspace moved
   * nothing on screen while the cue still said "switched" (2026-11-29). A throw
   * cancels the switch as `undeliverable`. Absent = the old behaviour (the
   * panel picks a chat).
   */
  resolveViewChat?: (workspaceId: string) => Promise<string>;
  /**
   * APPEND text to the displayed chat's composer.
   *
   * Append, never replace: two dictations in a row must not destroy each other,
   * and the composer may already hold something the user typed. Absent means no
   * host, and cancels.
   *
   * THE BOOLEAN IS LOAD-BEARING. True means the words are SAFE -- landed in a
   * composer, or held for the entering view's composer to collect on mount
   * (`seedDisplayedComposer`'s contract). False means the words are GONE, and
   * the fork treats it as the loud failure it is. This was typed `void` once,
   * and discarding the boolean is exactly how 19 characters vanished with a
   * success cue playing over them (case D, 2026-08-27).
   */
  insertAtComposer?: (text: string) => boolean;
  /** Put text on the system clipboard, reporting which of three things happened. */
  writeClipboard?: (text: string) => Promise<ClipboardOutcome>;
  /** What the clipboard did, so a refusal can be said out loud in the UI. */
  onClipboard?: (outcome: ClipboardOutcome, text: string) => void;
  /**
   * The terminal seams (docs/plans/2026-08-28-voice-terminal-control-design.md).
   * They resolve against the terminal DISPLAYED on this device when there is
   * one (`getDisplayedTerminal`, one terminal per device), else against the
   * SERVER-held voice target -- this module never decides which PTY, for the
   * reason it never imports chatViewModel.
   *
   * `terminalInput` writes dictated text and/or one enumerated key; text is
   * sanitised server-side, so a false is a refusal (no target, dead session,
   * dead server), never a partial write. A `sessionId` aims one call at that
   * terminal instead of the voice target (the terminal on screen). `selectTerminal` points the voice target at a SPOKEN name or
   * number and returns the pick. `readTerminal` returns the rendered tail, or null
   * on failure -- '' is a real answer (an empty terminal), which is why the
   * failure value is null and not falsy-collapsed. Absence of any seam a
   * branch needs is a CANCELLATION, the switchView rule.
   */
  terminalInput?: (input: { sessionId?: string; text?: string; key?: 'enter' | 'ctrl-c' }) => Promise<boolean>;
  selectTerminal?: (name: string) => Promise<TerminalPick>;
  readTerminal?: (sessionId?: string) => Promise<string | null>;
  /**
   * Put the terminal WINDOW on screen -- the view-action shape for terminals.
   * With a pick it opens THAT terminal; bare it opens the last one viewed.
   */
  showTerminal?: (pick?: { id: string; projectId: string }) => void;
  /**
   * The terminal the focused chat-panel tab shows, panel open. null = none
   * focused (the unaddressed turn goes to the chat); `{ id: null }` = a
   * terminal tab with no terminal behind it (the turn is cancelled, never
   * sent to the chat).
   */
  getDisplayedTerminal?: () => { id: string | null } | null;
  /**
   * The universal stop: every speaking surface, the running chat generation,
   * the displayed workspace agent, the voice-target terminal. ONE seam, so
   * the fork never knows what "everything" is -- Layout composes it, and every
   * constituent is idempotent, which is what lets the early fire call it from
   * a live partial.
   */
  stopEverything?: () => void;
  /**
   * Speak dynamic text aloud (the read-back). Distinct from the pre-rendered
   * cue player: a terminal's output cannot be rendered at save time.
   */
  speakText?: (text: string) => void;
  /**
   * Say WHAT JUST EXECUTED after a terminalRun -- "Ran: git status". The
   * caller owns the gate (voice.json `terminal.speakCommand`) and the cap;
   * this fork only owns the order: echo fires on success, after the Enter,
   * never for a bare Enter (there is no command to name).
   */
  echoRunCommand?: (command: string) => void;
  /**
   * Re-point one wake word: `role` null = off. The caller performs the SAME
   * config save Settings uses (`useVoiceConfig().save({ wake: { words: {
   * [head]: role } } })`), and REJECTS with the server's own refusal text --
   * whether a change is ALLOWED (the last general word, a word bound outside
   * multi mode) is the config's rule, never restated here. Absent = no host.
   */
  rebindWakeWord?: (head: string, role: VoiceWakeRole) => Promise<void>;
  /**
   * What a `bind` payload is read against, snapshotted at delivery: the
   * installed heads (null until GET /api/voice/wake-heads lands -- a refusal,
   * never a guessed catalog), the current words, and the routing roster.
   * Absent = no host.
   */
  wakeBind?: {
    catalog: readonly WakeHead[] | null;
    words: WakeWords;
    agents: readonly VoiceRoutingAgent[];
  };
  /**
   * `detail` is the human reason, present for 'bind_refused' only: the other
   * reasons are phrased by the consumer from the target.
   */
  /**
   * Is the chat on screen a General Manager chat (its role is
   * `general-manager`)? Asked before a turn to the manager is sent; absent =
   * no, so the turn is cancelled rather than sent to another chat.
   */
  isManagerOnScreen?: () => boolean;
  /**
   * Is a GENERAL chat on screen -- the main view, its chat a General chat that is
   * not Chief (and `chatId` when one is named, a spoken "chat N")? Asked before a
   * turn to the main chat is sent or seeded; absent = no (fails closed), because
   * Chief shares General's socket (docs/plans/2026-11-09-chief-general-routing.md).
   */
  isGeneralOnScreen?: (chatId?: string) => boolean;
  onCancelled: (
    text: string,
    reason: RoutedTurnCancelReason,
    target: VoiceRoutingTarget,
    detail?: string,
  ) => void;
  /**
   * The turn REACHED somewhere. Fired only on success, because both consumers
   * hang off the delivery fact itself: the chat window follows the voice there
   * (design criterion 9), and the spoken cue confirms it. A single-mode turn
   * fires nothing -- it addressed nobody and moves no view.
   *
   * The target is NULL for a `dictate` turn: it went to no chat, so the view
   * must not move. A null target with a kind is the shape that makes "play a
   * cue but do not switch" expressible at all.
   */
  onDelivered?: (target: VoiceRoutingTarget | null, kind: DeliveredKind) => void;
}

/**
 * How long a turn to the manager waits for a General Manager chat to come on screen.
 * The first "Hey Chief, ..." with no GM makes one (ChatPanel#askManager: new_session,
 * then set_agent), which lands a moment after the wake; without the wait the sentence
 * was cancelled into the composer. Bounded, so a click away still cancels.
 */
export const MANAGER_WAIT_MS = 8000;
const MANAGER_POLL_MS = 100;

/** True as soon as `onScreen()` is, polling until MANAGER_WAIT_MS has passed. */
export async function comesOnScreen(onScreen: () => boolean): Promise<boolean> {
  for (let waited = 0; ; waited += MANAGER_POLL_MS) {
    if (onScreen()) return true;
    if (waited >= MANAGER_WAIT_MS) return false;
    await new Promise((resolve) => setTimeout(resolve, MANAGER_POLL_MS));
  }
}

/**
 * Send a delivered turn to `target`, or cancel loudly.
 *
 * Shared by the addressed and the fallback paths ON PURPOSE: the fallback rides
 * the same bounded-warm, fail-loud branches an addressed turn does, which is
 * what makes "a failed fallback cancels and never cascades to a second guess"
 * true by construction rather than by a rule someone has to remember.
 */
/**
 * A reserved target's chat on screen, OPENING it first when it is not (switchView:
 * Layout opens the active Chief, or for General the pinned General pane / the most
 * recent non-Chief General chat / chat N), then waiting up to MANAGER_WAIT_MS. False
 * = cancelled and reported; nothing may be sent or seeded. No seam = not on screen.
 */
async function reservedOnScreen(
  text: string,
  target: VoiceRoutingTarget,
  deps: RoutedTurnDeps,
  chatId?: string,
): Promise<boolean> {
  const toManager = target.workspaceId === MANAGER_WORKSPACE_ID;
  const seam = toManager ? deps.isManagerOnScreen : deps.isGeneralOnScreen;
  const onScreen = seam && (() => (toManager ? seam() : seam(chatId)));
  if (onScreen && !onScreen()) {
    if (chatId === undefined) deps.switchView?.(target.workspaceId);
    else deps.switchView?.(target.workspaceId, chatId);
  }
  if (!onScreen || !(await comesOnScreen(onScreen))) {
    deps.onCancelled(text, toManager ? 'manager_not_on_screen' : 'general_not_on_screen', target);
    return false;
  }
  return true;
}

async function sendToTarget(
  text: string,
  target: VoiceRoutingTarget,
  kind: DeliveredKind,
  deps: RoutedTurnDeps,
  chatId?: string,
): Promise<void> {
  // The main-chat sentinel: a destination that is the shared chat panel rather
  // than a workspace agent. It rides the same chat-socket path as an unrouted
  // turn -- `sendToChat` carries the per-turn phoenix flag at the call site --
  // and never the workspace-agent seam: there is no agent behind the id, and
  // the no_host cancellation below must not apply because the chat socket is
  // always mounted.
  //
  // The MANAGER sentinel rides the same socket, but only into a General Manager
  // chat, and the main-chat sentinel only into a General chat that is NOT Chief:
  // reservedOnScreen opens the right one and waits for it, which is what makes
  // "a turn never lands in the other one" hold on EVERY path (a spoken roster
  // row, an unaddressed fallback, a GM still being made, a click away before
  // the send). No seam = not on screen: it fails closed.
  if (isReservedTarget(target.workspaceId)) {
    if (!(await reservedOnScreen(text, target, deps, chatId))) return;
    if (!deps.sendToChat(text)) {
      deps.onCancelled(text, 'undeliverable', target);
      return;
    }
    deps.onDelivered?.(target, kind);
    return;
  }

  if (!deps.deliverToAgent) {
    deps.onCancelled(text, 'no_host', target);
    return;
  }

  let delivered = false;
  try {
    delivered = chatId === undefined
      ? await deps.deliverToAgent(target.workspaceId, text)
      : await deps.deliverToAgent(target.workspaceId, text, chatId);
  } catch {
    // The throw is already the answer. It is swallowed HERE and only here,
    // because the caller is told through onCancelled -- which is louder than an
    // exception the hook would have nowhere to surface.
    delivered = false;
  }
  if (!delivered) deps.onCancelled(text, 'undeliverable', target);
  else deps.onDelivered?.(target, kind);
}

/**
 * The chat id a "chat N" action names, resolved BEFORE anything is sent or
 * switched. `undefined` = no number spoken (the picker rule applies). `null` =
 * refused and already reported: an unknown number is SPOKEN and shown with the
 * agent's chat count, and never falls back to the default chat.
 */
async function numberedChatId(
  text: string,
  action: VoiceRoutedAction,
  target: VoiceRoutingTarget,
  deps: RoutedTurnDeps,
): Promise<string | null | undefined> {
  if (action.chatNumber === undefined) return undefined;
  if (!deps.resolveChatNumber) {
    deps.onCancelled(text, 'no_host', target);
    return null;
  }
  let pick: ChatNumberPick;
  try {
    pick = await deps.resolveChatNumber(target.workspaceId, action.chatNumber);
  } catch {
    deps.onCancelled(text, 'undeliverable', target);
    return null;
  }
  if ('chatId' in pick) return pick.chatId;
  const line = chatCountLine(target.phrase, action.chatNumber, pick.count);
  deps.speakText?.(line);
  deps.onCancelled(text, 'unknown_chat', target, line);
  return null;
}

/**
 * Resolve a spoken terminal name or number through `selectTerminal`. Returns
 * the ok pick, or null when it was refused and already reported: a refusal
 * with a server line is SPOKEN and cancelled 'unknown_terminal' carrying that
 * line; one without (unknown name, dead server, a throw) is 'undeliverable'.
 * Nothing is shown on a refusal -- opening the wrong terminal under a success
 * cue is a misroute with a scene change on top.
 */
async function pickTerminal(
  text: string,
  target: VoiceRoutingTarget,
  select: (name: string) => Promise<TerminalPick>,
  deps: RoutedTurnDeps,
): Promise<{ id: string; projectId: string } | null> {
  let pick: TerminalPick = { ok: false };
  try {
    pick = await select(text);
  } catch {
    pick = { ok: false };
  }
  if (pick.ok) return pick;
  if (pick.line) {
    deps.speakText?.(pick.line);
    deps.onCancelled(text, 'unknown_terminal', target, pick.line);
  } else {
    deps.onCancelled(text, 'undeliverable', target);
  }
  return null;
}

/** The displayed terminal's id, or undefined (none, or a tab with no terminal): the server voice target then. */
function displayedSessionId(deps: RoutedTurnDeps): string | undefined {
  return deps.getDisplayedTerminal?.()?.id ?? undefined;
}

/** The early Ctrl+C: aimed at the displayed terminal when there is one, else the voice target. */
export function earlyStopInput(
  displayedTerminal: { id: string | null } | null | undefined,
): { sessionId?: string; key: 'ctrl-c' } {
  return displayedTerminal?.id ? { sessionId: displayedTerminal.id, key: 'ctrl-c' } : { key: 'ctrl-c' };
}

/**
 * Will the turn be answered by an agent? Routed and fallback sends are; a
 * fallback with a terminal on screen is typed there instead, so it is not.
 * Every other action sends nothing to an agent. The list is positive: a new
 * action type defaults to "expects nothing" (the gate releases early, never
 * holds the microphone).
 */
export function expectsReply(
  action: VoiceRoutedAction | null | undefined,
  displayedTerminal: { id: string | null } | null | undefined,
): boolean {
  if (action === null || action === undefined) return true;
  if (action.type === 'route') return true;
  return action.type === 'fallback' && !displayedTerminal;
}

export async function deliverRoutedTurn(
  text: string,
  action: VoiceRoutedAction | null | undefined,
  deps: RoutedTurnDeps,
): Promise<void> {
  const trimmed = (text || '').trim();
  // A turn that was ONLY an address and an end phrase finalizes to nothing.
  // There is no instruction to deliver and nothing went wrong, so this is
  // silence, not a cancellation -- marking it would make every abandoned press
  // an error, which is the mistake the empty-final report was careful to avoid.
  // It covers the fallback too: an abandoned press must not wake the displayed
  // agent either.
  //
  // `view` IS THE EXCEPTION, and it is not an edge case: "switch to anita
  // send it" is the ORDINARY way to use one. A view action's whole effect is
  // the switch, so an empty payload means "just move", not "never mind" --
  // returning here would make the common case do nothing at all.
  //
  // ASKED, not restated. The capture hook has the same gate upstream, and when
  // this exception lived only here a bare switch phrase never got this far.
  if (!hasDeliverableTurn({ text: trimmed, action: action ?? null, cancelled: null })) return;

  // SINGLE MODE (or routing absent). Not a fallback: nothing was addressed and
  // nothing was unaddressed, because no address was ever being asked for. The
  // view does not move and no cue plays, exactly as before routing existed.
  if (!action) {
    if (!deps.sendToChat(trimmed)) {
      deps.onCancelled(trimmed, 'undeliverable', { workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: '' });
    }
    return;
  }

  switch (action.type) {
    case 'route': {
      // `workspaceId` is guaranteed by validation: a route row without one is
      // refused at save time, so the assertion is a type narrowing and not a
      // hope.
      // "agent anita chat 50" with nothing after it has no message to send: it is
      // a switch to that chat (or the spoken refusal), exactly as "switch to".
      if (!trimmed && action.chatNumber !== undefined) return deliverRoutedTurn('', { ...action, type: 'view' }, deps);
      const routeTarget = { workspaceId: action.workspaceId as string, phrase: action.phrase };
      const chatId = await numberedChatId(trimmed, action, routeTarget, deps);
      if (chatId === null) return;
      return sendToTarget(trimmed, routeTarget, 'sent', deps, chatId);
    }

    case 'fallback': {
      // Nothing matched and the policy is 'current'. Core minted this rather
      // than a bare null precisely so this branch is reachable and separate
      // from the single-mode one above.
      // A terminal on screen takes the turn instead: speaking at a terminal
      // and having it land in a chat is the misroute this branch exists to
      // prevent. An unaddressed utterance is TYPED ONLY, never run: a misheard
      // command must not execute ("run it" presses Enter).
      const displayed = deps.getDisplayedTerminal?.();
      if (displayed) {
        const terminalTarget = { workspaceId: '', phrase: action.phrase };
        if (!deps.terminalInput) {
          deps.onCancelled(trimmed, 'no_host', terminalTarget);
          return;
        }
        if (displayed.id === null) {
          deps.onCancelled(trimmed, 'undeliverable', terminalTarget);
          return;
        }
        let accepted = false;
        try {
          accepted = await deps.terminalInput({ sessionId: displayed.id, text: trimmed });
        } catch {
          accepted = false;
        }
        if (!accepted) {
          deps.onCancelled(trimmed, 'undeliverable', terminalTarget);
          return;
        }
        deps.onDelivered?.(null, 'typed');
        return;
      }
      const target = deps.getFallbackTarget?.();
      if (!target) {
        // No snapshot means no host wired the view in. Refusing is the only
        // honest answer: guessing the main chat here would resurrect exactly
        // the silent misroute the addressed path refuses.
        deps.onCancelled(trimmed, 'no_host', { workspaceId: '', phrase: action.phrase });
        return;
      }
      return sendToTarget(trimmed, target, 'sentFallback', deps);
    }

    case 'view': {
      // SENDS NOTHING. The send that does not happen IS the feature -- this is
      // how the user looks at an agent without addressing it.
      const workspaceId = action.workspaceId as string;
      const viewTarget = { workspaceId, phrase: action.phrase };
      if (!deps.switchView) {
        deps.onCancelled(trimmed, 'no_host', viewTarget);
        return;
      }
      // A payload with nowhere to land cancels BEFORE the switch: moving the
      // view and then stranding the words would be the same silent loss with a
      // scene change on top.
      if (trimmed && !deps.insertAtComposer) {
        deps.onCancelled(trimmed, 'no_host', viewTarget);
        return;
      }
      let chatId = await numberedChatId(trimmed, action, viewTarget, deps);
      if (chatId === null) return;
      if (chatId === undefined && deps.resolveViewChat && !isReservedTarget(workspaceId)) {
        try {
          chatId = await deps.resolveViewChat(workspaceId);
        } catch {
          deps.onCancelled(trimmed, 'undeliverable', viewTarget);
          return;
        }
      }
      if (chatId === undefined) deps.switchView(workspaceId);
      else deps.switchView(workspaceId, chatId);
      // General and Chief share one socket: the words wait until the chat being
      // ENTERED is on screen, or they would land in the composer being left.
      // switchView just ran, so the gate only waits (no second switch).
      if (trimmed && isReservedTarget(workspaceId)
        && !(await reservedOnScreen(trimmed, viewTarget, { ...deps, switchView: undefined }, chatId))) return;
      // The switch comes FIRST so a payload spoken with the phrase lands in the
      // composer of the view being ENTERED, not the one being left. The seam
      // holds a seed for a composer that has not mounted yet, so a true here
      // means the words are safe even though the entering surface renders a
      // tick later. A false means they are GONE -- and a "switched" cue played
      // over lost words is exactly the silent drop of case D (2026-08-27), so
      // it cancels loudly and hands the text back instead.
      if (trimmed && !deps.insertAtComposer!(trimmed)) {
        deps.onCancelled(trimmed, 'undeliverable', viewTarget);
        return;
      }
      deps.onDelivered?.(viewTarget, 'switched');
      return;
    }

    case 'dictate': {
      // The composer FIRST, the clipboard second. That order is the whole
      // safety of this action: a refused clipboard write then costs nothing,
      // because the words are already somewhere the user can reach them.
      if (!deps.insertAtComposer) {
        deps.onCancelled(trimmed, 'no_host', { workspaceId: '', phrase: action.phrase });
        return;
      }
      // For dictate the composer IS the deliverable, so a refusal is the whole
      // action failing -- and the clipboard is not attempted, because its
      // safety argument ("a refused write costs nothing") assumes the words
      // are already in the composer.
      if (!deps.insertAtComposer(trimmed)) {
        deps.onCancelled(trimmed, 'undeliverable', { workspaceId: '', phrase: action.phrase });
        return;
      }
      let outcome: ClipboardOutcome = 'absent';
      try {
        outcome = deps.writeClipboard ? await deps.writeClipboard(trimmed) : 'absent';
      } catch {
        // A feedback path must never throw into the voice path. The insert has
        // already happened, so this is a clipboard that did not take it -- the
        // same thing a refusal is, from the person's point of view.
        outcome = 'refused';
      }
      deps.onClipboard?.(outcome, trimmed);
      // A NULL target: nothing was addressed and no chat received this, so the
      // view must not move. The cue still plays -- an action whose success is
      // "nothing was sent" is otherwise indistinguishable from a dead turn.
      deps.onDelivered?.(null, 'captured');
      return;
    }

    case 'terminal':
    case 'terminalRun':
    case 'terminalStop': {
      // Three actions, one seam, because they are one request shape: text
      // and/or one enumerated key against the server-held voice target. The
      // target lives on the SERVER (the mic-holding phone and the terminal-
      // showing desktop must agree); a terminal displayed on THIS device wins.
      const sessionId = displayedSessionId(deps);
      const terminalTarget = { workspaceId: '', phrase: action.phrase };
      if (!deps.terminalInput) {
        deps.onCancelled(trimmed, 'no_host', terminalTarget);
        return;
      }
      const body =
        action.type === 'terminal' ? { text: trimmed }
          : action.type === 'terminalRun' ? (trimmed ? { text: trimmed, key: 'enter' as const } : { key: 'enter' as const })
            : { key: 'ctrl-c' as const };
      const input = sessionId ? { sessionId, ...body } : body;
      let accepted = false;
      try {
        accepted = await deps.terminalInput(input);
      } catch {
        // Same rule as deliverToAgent: the throw IS the answer, reported
        // through onCancelled, which is louder than an exception the hook has
        // nowhere to surface.
        accepted = false;
      }
      if (!accepted) {
        deps.onCancelled(trimmed, 'undeliverable', terminalTarget);
        return;
      }
      if (action.type === 'terminalRun' && trimmed) deps.echoRunCommand?.(trimmed);
      const kind: DeliveredKind =
        action.type === 'terminal' ? 'typed' : action.type === 'terminalRun' ? 'ran' : 'stopped';
      deps.onDelivered?.(null, kind);
      return;
    }

    case 'terminalRead': {
      // NO onDelivered kind, deliberately: the spoken tail IS the feedback,
      // and a cue would talk over the first words of it. An empty terminal is
      // SAID, never silent -- a read that produces no sound is
      // indistinguishable from a dead turn.
      const readTarget = { workspaceId: '', phrase: action.phrase };
      if (!deps.readTerminal || !deps.speakText) {
        deps.onCancelled(trimmed, 'no_host', readTarget);
        return;
      }
      let tail: string | null = null;
      try {
        tail = await deps.readTerminal(displayedSessionId(deps));
      } catch {
        tail = null;
      }
      if (tail === null) {
        deps.onCancelled(trimmed, 'undeliverable', readTarget);
        return;
      }
      deps.speakText(tail.trim() ? tail : 'The terminal shows nothing.');
      return;
    }

    case 'terminalShow': {
      // The view-action shape for terminals: put the window on screen. A bare
      // phrase just shows; a payload NAMES a terminal and retargets FIRST --
      // and a failed retarget cancels WITHOUT showing, because opening the
      // wrong terminal under a success cue is a misroute with a scene change
      // on top.
      const showTarget = { workspaceId: '', phrase: action.phrase };
      if (!deps.showTerminal || (trimmed && !deps.selectTerminal)) {
        deps.onCancelled(trimmed, 'no_host', showTarget);
        return;
      }
      if (trimmed) {
        const pick = await pickTerminal(trimmed, showTarget, deps.selectTerminal!, deps);
        if (!pick) return;
        deps.showTerminal(pick);
      } else {
        deps.showTerminal();
      }
      deps.onDelivered?.(null, 'terminalShown');
      return;
    }

    case 'stopAll': {
      // Payload ignored on purpose: "stop", "stop everything", "stop right
      // now" all mean the one thing, and parsing WHICH thing to stop would be
      // a grammar this table deliberately does not have. The 'stopped' cue
      // ("Interrupted.") is the confirmation.
      if (!deps.stopEverything) {
        deps.onCancelled(trimmed, 'no_host', { workspaceId: '', phrase: action.phrase });
        return;
      }
      deps.stopEverything();
      deps.onDelivered?.(null, 'stopped');
      return;
    }

    case 'terminalSelect': {
      // The payload IS the name; core already refused an empty one
      // (empty_payload), so trimmed is non-empty here. False covers unknown
      // AND ambiguous -- either way nothing was set, and guessing between two
      // terminals is exactly the misroute this action exists to avoid.
      const selectTarget = { workspaceId: '', phrase: action.phrase };
      if (!deps.selectTerminal) {
        deps.onCancelled(trimmed, 'no_host', selectTarget);
        return;
      }
      // The pick is SHOWN too: pointing the voice target at a terminal that is
      // not on screen would leave the user typing at something unseen.
      if (!deps.showTerminal) {
        deps.onCancelled(trimmed, 'no_host', selectTarget);
        return;
      }
      const pick = await pickTerminal(trimmed, selectTarget, deps.selectTerminal, deps);
      if (!pick) return;
      deps.showTerminal(pick);
      deps.onDelivered?.(null, 'terminalSwitched');
      return;
    }

    case 'bind': {
      // Re-point a wake word (docs/plans/2026-10-25-rebindable-wake-words.md).
      // SENDS NOTHING to any agent. Like terminalRead it has NO onDelivered
      // kind: the spoken confirmation IS the feedback, and there is no cue
      // stage for it (cue stages are rendered server-side per stage).
      const bindTarget = { workspaceId: '', phrase: action.phrase };
      if (!deps.rebindWakeWord || !deps.speakText || !deps.wakeBind) {
        deps.onCancelled(trimmed, 'no_host', bindTarget);
        return;
      }
      const refuse = (spokenLine: string, shown: string) => {
        deps.speakText!(spokenLine);
        deps.onCancelled(trimmed, 'bind_refused', bindTarget, shown);
      };
      const { catalog, words, agents } = deps.wakeBind;
      if (!catalog) {
        refuse(BIND_NO_CATALOG_LINE, BIND_NO_CATALOG_LINE);
        return;
      }
      const parsed = parseBindPayload(trimmed, { catalog, words, agents });
      if ('error' in parsed) {
        const line = BIND_PARSE_ERROR_LINES[parsed.error];
        refuse(line, line);
        return;
      }
      try {
        await deps.rebindWakeWord(parsed.head, parsed.role);
      } catch (err) {
        // The server's reason is SHOWN, never spoken: it names the word's id,
        // and saying a wake phrase aloud wakes the app.
        const reason = err instanceof Error ? err.message : String(err);
        refuse(BIND_REFUSED_LINE, `The wake word was not changed: ${reason}`);
        return;
      }
      deps.speakText(bindConfirmation(parsed.role, agents));
      return;
    }

    default: {
      // Exhaustiveness: a ninth action type cannot compile without a branch
      // here, so an action with no implementation is a build error rather than
      // something discovered when nothing happens at speak time.
      const never: never = action.type;
      throw new Error(`unhandled voice action type: ${String(never)}`);
    }
  }
}
