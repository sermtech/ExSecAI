/**
 * "This tab started the turn now running in this chat"
 * (docs/plans/2026-10-27-tts-per-device-spec.md D1): a browser tab reads a reply
 * aloud only for a turn IT started -- typed, dictated, or a wake-word turn it
 * heard -- never one from another device, Telegram, a schedule, desk dictation
 * or an agent's own `chat_control`. Both chat sockets hold one of these
 * (`useChatSocket`, `useWorkspaceAgentSocket`) and hand it to `useChatTts`
 * through `ChatTtsSocket`.
 *
 * - `begin()` is called by the socket's prompt send, BEFORE the prompt frame
 *   leaves. It runs `onOwnTurnStartRef` synchronously -- where useChatTts sends
 *   `tts_auto { live: true }` on the same socket, so the server's reply speaker
 *   is live before the first `text_delta` (one socket's frames arrive in order).
 * - `share()`, once the frame was taken, tells every other socket of THIS TAB on
 *   the same chat (never before: a refused send must not mark them). A spoken
 *   turn routed to an agent rides the voice roster's own socket
 *   (`RosterAgentSocket`), while the surface that displays that chat -- the one
 *   with the `useChatTts` -- holds a different socket. That sibling's opt-in is
 *   on another connection, so its ordering against the prompt is not guaranteed;
 *   the model's first token is what it races, and it has always won so far.
 * - `end()` is called by each socket for ITSELF at agent_end (after
 *   `onAgentEndRef`, so 'final' mode still sees an own turn), turn_stopped, a
 *   stop, an error, or a turn-over snapshot. Each socket ends its own flag: a
 *   shared one would be cleared by whichever socket heard agent_end first.
 * - Moving to another chat (a new key) ends it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export interface OwnTurn {
  /** Reactive: an own turn is running in this socket's chat. */
  ownTurn: boolean;
  /** The same, read at once -- true inside onTurnEndRef / onAgentEndRef of an own turn. */
  isOwnTurn: () => boolean;
  /** Runs synchronously when an own turn starts on this socket's chat. One slot. */
  onOwnTurnStartRef: React.MutableRefObject<(() => void) | null>;
  /** This socket is about to send a prompt. Call BEFORE the frame is sent. */
  begin: () => void;
  /** The frame was taken: mark this tab's other sockets on the same chat too. */
  share: () => void;
  /** This socket's own turn is over (or never started). */
  end: () => void;
}

/** The identity of a chat across both sockets; null while a socket has no chat. */
export function ownTurnKey(workspaceId: string | null, chatId: string | null): string | null {
  if (!chatId) return null;
  return workspaceId ? `ws:${workspaceId}/${chatId}` : `main/${chatId}`;
}

/** Every socket of this tab, by the chat it shows. Module state = per tab. */
const sockets = new Map<string, Set<() => void>>();

/** The key a socket with no chat yet marks under; it never matches a real chat. */
const NO_CHAT = '';

export function useOwnTurn(key: string | null): OwnTurn {
  const ownRef = useRef(false);
  const onOwnTurnStartRef = useRef<(() => void) | null>(null);
  // WHICH chat the own turn belongs to, so a move to another chat ends it with
  // no effect-time setState: the "adjust state when a prop changes" pattern.
  const [ownFor, setOwnFor] = useState<string | null>(null);
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setOwnFor(null);
  }
  const ownTurn = ownFor !== null && ownFor === (key ?? NO_CHAT);

  const keyRef = useRef(key);
  const mark = useCallback(() => {
    ownRef.current = true;
    setOwnFor(keyRef.current ?? NO_CHAT);
    // Every prompt, not only the first of a turn: a second prompt sent while the
    // first runs must also find the socket opted in.
    onOwnTurnStartRef.current?.();
  }, []);

  const end = useCallback(() => {
    ownRef.current = false;
    setOwnFor(null);
  }, []);

  useEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      ownRef.current = false;
    }
    if (!key) return undefined;
    let set = sockets.get(key);
    if (!set) { set = new Set(); sockets.set(key, set); }
    set.add(mark);
    return () => {
      set.delete(mark);
      if (set.size === 0) sockets.delete(key);
    };
  }, [key, mark]);

  const share = useCallback(() => {
    const k = keyRef.current;
    if (!k) return;
    for (const other of sockets.get(k) ?? []) {
      if (other !== mark) other();
    }
  }, [mark]);

  const isOwnTurn = useCallback(() => ownRef.current, []);

  return { ownTurn, isOwnTurn, onOwnTurnStartRef, begin: mark, share, end };
}
