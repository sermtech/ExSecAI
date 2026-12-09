import { useQuery } from '@tanstack/react-query';
import { fetchKnowledgeDomain, fetchKnowledgeFile } from '../lib/api';

/**
 * One knowledge domain's file listing (metadata only).
 *
 * `enabled` is what keeps an expert with no `domain:` off the network: all 25
 * live agents are in that state, so an ungated query would be 25 pointless
 * requests and a panel that looks like it is loading something.
 */
export function useKnowledgeDomain(domain: string | null) {
  return useQuery({
    queryKey: ['knowledgeDomain', domain],
    queryFn: () => fetchKnowledgeDomain(domain!),
    enabled: !!domain,
  });
}

/** One knowledge file's content, fetched only once it is opened. */
export function useKnowledgeFile(memoryPath: string | null) {
  return useQuery({
    queryKey: ['knowledgeFile', memoryPath],
    queryFn: () => fetchKnowledgeFile(memoryPath!),
    enabled: !!memoryPath,
    staleTime: 60000,
  });
}
