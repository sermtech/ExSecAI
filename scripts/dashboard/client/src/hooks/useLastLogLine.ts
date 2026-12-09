import { useState, useEffect, useRef } from 'react';

/**
 * Lightweight SSE hook that only exposes the most recent log line.
 * Incoming lines are stored in a ref (no re-render) and flushed to
 * state at most every THROTTLE_MS milliseconds -- keeping Layout
 * re-renders to ~2/sec regardless of log volume.
 */
const THROTTLE_MS = 500;

export function useLastLogLine(url: string | null): string | null {
  const [lastLine, setLastLine] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!url) {
      setLastLine(null);
      return;
    }

    const es = new EventSource(url);

    es.onmessage = (event) => {
      if (event.data === 'connected' || event.data === '[waiting for log file]') return;
      pendingRef.current = event.data;

      if (!timerRef.current) {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (pendingRef.current !== null) {
            setLastLine(pendingRef.current);
          }
        }, THROTTLE_MS);
      }
    };

    return () => {
      es.close();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pendingRef.current = null;
      setLastLine(null);
    };
  }, [url]);
  /* eslint-enable react-hooks/set-state-in-effect */

  return lastLine;
}
