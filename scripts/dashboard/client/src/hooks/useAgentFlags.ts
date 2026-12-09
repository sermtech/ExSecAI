import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { fetchAgent } from '../lib/api';
import type { AgentSummary } from '../lib/types';
import { isAgentKind, type AgentFlags } from '../lib/agent-cards';
import { chatProjectsQuery } from './useChatProjects';
import { useChatActivity } from './useChatActivity';
import { toNavProjects } from '../components/chat/nav/nav-adapter';
import { needsMe } from '../components/chat/nav/scope-model';

/**
 * What the Agents page's cards and chips know besides the summary row. Kind and colour come from
 * the pack's frontmatter, which `GET /api/agents` does not carry: `GET /api/agents/:name` returns it
 * (`profile.frontmatter`), under the `['agent', name]` key the expert page already uses, so a card
 * the owner opened is cached. An agent whose pack does not load (or an external one) has neither.
 * Needs me and Running read the same chat view-model as the navigator (nav-adapter#toNavProjects
 * with scope-model#needsMe), so the page and the Agents tab always agree.
 */
export function useAgentFlags(agents: AgentSummary[] | undefined): ReadonlyMap<string, AgentFlags> {
  const packs = (agents ?? []).filter((a) => a.editable && !a.external);
  const profiles = useQueries({ queries: packs.map((a) => ({ queryKey: ['agent', a.name], queryFn: () => fetchAgent(a.name) })) });
  const { data: chatData } = useQuery(chatProjectsQuery);
  const { activity } = useChatActivity();
  const projects = useMemo(() => toNavProjects(chatData?.projects ?? [], activity), [chatData, activity]);

  const frontmatter = new Map(packs.map((a, i) => [a.name, profiles[i].data?.profile?.frontmatter]));
  const chatsOf = new Map(projects.filter((p) => p.kind === 'agent').map((p) => [p.id, p.chats]));
  return new Map((agents ?? []).map((a) => {
    const fm = frontmatter.get(a.name);
    const chats = chatsOf.get(a.name) ?? [];
    const flags: AgentFlags = {
      kind: isAgentKind(fm?.kind) ? fm.kind : null,
      color: fm?.color || null,
      needsMe: chats.some(needsMe),
      running: chats.some((c) => !c.archived && c.state === 'running'),
    };
    return [a.name, flags];
  }));
}
