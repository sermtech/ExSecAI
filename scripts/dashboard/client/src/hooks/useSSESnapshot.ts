import { useEffect, useRef, useState } from 'react';
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useStreamHubClient } from '../contexts/stream-hub-context-value';

/**
 * Snapshot subscription over the app's ONE multiplexed SSE connection.
 *
 * Takes a TOPIC (see lib/stream-topics.ts), not a URL. It used to construct its
 * own EventSource per call site, which is how the app came to hold six at once
 * -- the browser's entire per-origin HTTP/1.1 budget -- so every later request
 * queued, including a route's lazy chunk. The provider
 * (contexts/StreamHubProvider.tsx) owns the connection; two components on the
 * same topic now share one subscription by construction.
 *
 * Tab-visibility pausing lives in the provider, so there is no per-hook option.
 */
export function useSSESnapshot<T>(
  topic: string | null,
): { data: T | undefined; connected: boolean; lastUpdate: number } {
  const client = useStreamHubClient();
  const [data, setData] = useState<T | undefined>(undefined);
  const [connected, setConnected] = useState(() => client.isConnected());
  const [lastUpdate, setLastUpdate] = useState(0);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!topic) {
      setData(undefined);
      return;
    }
    return client.subscribe(topic, (snapshot) => {
      setData(snapshot as T);
      setLastUpdate(Date.now());
    });
  }, [client, topic]);

  useEffect(() => {
    setConnected(client.isConnected());
    return client.onStatusChange(setConnected);
  }, [client]);
  /* eslint-enable react-hooks/set-state-in-effect */

  return { data, connected, lastUpdate };
}

/**
 * Subscribe to a snapshot topic and mirror every snapshot into the given React
 * Query cache key. Returns the connection status so callers can surface a
 * live/stale indicator. Use this when the caller needs extra query options
 * (placeholderData, custom queryFn side-effects) that useSSEBackedQuery hides.
 */
export function useSSESnapshotToCache<T>(
  queryKey: QueryKey,
  topic: string | null,
  onSnapshot?: (data: T) => void,
): { connected: boolean; lastUpdate: number } {
  const qc = useQueryClient();
  const { data: sseData, connected, lastUpdate } = useSSESnapshot<T>(topic);

  // Capture onSnapshot in a ref so the sync effect below does not need to
  // rerun when callers pass a fresh closure each render.
  const onSnapshotRef = useRef(onSnapshot);
  useEffect(() => {
    onSnapshotRef.current = onSnapshot;
  }, [onSnapshot]);

  // Callers pass fresh array literals as queryKey each render, so keeping it
  // in the effect deps re-fires setQueryData every render and infinite-loops
  // any consuming useQuery (see git blame on this line for full repro).
  // Updated in an effect (refs are not written during render), declared before
  // the sync effect so that effect reads this render's key.
  const queryKeyRef = useRef(queryKey);
  useEffect(() => {
    queryKeyRef.current = queryKey;
  }, [queryKey]);

  useEffect(() => {
    if (sseData === undefined) return;
    qc.setQueryData(queryKeyRef.current, sseData);
    onSnapshotRef.current?.(sseData);
  }, [sseData, qc]);

  return { connected, lastUpdate };
}

export type SSEBackedQueryResult<T> = UseQueryResult<T> & {
  sseConnected: boolean;
  sseLastUpdate: number; // epoch ms; 0 if never
};

export function useSSEBackedQuery<T>(opts: {
  queryKey: QueryKey;
  queryFn: () => Promise<T>;
  topic: string | null;
  enabled?: boolean;
  refetchIntervalMs?: number;
  onSnapshot?: (data: T) => void;
}): SSEBackedQueryResult<T> {
  const {
    queryKey,
    queryFn,
    topic,
    enabled = true,
    refetchIntervalMs = 60000,
    onSnapshot,
  } = opts;
  const { connected, lastUpdate } = useSSESnapshotToCache<T>(
    queryKey,
    enabled ? topic : null,
    onSnapshot,
  );
  const query = useQuery<T>({
    queryKey,
    queryFn,
    enabled,
    refetchInterval: refetchIntervalMs,
  });
  return Object.assign(query, {
    sseConnected: connected,
    sseLastUpdate: lastUpdate,
  });
}
