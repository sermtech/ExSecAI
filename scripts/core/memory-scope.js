/**
 * memory-scope.js -- who may see which indexed source. Pure: no fs, no index.
 *
 * Agent memory is indexed under the source prefix `AGENTS/<slug>/` (memory-file-scanner.js
 * collectAgentFiles); everything else (the MEMORY/ library and the owner's files) has no such
 * prefix. A search takes ONE scope, `{ agent: <slug>|null, allAgents: boolean }`, and
 * memory-index.js applies `scopeWhere(scope)` INSIDE the query, never after the top-N cut.
 *
 * Default (no scope, or a caller with no agent): non-agent sources only. A caller with an
 * agent: those plus its own `AGENTS/<slug>/`. `allAgents` lifts the filter (private agents are
 * not in the index at all). Chief widens by default. Decision record:
 * interviews/agents-phase0-decisions.md "Q3 search index".
 */
import { slugProblem } from './agent-pack-validate.js';

/** First path segment of every agent source. */
export const AGENT_SOURCE_DIR = 'AGENTS';

/** The Chief role: sees every agent's memory by default. The one definition site (general-manager.js re-exports it). */
export const CHIEF_AGENT = 'general-manager';

/** @param {string} source an indexed source (a path relative to the data root's MEMORY/ or AGENTS/ view) */
export const isAgentSource = (source) => String(source).startsWith(`${AGENT_SOURCE_DIR}/`);

/**
 * @param {string|null|undefined} agent the caller's agent slug
 * @param {{ allAgents?: boolean }} [opts]
 * @returns {{ agent: string|null, allAgents: boolean }}
 */
export function searchScope(agent, { allAgents = false } = {}) {
  const slug = agent || null;
  return { agent: slug, allAgents: allAgents === true || slug === CHIEF_AGENT };
}

/**
 * The SQL predicate for a scope, or null when nothing is filtered. `starts_with` rather than
 * LIKE because a slug may hold `_`, a LIKE wildcard. A slug that is not a pack name throws
 * before any SQL is built, so no value can reach the predicate quoted.
 * @param {{ agent?: string|null, allAgents?: boolean }|null|undefined} scope
 * @returns {string|null}
 */
export function scopeWhere(scope) {
  if (scope && scope.allAgents === true) return null;
  const nonAgent = `NOT starts_with(source, '${AGENT_SOURCE_DIR}/')`;
  const agent = scope && scope.agent;
  if (!agent) return nonAgent;
  const problem = slugProblem(agent);
  if (problem) throw new Error(problem);
  return `(${nonAgent} OR starts_with(source, '${AGENT_SOURCE_DIR}/${agent}/'))`;
}
