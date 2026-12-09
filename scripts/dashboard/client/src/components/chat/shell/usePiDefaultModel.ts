import { useQuery } from '@tanstack/react-query';
import { fetchChatDefaultModels } from '../../../lib/api/system';

/**
 * What a pi chat with no model of its own runs on (`GET /api/chat/default-models`,
 * chat UX F): a "provider/model" spec, null when nothing is configured anywhere,
 * undefined until the server answers. The composer names it "Default (<model>)".
 *
 * Keyed under 'settings', so a Settings save -- which invalidates ['settings'] --
 * refetches it: a changed default_model never leaves a stale name on the chip.
 */
export function usePiDefaultModel(): string | null | undefined {
  const { data } = useQuery({
    queryKey: ['settings', 'chat-default-models'],
    queryFn: fetchChatDefaultModels,
    staleTime: 60_000,
  });
  return data?.pi;
}
