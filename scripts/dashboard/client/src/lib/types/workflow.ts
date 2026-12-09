import type { RalphLoop } from './ralph';

// Workflow Orchestrator types

export type WorkflowStatus = 'idle' | 'running' | 'complete' | 'failed' | 'halted';
export type PhaseStatus = 'pending' | 'running' | 'gate_evaluating' | 'complete' | 'halted';
export type BranchStatus = 'pending' | 'running' | 'paused' | 'complete' | 'failed';
// 'failed' = the evaluator returned a content verdict of fail.
// 'error'  = the evaluator could not be run or read, so no verdict exists.
export type GateStatus = 'pending' | 'evaluating' | 'passed' | 'failed' | 'error';

/**
 * The Ralph loop mode a branch drives.
 *
 *   prd    -- story checkboxes in a PRD, done when every box is ticked
 *   goal   -- open-ended, done when the success criteria in goal.md are met
 *   evolve -- optimise a metric, auto-reverting regressions
 *   gan    -- stories plus an adversarial critic
 *
 * ABSENT MEANS 'prd'. Every workflow authored before this field existed keeps
 * behaving exactly as it did, so the editor never writes `mode: 'prd'` into a
 * branch (see flowToWorkflow in lib/workflow-editor-utils.ts).
 */
export type WorkflowBranchMode = 'prd' | 'goal' | 'evolve' | 'gan';

export interface WorkflowBranch {
  id: string;
  name: string;
  agent: string;
  agentPersona: string | null;
  prdFile: string;
  contextDir: string;
  maxIterations: number;
  timeout: number;
  delay: number;
  model?: string | null;
  /** Ralph loop mode; absent means 'prd'. */
  mode?: WorkflowBranchMode;
}

export interface GateSynthesis {
  enabled: boolean;
  agent: string | null;
  outputFile: string | null;
}

/**
 * A cheap PRECONDITION run before the LLM judge by
 * scripts/supervisor/gate-evaluator.js#runVerifyCommand. Exit 0 passes and the
 * judge still runs after it (unless `criteria` is empty); a nonzero exit fails
 * the gate outright and short-circuits the judge.
 *
 * The command is split on WHITESPACE and executed with NO shell, so there is no
 * quoting, no pipes and no redirection.
 */
export interface GateVerify {
  cmd: string;
}

export interface WorkflowGate {
  id: string;
  evaluator: string;
  criteria: string[];
  actionOnFail: 'retry_branch' | 'halt';
  maxRetries: number;
  synthesis: GateSynthesis;
  verify?: GateVerify | null;
}

export interface WorkflowPhase {
  id: string;
  name: string;
  dependsOn: string[];
  branches: WorkflowBranch[];
  gate: WorkflowGate | null;
}

/**
 * Which executor runs this workflow. READ-ONLY from the client's side.
 *
 * There is ONE engine -- the graph engine (scripts/automation + the adapter at
 * scripts/supervisor/workflow-graph-runner.js). `updateWorkflow` answers any
 * other value with a 410, and every workflow on disk has the field ABSENT, so
 * the editor sends it NEVER: it could only ever name a refused engine. A value
 * read back from the API is `'graph'` or nothing, and both mean the same run.
 */
export type WorkflowEngine = 'graph';

export interface Workflow {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  briefPath: string;
  context: { sharedDir: string; skills: string[] };
  budget: number | null;
  budgetAction: string;
  maxParallelBranches?: number;
  parallelPhases?: boolean;
  model?: string | null;
  /** Absent means 'legacy'. See WorkflowEngine. */
  engine?: WorkflowEngine;
  phases: WorkflowPhase[];
}

export interface WorkflowSummary {
  id: string;
  name: string;
  folder: string;
  status: WorkflowStatus;
  currentPhase: string | null;
  phaseCount: number;
  branchCount: number;
  createdAt: string;
  updatedAt: string;
  cost: { total: number };
}

export interface GateAttempt {
  attemptedAt: string;
  verdict: 'pass' | 'fail';
  reasoning: string;
  failedCriteria: string[];
  feedbackFile: string | null;
}

export interface BranchState {
  status: BranchStatus;
  ralphLoopId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  pid: number | null;
}

export interface PhaseState {
  status: PhaseStatus;
  startedAt: string | null;
  branches: Record<string, BranchState>;
  gate: {
    status: GateStatus;
    retries: number;
    attempts: GateAttempt[];
  };
}

export interface WorkflowCost {
  total: number;
  byPhase: Record<string, { branches: Record<string, number>; gate: number; total: number }>;
  budget: number | null;
  budgetAction: string;
}

export interface WorkflowState {
  workflowId: string;
  status: WorkflowStatus;
  startedAt: string | null;
  updatedAt: string;
  currentPhase: string | null;
  currentPhases?: string[];
  cost: WorkflowCost;
  phases: Record<string, PhaseState>;
  /**
   * Why the run stopped. Set by the supervisor; see lib/workflow-halt.ts for the
   * reasons it currently emits and the human copy for each.
   */
  haltReason?: string | null;
  haltDetails?: Record<string, unknown> | null;
}

export interface WorkflowDetail extends Workflow {
  state: WorkflowState;
  brief: string | null;
  steering: string | null;
  guardrails: string | null;
  directory: string;
}

export interface WorkflowBranchDetail extends WorkflowBranch {
  phaseId: string;
  phaseName: string;
  status: BranchStatus;
  ralphLoopId: string | null;
  loop: RalphLoop | null;
}

export interface WorkflowAgent {
  name: string;
  path: string;
  content: string;
  global?: boolean;
}

export interface WorkflowTemplate {
  name: string;
  filename: string;
  description: string;
}

export interface CreateWorkflowInput {
  name: string;
  briefContent?: string;
  templateName?: string;
  topology?: 'linear' | 'diamond' | 'parallel-start' | 'multi-track';
}
