import { useState, useEffect } from 'react';

export function useIsMobile(breakpoint = 767) {
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia(`(max-width: ${breakpoint}px)`).matches;
  });

  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, [breakpoint]);

  return isMobile;
}

/**
 * "Compact" = phones AND tablets/iPad (<=1023px). The app shell and the
 * workspace surfaces switch to the mobile-style layout (off-canvas sidebar +
 * bottom nav, slide-over rails, full-screen panels) at this width. Pairs with
 * Tailwind `lg:` (>=1024) so JS and CSS agree on the desktop boundary.
 */
export function useIsCompact() {
  return useIsMobile(1023);
}
