import { useQuery } from '@tanstack/react-query';

import { fetchAutomationTemplates } from '../lib/api/automations.around';

/**
 * The shipped templates "New automation" offers (`GET /api/automations/templates`).
 * The list is fixed while the server is up, so it is fetched once. Kept beside
 * `useAutomations` rather than in it only because that file is the automations
 * page's; the query key is its own.
 */
export function useAutomationTemplates() {
  return useQuery({
    queryKey: ['automation-templates'],
    queryFn: fetchAutomationTemplates,
    staleTime: Infinity,
  });
}
