import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { chatProjectsQuery } from './useChatProjects';
import { useChatActivity } from './useChatActivity';
import { toNavProjects } from '../components/chat/nav/nav-adapter';
import { managerChatOf } from '../components/chat/nav/nav-model';
import type { NavChat } from '../components/chat/nav/types';

/**
 * The ACTIVE Chief chat with its live state (nav-model#managerChatOf over the navigator's own
 * view-model), or null when there is none yet. For controls outside the chat panel.
 */
export function useChiefChat(): NavChat | null {
  const { data } = useQuery(chatProjectsQuery);
  const { activity } = useChatActivity();
  return useMemo(() => managerChatOf(toNavProjects(data?.projects ?? [], activity)), [data, activity]);
}
