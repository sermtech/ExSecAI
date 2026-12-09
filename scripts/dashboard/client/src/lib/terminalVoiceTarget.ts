/**
 * Which terminal voice input addresses -- the CLIENT's read-only view of the
 * server-held target (terminal-session-manager.js `voiceTargetSessionId`).
 *
 * A module-level store (the `micLiveness` pattern) rather than component
 * state, because the surfaces that show it do not share a tree: the chat
 * panel, the Workspace page and the IDE all render project terminals with a
 * badge from this one value. The FEED is the one `/ws/terminal` subscription in
 * `components/terminals/terminal-feed.ts` -- held open by ChatPanel, which is
 * never unmounted -- so no second socket exists; this file only holds the latest
 * answer.
 *
 * WRITES go to the server (`putTerminalVoiceTarget`), never to this store:
 * the broadcast is the one source of truth, so a click that failed server-side
 * cannot leave a badge claiming a target the server does not hold.
 */
import { useSyncExternalStore } from 'react';

let current: string | null = null;
const listeners = new Set<() => void>();

/** Called by the session-list feed (REST fetch and every WS broadcast). */
export function publishTerminalVoiceTarget(sessionId: string | null): void {
  if (current === sessionId) return;
  current = sessionId;
  for (const fn of listeners) fn();
}

export function getTerminalVoiceTarget(): string | null {
  return current;
}

/**
 * The terminal VIEWED last, server-held and global (terminal-session-manager.js
 * `getLastViewed`): "show terminal" opens it, on any device. Published by the same
 * feed as the voice target; written only through `putTerminalLastViewed`.
 */
let lastViewed: string | null = null;

export function publishLastViewedTerminal(sessionId: string | null): void {
  lastViewed = sessionId;
}

export function getLastViewedTerminal(): string | null {
  return lastViewed;
}

/**
 * The terminal ON SCREEN in the chat panel: the focused tab's, with its project.
 * `{ id: null }` is a focused terminal tab with no terminal in it yet; null is
 * no terminal focused (panel closed, or a chat tab in front). Published by
 * ChatPanel only; read at delivery time by Layout, so an unaddressed utterance
 * types into the terminal the owner is looking at. Not a hook: nothing renders it.
 */
let displayed: { id: string | null; projectId: string } | null = null;

export function publishDisplayedTerminal(t: { id: string | null; projectId: string } | null): void {
  displayed = t;
}

export function getDisplayedTerminal(): { id: string | null; projectId: string } | null {
  return displayed;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The server session id voice currently addresses, or null for nobody. */
export function useTerminalVoiceTarget(): string | null {
  return useSyncExternalStore(subscribe, getTerminalVoiceTarget);
}
