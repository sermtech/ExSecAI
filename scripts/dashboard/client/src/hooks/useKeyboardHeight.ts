import { useState, useEffect } from 'react';

/**
 * Detects mobile virtual keyboard height using the visualViewport API.
 * Returns 0 when keyboard is closed or on desktop.
 *
 * Uses a 50px threshold to ignore address-bar collapse/expand noise
 * (keyboards are typically 200-350px tall).
 */
export function useKeyboardHeight(enabled: boolean): number {
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const vv = window.visualViewport;
    if (!vv) return;

    let rafId: number;
    const onViewportChange = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const kh = Math.max(0, Math.round(
          window.innerHeight - vv.height - vv.offsetTop
        ));
        // 50px threshold: ignore address bar hide/show, only react to keyboard
        setKeyboardHeight(prev => {
          if (kh > 50) return kh;
          if (kh <= 50 && prev > 0) return 0;
          return prev;
        });
      });
    };

    vv.addEventListener('resize', onViewportChange);
    vv.addEventListener('scroll', onViewportChange);
    return () => {
      cancelAnimationFrame(rafId);
      vv.removeEventListener('resize', onViewportChange);
      vv.removeEventListener('scroll', onViewportChange);
    };
  }, [enabled]);

  return keyboardHeight;
}
