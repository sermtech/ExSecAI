import { useEffect, useMemo } from 'react';
import { useWorkspaceAgentSocket } from '../../hooks/useWorkspaceAgentSocket';
import type { RosterTarget } from '../../lib/roster-target';

/**
 * Holds the workspace-agent sockets a spoken turn can be delivered to.
 *
 * SELECTED PLUS SETTLING, not one socket per rostered agent. Each socket is
 * BOUND to one chat (2026-10-15): the chat on screen for the displayed agent,
 * the resolved default chat for any other, so a spoken turn never lands in a
 * chat the server picked. Subscribing
 * server-side calls `getOrCreateAgent`, which builds a live backend entry for
 * that workspace -- so a socket per roster entry would warm N agent sessions on
 * every page load whether or not anyone ever speaks to them.
 *
 * The settling half is correctness, not thrift: a view that moves away
 * mid-answer must not close the socket carrying the reply the user asked for,
 * and that reply's AUDIO is what holds the wake detector disarmed. Closing it
 * early drops the answer AND re-arms the detector into the app's own voice.
 *
 * STATED COST, and it is real: an agent with no open socket has no live badge,
 * so its activity between sockets is invisible until one reopens. Voice is the
 * only thing that starts a background agent turn and voice moves the view to
 * that agent, so the window is narrow -- but it exists.
 *
 * Each socket is its OWN `useWorkspaceAgentSocket` instance, never the mission
 * page's provider. `onTurnEndRef` / `onAgentEndRef` are single mutable ref slots
 * per socket, so sharing one would let a second `useChatTts` silently steal the
 * first's subscription. Two sockets to one workspace is legal -- the manager
 * keeps a Set of subscribers per workspace.
 */

/** How long to wait for a cold socket to connect before giving up on a turn. */
export const CONNECT_TIMEOUT_MS = 5000;
/** Poll interval while waiting for the connection. */
export const CONNECT_POLL_MS = 100;

interface RosterAgentSocketProps {
  workspaceId: string;
  /** The chat this socket is bound to -- the one a spoken turn reaches. */
  chatId: string;
  /**
   * Whether this socket speaks for its workspace's unread badge. One workspace
   * can hold two sockets (the chat on screen, and another chat still finishing
   * a reply); two transcripts reporting into ONE badge would read each other's
   * lengths as growth, so the host names exactly one.
   */
  reportsCount: boolean;
  /** Every callback names the socket's target (workspace AND chat). */
  onReady: (target: RosterTarget, api: RosterAgentApi | null) => void;
  onBusyChange: (target: RosterTarget, busy: boolean) => void;
  /** The transcript length, for the switcher's unread badge: growth while the
   *  view is elsewhere is what "unread" means. */
  onMessagesChange: (target: RosterTarget, count: number) => void;
  /** The words a rewind on THIS socket took back (a voice Undo): this socket
   *  has no composer, so the host hands them to the one on screen. */
  onRewound: (target: RosterTarget, prompt: string) => void;
}

export interface RosterAgentApi {
  /** False when the frame was not written (socket not OPEN). */
  sendPrompt: (text: string, images?: undefined, opts?: undefined, meta?: { phoenix?: boolean; messageId?: string }) => boolean;
  /** Interrupt this agent's running generation -- the universal stop's seam. */
  abort: () => void;
  /** Remove one message and everything after it (a voice send's Undo). The
   *  server stops a running turn first and answers with the rewound words. */
  rewindToMessage: (messageId: string) => void;
  isConnected: boolean;
}

/**
 * ONE socket. A component rather than a loop body because `useWorkspaceAgentSocket`
 * is a hook: the number of sockets changes at run time, and hooks cannot be
 * called in a loop whose length varies. Mounting one component per held id is
 * the standard way out and keeps each socket's lifecycle tied to a key.
 */
export default function RosterAgentSocket({
  workspaceId,
  chatId,
  reportsCount,
  onReady,
  onBusyChange,
  onMessagesChange,
  onRewound,
}: RosterAgentSocketProps) {
  // Destructured: the socket carries a ref (onRewoundPromptRef), and reading
  // the rest off the same object would read as ref access during render.
  const {
    sendPrompt, abort, rewindToMessage, isConnected, agentPhase, isStreaming, messages, onRewoundPromptRef,
  } = useWorkspaceAgentSocket(workspaceId, { chatId });
  const target = useMemo<RosterTarget>(() => ({ workspaceId, chatId }), [workspaceId, chatId]);

  useEffect(() => {
    onReady(target, { sendPrompt, abort, rewindToMessage, isConnected });
    return () => onReady(target, null);
  }, [target, sendPrompt, abort, rewindToMessage, isConnected, onReady]);

  // Only a voice Undo rewinds through this socket, so its answer's words are
  // that Undo's: handed up for the composer of the chat on screen.
  useEffect(() => {
    onRewoundPromptRef.current = (prompt: string) => onRewound(target, prompt);
    return () => { onRewoundPromptRef.current = null; };
  }, [onRewoundPromptRef, onRewound, target]);

  // `agentPhase` idling is what ends "settling" and lets the host close this
  // socket. Reported up rather than read down so the host owns the whole rule.
  const busy = agentPhase !== 'idle' || isStreaming;
  useEffect(() => {
    onBusyChange(target, busy);
    return () => onBusyChange(target, false);
  }, [target, busy, onBusyChange]);

  // The count describes the TRANSCRIPT, not this socket's liveness, so there
  // is no cleanup-to-zero -- and ZERO IS NEVER REPORTED at all: a fresh socket
  // holds [] until `agent_history` lands, so an honest 0 here would make the
  // recovery that follows read as growth, i.e. a phantom unread badge on every
  // reopen. The cost is that a genuinely emptied transcript keeps its old
  // count until it grows past it, which can only ever suppress a badge.
  const messageCount = messages.length;
  useEffect(() => {
    if (reportsCount && messageCount > 0) onMessagesChange(target, messageCount);
  }, [target, reportsCount, messageCount, onMessagesChange]);

  return null;
}
