import type { AgentPhase } from '../../../hooks/useChatSocket';

/**
 * Pure guard for the Space canvas turn-end refresh (see AGENTS.md / the
 * chat-dock plan). Returns true ONLY on a real "was working, now idle"
 * transition -- i.e. the agent just finished a turn -- so the caller can
 * invalidate the space query once per turn instead of on every phase change
 * (which would invalidate-storm on idle->idle re-renders or fire mid-turn).
 */
export function shouldRefetchOnPhase(prev: AgentPhase, next: AgentPhase): boolean {
  return prev !== 'idle' && next === 'idle';
}
