// Pure logic of the Agents page's cards (docs/plans/2026-11-18-left-panel-tabs-plan.md, phase 3):
// the chips, the search and the wake-up times. No React, like chat/nav/scope-model.ts.
import type { AgentSummary, SchedulerStatus, WakeAgentState } from './types';
import { AGENT_KINDS } from './agent-settings';
import { readDate } from './format';

export type AgentKind = 'owner' | 'specialist' | 'system';

export const isAgentKind = (value: unknown): value is AgentKind => AGENT_KINDS.includes(value as string);

export const KIND_CHIPS: readonly { key: AgentKind; label: string }[] = [
  { key: 'owner', label: 'Owner' },
  { key: 'specialist', label: 'Specialist' },
  { key: 'system', label: 'System' },
];

/** What the page knows about one agent besides its summary row. */
export interface AgentFlags {
  /** From the pack's frontmatter (GET /api/agents/:name); null when it has none or is not loaded yet. */
  kind: AgentKind | null;
  color: string | null;
  /** One of the agent's chats is unread (an ASK arrives as one): scope-model#needsMe. */
  needsMe: boolean;
  /** One of the agent's chats is running now. */
  running: boolean;
}

export interface AgentChips {
  kind: AgentKind | null;
  needs: boolean;
  state: 'running' | 'paused' | null;
}

export const NO_AGENT_CHIPS: AgentChips = { kind: null, needs: false, state: null };

/** The chips and the search text, all ANDed. Search is the name, the id or the description. */
export function filterAgentCards(
  agents: AgentSummary[],
  flagsOf: (agent: AgentSummary) => AgentFlags | undefined,
  wakeOf: (agent: AgentSummary) => WakeAgentState | undefined,
  chips: AgentChips,
  query: string,
): AgentSummary[] {
  const q = query.trim().toLowerCase();
  return agents.filter((a) => {
    const flags = flagsOf(a);
    if (chips.kind && flags?.kind !== chips.kind) return false;
    if (chips.needs && !flags?.needsMe) return false;
    if (chips.state === 'running' && !flags?.running) return false;
    if (chips.state === 'paused' && wakeOf(a)?.state !== 'paused') return false;
    if (q && !`${a.name} ${a.id} ${a.role}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function kindCounts(agents: AgentSummary[], flagsOf: (agent: AgentSummary) => AgentFlags | undefined): Record<AgentKind, number> {
  const counts: Record<AgentKind, number> = { owner: 0, specialist: 0, system: 0 };
  for (const a of agents) {
    const kind = flagsOf(a)?.kind;
    if (kind) counts[kind] += 1;
  }
  return counts;
}

/**
 * The agent's last run and next wake. The last run is the agent's own run record (the wake-state
 * entry's `lastRun`, from its runs/INDEX.md): NOT the scheduler's `lastFired`, which is a task's
 * `Last Run` field and is also set when a wake task is created, played or re-scheduled. The next
 * wake comes from the scheduler's jobs (GET /api/scheduler/status), matched through the task names
 * of the wake-state entry. A paused or unreadable entry says nothing: the card words "never ran"
 * and "paused" itself.
 */
export function wakeTimes(wake: WakeAgentState | undefined, status: SchedulerStatus | undefined): { lastRun?: string; nextRun?: string } {
  if (!wake) return {};
  const lastRun = readDate(wake.lastRun?.at) ? wake.lastRun?.at : undefined;
  const names = new Set(wake.tasks.map((t) => t.name));
  let nextRun: string | undefined;
  for (const job of status?.jobs ?? []) {
    if (!names.has(job.taskName)) continue;
    const next = readDate(job.nextRun);
    if (job.state === 'active' && next && (!nextRun || next < new Date(nextRun))) nextRun = job.nextRun;
  }
  return { ...(lastRun && { lastRun }), ...(nextRun && { nextRun }) };
}
