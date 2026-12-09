import type { SystemStatus, TaskSummary } from './types';

/**
 * Everything the dashboard top strip renders, decided here so the component
 * only draws. Two things this deliberately does NOT do:
 *
 * - It does not call the completed count "today". `/api/status` builds
 *   `taskCounts.completed` by counting every task file sitting in Completed
 *   status across all projects with no date filter (server/index.js), so the
 *   old "Completed Today" label was wrong. The strip says "all time".
 * - It does not report how long a run has been going. `Status: In Progress` is
 *   written by `updateTaskStatus` (supervisor.js), which rewrites the status
 *   field and nothing else; only the scheduler and trigger paths stamp
 *   `Last Run`. A task picked up by the supervisor's own pending sweep
 *   therefore carries the PREVIOUS run's timestamp, so an elapsed time built
 *   from it would be fiction for some rows. The strip names the work instead.
 */
export interface StripSummary {
  running: number;
  completed: number;
  failed: number;
  hasFailures: boolean;
  runningNames: string[];
  runningLabel: string;
  spentToday: number;
  budget: number;
  budgetEnabled: boolean;
  /** 0-100, clamped, safe when no budget is set. */
  spentPct: number;
  overBudget: boolean;
  sessionCount: number;
  /** null when no budget is enforced: there is no balance to report. */
  remainingLabel: string | null;
}

/** "alpha", "alpha and beta", "alpha, beta and 2 more". */
export function runningContext(names: string[]): string {
  if (names.length === 0) return 'Nothing running right now';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

export function summarizeStrip(status: SystemStatus, tasks: TaskSummary[]): StripSummary {
  const { inProgress, completed, failed } = status.taskCounts;
  const { today, budget, budgetEnabled, remaining, sessionCount } = status.dailyCost;

  // Prompt templates are excluded from taskCounts by /api/status, so excluding
  // them here too keeps the names and the number telling the same story.
  const runningNames = tasks
    .filter(t => t.status === 'In Progress' && t.type !== 'prompt')
    .map(t => t.name.replace(/\.md$/, ''))
    .sort((a, b) => a.localeCompare(b));

  const spentPct = budget > 0 ? Math.min(100, (today / budget) * 100) : 0;

  return {
    running: inProgress,
    completed,
    failed,
    hasFailures: failed > 0,
    runningNames,
    runningLabel: runningContext(runningNames),
    spentToday: today,
    budget,
    budgetEnabled,
    spentPct,
    overBudget: budgetEnabled && budget > 0 && today >= budget,
    sessionCount,
    remainingLabel: budgetEnabled ? `$${Math.max(0, remaining).toFixed(2)} left` : null,
  };
}
