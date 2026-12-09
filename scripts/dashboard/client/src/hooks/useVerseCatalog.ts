import { useQuery } from '@tanstack/react-query';
import { fetchVerseCatalog } from '../lib/api/verses';

/** The Bible books, translations and presets (static per server build, so never refetched). */
export function useVerseCatalog() {
  return useQuery({ queryKey: ['verses', 'catalog'], queryFn: fetchVerseCatalog, staleTime: Infinity });
}
