import { useEffect, useRef } from 'react';

/**
 * Call `onSettled` once each time a chat goes from busy to idle while it is NOT
 * the chat on screen. The EDGE, not the state: one call per finished answer, and
 * a view change alone never counts. Layout uses it for the main chat, whose
 * reply useChatTts does not read aloud off screen (2026-10-25).
 */
export function useOffscreenSettle(busy: boolean, displayed: boolean, onSettled: () => void): void {
  const wasBusy = useRef(busy);
  const onSettledRef = useRef(onSettled);
  useEffect(() => { onSettledRef.current = onSettled; });
  useEffect(() => {
    const was = wasBusy.current;
    wasBusy.current = busy;
    if (was && !busy && !displayed) onSettledRef.current();
  }, [busy, displayed]);
}
