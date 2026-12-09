/**
 * The live terminal list: ONE `/ws/terminal` `subscribe-sessions` socket for the
 * whole page, however many terminal surfaces are mounted (chat panel, Workspace
 * page, IDE). A module store (the `terminalVoiceTarget` pattern) rather than a
 * socket per hook: each extra socket is one more connection to the same
 * broadcast, and the voice-target badge store needs exactly one feed.
 *
 * Opened by the first `useTerminalFeed` and closed with the last. ChatPanel is
 * never unmounted and holds one, so in the app it stays open for the page's life.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { listTerminalSessions, type TerminalRow } from '../../lib/api/terminal';
import { publishTerminalVoiceTarget, publishLastViewedTerminal } from '../../lib/terminalVoiceTarget';

let rows: TerminalRow[] | null = null;
let holders = 0;
let generation = 0;
let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let backoff = 1000;
const listeners = new Set<() => void>();

function publish(next: TerminalRow[] | null): void {
  rows = next;
  for (const fn of listeners) fn();
}

function connect(gen: number): void {
  if (gen !== generation) return;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${window.location.host}/ws/terminal`);
  socket = ws;

  ws.onopen = () => {
    backoff = 1000;
    ws.send(JSON.stringify({ type: 'subscribe-sessions' }));
  };

  ws.onmessage = (event: MessageEvent) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(event.data as string); } catch { return; }
    if (msg.type !== 'sessions-updated' || !Array.isArray(msg.sessions)) return;
    publish(msg.sessions as TerminalRow[]);
    // Only a message that CARRIES the field speaks for the voice target: the
    // subscribe reply has historically omitted it, and reading that absence as
    // "nobody" would clear a badge the server still holds.
    if ('voiceTargetSessionId' in msg) {
      publishTerminalVoiceTarget((msg.voiceTargetSessionId as string | null) ?? null);
    }
    // The same rule for the last-viewed terminal.
    if ('lastViewedSessionId' in msg) {
      publishLastViewedTerminal((msg.lastViewedSessionId as string | null) ?? null);
    }
  };

  ws.onclose = () => {
    if (socket === ws) socket = null;
    if (gen !== generation) return;
    const delay = backoff;
    backoff = Math.min(backoff * 2, 10000);
    retryTimer = setTimeout(() => connect(gen), delay);
  };

  ws.onerror = () => { /* onclose follows */ };
}

function acquire(): void {
  holders += 1;
  if (holders > 1) return;
  generation += 1;
  const gen = generation;
  // Seed the voice-target badge and the last-viewed terminal before the first broadcast names them.
  listTerminalSessions()
    .then(({ voiceTargetSessionId, lastViewedSessionId }) => {
      if (gen !== generation) return;
      publishTerminalVoiceTarget(voiceTargetSessionId ?? null);
      publishLastViewedTerminal(lastViewedSessionId ?? null);
    })
    .catch((err: unknown) => console.error('[TerminalFeed] could not read the voice target', err));
  connect(gen);
}

function release(): void {
  holders -= 1;
  if (holders > 0) return;
  generation += 1;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  backoff = 1000;
  const ws = socket;
  socket = null;
  if (ws) ws.close();
  publish(null);
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const getRows = () => rows;

/**
 * Every terminal the server lists (all projects), live; null until the socket's
 * first `sessions-updated` arrives. Callers filter to their project.
 */
export function useTerminalFeed(): TerminalRow[] | null {
  useEffect(() => {
    acquire();
    return release;
  }, []);
  return useSyncExternalStore(subscribe, getRows);
}
