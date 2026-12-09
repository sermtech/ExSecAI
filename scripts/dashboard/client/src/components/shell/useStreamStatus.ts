import { useEffect, useState } from 'react';
import { useStreamHubClient } from '../../contexts/stream-hub-context-value';

/** How long a drop may last before the island stops saying "Reconnecting". */
export const STREAM_GRACE_MS = 10_000;

export type StreamStatus = 'live' | 'reconnecting' | 'disconnected';

/**
 * The state of the app's ONE live-update connection (`/api/stream`), for the
 * status island (calm fixes, 2026-10-27, SHELL-07). The island's "Live" used to
 * follow the SCHEDULER, so with the stream answering 503 it still said "Live"
 * while no update could arrive.
 *
 * EventSource retries by itself, and the client exposes only connected or not,
 * so a drop reads "reconnecting" for a grace period and "disconnected" after it
 * -- which also covers a stream that never connected, and an EventSource the
 * browser gave up on (it does not retry a non-200 answer).
 */
export function useStreamStatus(): StreamStatus {
  const client = useStreamHubClient();
  const [connected, setConnected] = useState(() => client.isConnected());
  // Bumped on every drop, so the grace timer below restarts per drop.
  const [dropId, setDropId] = useState(0);
  const [graceOver, setGraceOver] = useState(false);

  useEffect(() => client.onStatusChange((next) => {
    setConnected(next);
    setGraceOver(false);
    if (!next) setDropId((n) => n + 1);
  }), [client]);

  useEffect(() => {
    if (connected) return;
    const t = setTimeout(() => setGraceOver(true), STREAM_GRACE_MS);
    return () => clearTimeout(t);
  }, [connected, dropId]);

  if (connected) return 'live';
  return graceOver ? 'disconnected' : 'reconnecting';
}
