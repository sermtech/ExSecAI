import { useState, useEffect, useRef, useCallback } from 'react';

/**
 * Generic Server-Sent Events hook.
 * Connects to `url` (or disconnects when null), parses each SSE message
 * with `parse`, and accumulates items up to `maxItems`.
 *
 * `parse` is captured by ref -- callers do not need to memoize it.
 */
export function useSSEStream<T>(
  url: string | null,
  parse: (data: string) => T | null,
  options?: { maxItems?: number },
): { items: T[]; connected: boolean; clear: () => void } {
  const maxItems = options?.maxItems ?? 0;
  const [items, setItems] = useState<T[]>([]);
  const [connected, setConnected] = useState(false);
  const esRef = useRef<EventSource | null>(null);
  const parseRef = useRef(parse);
  useEffect(() => {
    parseRef.current = parse;
  }, [parse]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!url) {
      setItems([]);
      setConnected(false);
      return;
    }
    setItems([]);
    const es = new EventSource(url);
    esRef.current = es;

    es.onopen = () => setConnected(true);
    es.onmessage = (event) => {
      const parsed = parseRef.current(event.data);
      if (parsed === null) return;
      setItems(prev => {
        const next = [...prev, parsed];
        return maxItems > 0 && next.length > maxItems ? next.slice(-maxItems) : next;
      });
    };
    es.onerror = () => setConnected(false);

    return () => {
      es.close();
      esRef.current = null;
      setConnected(false);
    };
  }, [url, maxItems]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const clear = useCallback(() => setItems([]), []);

  return { items, connected, clear };
}
