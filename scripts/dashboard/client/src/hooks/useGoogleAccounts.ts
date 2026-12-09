import { useQuery } from '@tanstack/react-query';

import { fetchGoogleAccounts } from '../lib/api/calendars';

/**
 * The Google accounts the app already knows (`GET /api/calendars/accounts`, which asks
 * google-all's `list-accounts`). One source: the calendar page reads the same route.
 */
export function useGoogleAccounts() {
  return useQuery({
    queryKey: ['google-accounts'],
    queryFn: fetchGoogleAccounts,
    staleTime: 60_000,
  });
}
