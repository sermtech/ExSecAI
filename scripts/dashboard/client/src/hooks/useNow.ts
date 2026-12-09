import { useEffect, useState } from 'react';

/**
 * The current time, as state that ticks.
 *
 * A component that renders elapsed time cannot call `Date.now()` during render:
 * it is impure (react-hooks/purity flags it), and it makes the value jump
 * whenever something else happens to re-render rather than once a second.
 *
 * @param intervalMs how often to tick. Pick the coarsest that still looks right
 *                   -- a 1s clock next to an "8 days" countdown is wasted work.
 */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
