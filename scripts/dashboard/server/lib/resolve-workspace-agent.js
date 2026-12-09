// Resolve the agent backend + model that a workspace's LIVE agent is using --
// i.e. the Pi | Claude Code toggle (and model) the user selected in the Agent
// tab. The agent-store persists one chat per selection; toggling the backend
// starts a fresh chat, so the NEWEST chat is the current selection. Falls back
// to the workspace's configured default when the Agent tab was never opened.
//
// Space widget generation reads this so generation always matches the workspace
// agent -- chosen at the workspace level, never per-space.
import { listAgentChats } from './agent-store.js';

/**
 * @param {string} workspaceDir
 * @param {{agent?:string|null, model?:string|null}} [fallback] workspace config default
 * @returns {{agent: string|null, model: string|null}}
 */
export function resolveWorkspaceAgent(workspaceDir, fallback = {}) {
  const current = listAgentChats(workspaceDir).find((c) => !c.archived);
  if (current) return { agent: current.backend || null, model: current.model ?? null };
  return { agent: fallback.agent ?? null, model: fallback.model ?? null };
}
