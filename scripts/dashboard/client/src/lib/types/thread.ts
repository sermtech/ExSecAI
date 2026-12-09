import type { WorkspaceKind } from './workspace';

export type ThreadMode = 'local' | 'worktree';
export type ThreadStatus =
  | 'draft' | 'queued' | 'planning' | 'awaiting_approval' | 'running'
  | 'needs_review' | 'merged' | 'done' | 'failed' | 'stopped' | 'conflict';
export type PlanStyle = 'text' | 'tasks';

export interface ThreadResult {
  summary: string;
  source: 'agent' | 'synthesized';
  files: number;
  added: number;
  removed: number;
}

export interface PlanTask {
  id: string;
  title: string;
  prompt: string;
}

// Accumulated Pi session usage/cost across all turns (usage-accumulator shape).
// Named ThreadCost to avoid colliding with the budget-oriented CostSummary in
// types/common.ts (both are re-exported through the types barrel).
export interface ThreadCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  totalUsd: number;
  turns: number;
}

export interface ThreadDiffFile {
  path: string;
  /** null = no line count: an untracked or documents-touched file (contents never read). */
  added: number | null;
  removed: number | null;
  binary: boolean;
  patch: string;
  /** 'untracked' = new file not in git; 'touched' = named by a write/edit tool (documents workspace). Absent = a tracked change. */
  status?: 'untracked' | 'touched';
  /** Bytes, for untracked files (null if it vanished before stat). */
  size?: number | null;
}

export interface ThreadDiff {
  base: string | null;
  files: ThreadDiffFile[];
  /** Set when the server listed only the first N untracked files. */
  truncated?: true;
  /** The full untracked count when `truncated`. */
  untrackedTotal?: number;
}

/**
 * Which file an inline diff comment's line number counts in: 'old' for a
 * removed line (it exists only in the old file), 'new' for an added or context
 * line. The server names it in the agent prompt (CODE-02).
 */
export type DiffCommentSide = 'old' | 'new';

/**
 * The live Agent Changes payload (`GET /api/workspaces/:id/changes` and the
 * socket `changes` event). `kind` is absent only on the empty diff the server
 * emits when computing it failed.
 */
export interface WorkspaceChanges extends ThreadDiff {
  kind?: WorkspaceKind;
}

export interface Thread {
  id: string;
  title: string;
  prompt: string;
  mode: ThreadMode;
  status: ThreadStatus;
  planFirst: boolean;
  source: 'user' | 'automation';
  model: string | null;
  agent: string | null;
  worktree: string | null;
  branch: string | null;
  baseBranch: string | null;
  plan: string | null;
  parentId: string | null;
  planStyle: PlanStyle;
  planTasks: PlanTask[] | null;
  attemptGroup: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  readAt: string | null;
  result: ThreadResult | null;
  mergedDiff: ThreadDiff | null;
  cost: ThreadCost | null;
}

export interface ThreadEvent {
  ts: string;
  type: 'status_changed' | 'plan_proposed' | 'plan_approved' | 'plan_rejected'
    | 'step_start' | 'step_end' | 'assistant_message' | 'steer' | 'error'
    | 'merged' | 'merge_conflict' | 'no_changes' | 'text_delta' | 'warning' | 'cost_update';
  [key: string]: unknown;
}
