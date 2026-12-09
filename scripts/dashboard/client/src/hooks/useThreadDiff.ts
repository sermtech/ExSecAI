import { useQuery } from '@tanstack/react-query';
import { getThreadDiff } from '../lib/api/threads';

export function useThreadDiff(wsId: string, threadId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['thread-diff', wsId, threadId],
    queryFn: () => getThreadDiff(wsId, threadId!),
    enabled: enabled && !!threadId,
    refetchInterval: enabled ? 10000 : false,
    retry: false, // diff on non-git local dirs 500s - do not hammer
  });
}
