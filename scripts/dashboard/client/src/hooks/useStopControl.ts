import { useCallback, useEffect, useRef, useState } from 'react';
import { STOP_CONFIRM_TIMEOUT_MS } from '../lib/turn-stop';

/**
 * The Stop button's two-step state, shared by both agent sockets.
 *
 * First press: a plain abort and `isStopping`. A press while still stopping: a
 * force abort. The server answers with `turn_stopped` (or the run ends some
 * other way); whichever arrives, the caller calls `settle()`. If nothing does
 * within STOP_CONFIRM_TIMEOUT_MS of the FIRST press, `onUnconfirmed` runs so the
 * UI can never stay stuck on a server that never answers. The force press does
 * not restart that clock.
 *
 * `abort` takes the socket's `send` so this hook can be created before the
 * socket exists (the socket's message handler needs `settle`).
 */
export function useStopControl(onUnconfirmed: () => void) {
  const [isStopping, setIsStopping] = useState(false);
  const stoppingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onUnconfirmedRef = useRef(onUnconfirmed);
  useEffect(() => { onUnconfirmedRef.current = onUnconfirmed; });

  const settle = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    stoppingRef.current = false;
    setIsStopping(false);
  }, []);

  const abort = useCallback((send: (frame: Record<string, unknown>) => boolean) => {
    if (stoppingRef.current) {
      send({ type: 'abort', force: true });
      return;
    }
    // A frame the socket did not take stops nothing: stay out of "stopping".
    if (!send({ type: 'abort' })) return;
    stoppingRef.current = true;
    setIsStopping(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      stoppingRef.current = false;
      setIsStopping(false);
      onUnconfirmedRef.current();
    }, STOP_CONFIRM_TIMEOUT_MS);
  }, []);

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  return { isStopping, abort, settle };
}
