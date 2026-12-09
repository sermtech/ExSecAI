import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import RosterAgentSocket, {
  type RosterAgentApi,
  CONNECT_TIMEOUT_MS,
  CONNECT_POLL_MS,
} from '../components/voice/RosterAgentSocket';
import type { VoiceRoutingAgent } from '../lib/voiceDefaults';
import { rosterTargetKey, type RosterTarget } from '../lib/roster-target';
import { resolveWorkspaceChat } from '../lib/workspace-chat';
import { isReservedTarget } from '../lib/voiceRouting';
import { newMessageId } from './useWorkspaceAgentSocket';

export type { RosterTarget };

/** One voice send as Undo names it: the chat it went to and the message it became. */
export interface RosterSend extends RosterTarget {
  messageId: string;
}

const NO_OPEN_CHATS: readonly RosterTarget[] = [];

export interface UseRosterChatHostResult {
  /** Deliver a spoken turn. Resolves false when it could not be delivered. */
  /** `chatId` = a chat named by voice ("chat N"); absent = the picker rule. */
  deliverToAgent: (workspaceId: string, text: string, chatId?: string) => Promise<boolean>;
  /**
   * The last spoken turn delivered to this workspace: its chat and message.
   * Read right after a delivery resolves true, it names THAT turn -- what the
   * window opens and what Undo rewinds. Null before any send.
   */
  sentTo: (workspaceId: string) => RosterSend | null;
  /**
   * Undo a voice send: rewind that message in that chat through the chat's
   * held socket (the server stops a running turn first; the words come back
   * through `onRewound`). False -- nothing sent -- when the socket is gone.
   */
  undoSend: (sent: RosterSend) => boolean;
  /**
   * Interrupt one agent's running generation, when its socket is held.
   * Returns false for a cold or unrostered agent -- an agent this client is
   * not connected to cannot be streaming INTO this client, and opening a
   * socket just to abort would warm an agent the stop meant to quiet.
   */
  abortAgent: (workspaceId: string) => boolean;
  /** The workspace ids with at least one socket open right now. */
  heldIds: string[];
  /** Rendered by the caller; mounts one socket per held id. */
  sockets: React.ReactNode;
}

/**
 * What the host reports upward, for the switcher badges and the replyFinished
 * cue. Read through a latest-value ref, so callers may pass fresh closures per
 * render without churning the socket components.
 */
export interface RosterChatHostObserver {
  /** A held socket's turn-in-flight state changed. Feeds the working badge. */
  onBusyChange?: (workspaceId: string, busy: boolean) => void;
  /** A held socket's transcript length. Feeds the unread badge. */
  onMessageCount?: (workspaceId: string, count: number) => void;
  /**
   * A held socket finished its turn -- the busy -> idle EDGE, once per finished
   * answer. The replyFinished cue hangs here. Caveat, stated: a socket torn
   * down mid-turn (the roster edited under it) reports its cleanup as settling,
   * so the cue can be premature in that one case; it is never lost.
   */
  onAgentSettled?: (workspaceId: string) => void;
  /** A rewind on a held socket (a voice Undo) answered with the words it took back. */
  onRewound?: (target: RosterTarget, prompt: string) => void;
}

/**
 * @param agents  the roster, used to refuse an id that is not rostered
 * @param displayed  the agent chat the chat window is showing, or null
 * @param openChats  every agent chat open in a chat-panel tab
 */
export function useRosterChatHost(
  agents: readonly VoiceRoutingAgent[],
  displayed: RosterTarget | null,
  observer?: RosterChatHostObserver,
  openChats: readonly RosterTarget[] = NO_OPEN_CHATS,
): UseRosterChatHostResult {
  // Every map below is keyed by `rosterTargetKey`: one socket per CHAT, since
  // every workspace-agent socket is bound to one (2026-10-15).
  const apisRef = useRef(new Map<string, RosterAgentApi>());
  const [busyTargets, setBusyTargets] = useState<ReadonlyMap<string, RosterTarget>>(new Map());
  // Latest-value mirror, so the handlers below stay referentially stable while
  // the caller's closures stay fresh (they read render-scoped state like the
  // displayed view).
  const observerRef = useRef(observer);
  useEffect(() => { observerRef.current = observer; });
  // Busy per socket, tracked OUTSIDE the state map so the settled edge can be
  // detected without a side effect inside a setState updater.
  const busyByKeyRef = useRef(new Map<string, boolean>());
  // The chat a delivery is warming a socket for. Held in state (not a ref)
  // because it has to cause a render -- that render is what mounts the socket.
  const [pending, setPending] = useState<RosterTarget | null>(null);
  // The chat each workspace was last delivered to: while that workspace is not
  // displayed, its socket is the one that speaks for the unread badge.
  const [delivered, setDelivered] = useState<ReadonlyMap<string, RosterTarget>>(new Map());
  // The last voice send per workspace, for the window move and Undo. A ref:
  // it is read synchronously right after a delivery resolves, never rendered.
  const sentRef = useRef(new Map<string, RosterSend>());

  // The main-chat sentinel is a roster ENTRY but not a deliverable id: no
  // workspace agent exists behind it (its turns ride the always-mounted chat
  // socket), so a socket opened to it would subscribe to a workspace the
  // manager cannot create. Excluding it here makes both guarantees at once:
  // never held, and deliverToAgent refuses it.
  const rosterIds = useMemo(
    () => new Set(agents.map((a) => a.workspaceId).filter((id) => !isReservedTarget(id))),
    [agents],
  );

  const held = useMemo(() => {
    const byKey = new Map<string, RosterTarget>();
    // Only rostered agents. A target left over from a deleted roster entry
    // would hold a socket -- and a warm server session -- that nothing can reach.
    const add = (t: RosterTarget | null | undefined) => {
      if (t && rosterIds.has(t.workspaceId)) byKey.set(rosterTargetKey(t), t);
    };
    add(displayed);
    for (const t of busyTargets.values()) add(t);
    add(pending);
    return [...byKey.values()];
  }, [displayed, busyTargets, pending, rosterIds]);

  const heldIds = useMemo(() => [...new Set(held.map((t) => t.workspaceId))], [held]);

  const handleReady = useCallback((target: RosterTarget, api: RosterAgentApi | null) => {
    const key = rosterTargetKey(target);
    if (api) apisRef.current.set(key, api);
    else apisRef.current.delete(key);
  }, []);

  const handleBusyChange = useCallback((target: RosterTarget, busy: boolean) => {
    const key = rosterTargetKey(target);
    /** Is any held chat of this workspace mid-turn? */
    const workspaceBusy = () => {
      for (const [k, b] of busyByKeyRef.current) {
        if (b && k.startsWith(target.workspaceId + '/')) return true;
      }
      return false;
    };
    // The observer speaks per WORKSPACE (the switcher's badges and the
    // replyFinished cue name an agent, not a chat), so its edges are the
    // workspace's: busy while any of its chats is, settled when the last one is.
    const was = workspaceBusy();
    busyByKeyRef.current.set(key, busy);
    const now = workspaceBusy();
    if (was !== now) {
      observerRef.current?.onBusyChange?.(target.workspaceId, now);
      // The EDGE, not the state: the replyFinished cue must fire once per
      // finished answer, not once per render that happens to be idle.
      if (was && !now) observerRef.current?.onAgentSettled?.(target.workspaceId);
    }
    setBusyTargets((prev) => {
      if (prev.has(key) === busy) return prev;
      const next = new Map(prev);
      if (busy) next.set(key, target);
      else next.delete(key);
      return next;
    });
  }, []);

  const handleMessagesChange = useCallback((target: RosterTarget, count: number) => {
    observerRef.current?.onMessageCount?.(target.workspaceId, count);
  }, []);

  const handleRewound = useCallback((target: RosterTarget, prompt: string) => {
    observerRef.current?.onRewound?.(target, prompt);
  }, []);

  const deliverToAgent = useCallback(async (workspaceId: string, text: string, namedChatId?: string): Promise<boolean> => {
    // Not rostered: refuse immediately rather than opening a socket to it. This
    // is the only place that can tell "the roster changed under the turn" from
    // "the socket is cold".
    if (!rosterIds.has(workspaceId)) return false;

    // WHICH CHAT (lib/workspace-chat#pickWorkspaceChat, the rule ChatPanel
    // opens by): the one on screen when this workspace is displayed; else an
    // OPEN tab of it; else its default chat -- resolved BEFORE the socket
    // opens, because a socket is bound to a named chat and the server never
    // picks one.
    let chatId: string;
    try {
      // A chat NAMED by voice ("chat N", already resolved) skips the rule.
      chatId = namedChatId ?? await resolveWorkspaceChat(workspaceId, { displayed, openChats });
    } catch (err) {
      console.error(`[RosterChatHost] no chat to deliver to in ${workspaceId}:`, err);
      return false;
    }
    const target: RosterTarget = { workspaceId, chatId };
    const key = rosterTargetKey(target);

    // Warm the socket if it is not already held. Delivering to a cold agent
    // costs one WS connect; the alternative -- holding every roster socket open
    // -- costs a live agent session per workspace on every page load.
    setPending(target);
    setDelivered((prev) => {
      const was = prev.get(workspaceId);
      if (was && rosterTargetKey(was) === key) return prev;
      return new Map(prev).set(workspaceId, target);
    });
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    try {
      for (;;) {
        const api = apisRef.current.get(key);
        if (api?.isConnected) {
          // The voice flag rides EVERY routed turn: it is what makes the server
          // inject the write-confirmation contract, and this agent has a working
          // directory and write powers. False = the frame was not written.
          // The message id is minted here so Undo can name the message.
          const messageId = newMessageId();
          const sent = api.sendPrompt(text, undefined, undefined, { phoenix: true, messageId });
          if (sent) sentRef.current.set(workspaceId, { workspaceId, chatId, messageId });
          return sent;
        }
        if (Date.now() >= deadline) return false;
        await new Promise((r) => setTimeout(r, CONNECT_POLL_MS));
      }
    } finally {
      // Released either way. On success the socket is kept alive by
      // `busyTargets` as the turn runs; on failure there is nothing to keep.
      setPending((current) => (current && rosterTargetKey(current) === key ? null : current));
    }
  }, [rosterIds, displayed, openChats]);

  const sentTo = useCallback((workspaceId: string) => sentRef.current.get(workspaceId) ?? null, []);

  const undoSend = useCallback((sent: RosterSend): boolean => {
    const api = apisRef.current.get(rosterTargetKey(sent));
    if (!api?.isConnected) return false;
    api.rewindToMessage(sent.messageId);
    return true;
  }, []);

  const abortAgent = useCallback((workspaceId: string): boolean => {
    // Every connected chat of the agent: the stop names an agent, not a chat.
    let aborted = false;
    for (const [key, api] of apisRef.current) {
      if (!key.startsWith(workspaceId + '/') || !api.isConnected) continue;
      api.abort();
      aborted = true;
    }
    return aborted;
  }, []);

  const sockets = useMemo(() => held.map((t) => {
    const key = rosterTargetKey(t);
    // The socket that speaks for its workspace's unread badge: the displayed
    // chat while displayed, else the chat last delivered to.
    const source = displayed && displayed.workspaceId === t.workspaceId ? displayed : delivered.get(t.workspaceId);
    return (
      <RosterAgentSocket
        key={key}
        workspaceId={t.workspaceId}
        chatId={t.chatId}
        reportsCount={!!source && rosterTargetKey(source) === key}
        onReady={handleReady}
        onBusyChange={handleBusyChange}
        onMessagesChange={handleMessagesChange}
        onRewound={handleRewound}
      />
    );
  }), [held, displayed, delivered, handleReady, handleBusyChange, handleMessagesChange, handleRewound]);

  return { deliverToAgent, sentTo, undoSend, abortAgent, heldIds, sockets };
}
