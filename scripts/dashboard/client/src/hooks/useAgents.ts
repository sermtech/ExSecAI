import { useQuery } from '@tanstack/react-query';
import { fetchAgents, fetchAgent, fetchAgentInsights, fetchAgentSkills, decideAgentSkill } from '../lib/api';
import { useDomainMutation } from './useDomainMutation';

export function useAgents(enabled = true) {
  return useQuery({ queryKey: ['agents'], queryFn: fetchAgents, enabled });
}

export function useAgent(name: string) {
  return useQuery({ queryKey: ['agent', name], queryFn: () => fetchAgent(name), enabled: !!name });
}

/** Insights attributed to one expert, plus how many predate attribution. */
export function useAgentInsights(name: string) {
  return useQuery({ queryKey: ['agentInsights', name], queryFn: () => fetchAgentInsights(name), enabled: !!name });
}

/** An agent's OWN skills (proposed and approved): an on-demand read, no stream. */
export function useAgentSkills(name: string) {
  return useQuery({ queryKey: ['agentSkills', name], queryFn: () => fetchAgentSkills(name), enabled: !!name });
}

/** The owner approves or rejects a proposed skill; the list refetches. */
export function useDecideAgentSkill(name: string) {
  return useDomainMutation(
    (input: { skill: string; decision: 'approve' | 'reject' }) => decideAgentSkill({ name, ...input }),
    {
      invalidate: [['agentSkills', name]],
      successMsg: 'Skill updated',
      errorMsg: 'Could not update the skill',
    },
  );
}
