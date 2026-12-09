import { useCallback, useEffect, useMemo, useState } from 'react';

// Thin wrapper over the Fullscreen API. request() returns whether fullscreen was
// granted (false if unavailable/denied -> caller presents in-pane instead).
export function useFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const request = useCallback(async (el: HTMLElement | null): Promise<boolean> => {
    if (!el || typeof el.requestFullscreen !== 'function') return false;
    try {
      await el.requestFullscreen();
      return true;
    } catch {
      return false;
    }
  }, []);

  const exit = useCallback(async (): Promise<void> => {
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        /* already exiting / not permitted -- ignore */
      }
    }
  }, []);

  // Stable object identity so consumers' useCallback/useEffect deps don't churn.
  return useMemo(() => ({ isFullscreen, request, exit }), [isFullscreen, request, exit]);
}
