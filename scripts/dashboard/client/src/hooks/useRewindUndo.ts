import { useCallback, useEffect, useRef, useState } from 'react';

/** How long the rewind Undo banner stays up. */
const REWIND_UNDO_MS = 8000;

/**
 * The rewind Undo banner's state, shared by every chat surface: `show(prompt)`
 * after a rewind puts up the banner quoting the removed prompt for 8 seconds;
 * `clear()` takes it down (after Undo, or a chat switch). Pair with
 * `components/chat/RewindUndoBanner`.
 */
export function useRewindUndo() {
  const [rewindUndo, setRewindUndo] = useState<{ preview: string } | null>(null);
  const timer = useRef<number | null>(null);

  const stopTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const show = useCallback((prompt: string) => {
    stopTimer();
    setRewindUndo({ preview: prompt.length > 80 ? prompt.slice(0, 80) + '...' : prompt });
    timer.current = window.setTimeout(() => {
      setRewindUndo(null);
      timer.current = null;
    }, REWIND_UNDO_MS);
  }, [stopTimer]);

  const clear = useCallback(() => {
    stopTimer();
    setRewindUndo(null);
  }, [stopTimer]);

  useEffect(() => stopTimer, [stopTimer]);

  return { rewindUndo, show, clear };
}
