import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { isMorePage } from '../lib/nav-groups';

/** sessionStorage: per WINDOW, so two phones or two tabs never overwrite each other's. */
export const LAST_MORE_PAGE_KEY = 'exsecai.phone.lastMorePage';

/**
 * The last page this window showed that the phone reaches through More, as
 * `pathname + search` (the query carries e.g. /files?path=), or null before the
 * first one. The phone's More tab returns to it (owner request, 2026-10-29).
 */
export function useLastMorePage(): string | null {
  const { pathname, search } = useLocation();
  const here = isMorePage(pathname) ? pathname + search : null;
  const [last, setLast] = useState(() => sessionStorage.getItem(LAST_MORE_PAGE_KEY));
  // Adjusting state while rendering, React's pattern for state derived from a prop.
  if (here !== null && here !== last) setLast(here);
  useEffect(() => {
    if (last !== null) sessionStorage.setItem(LAST_MORE_PAGE_KEY, last);
  }, [last]);
  return last;
}
