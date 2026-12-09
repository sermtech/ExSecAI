export interface Task {
  name: string;
  title?: string;
  project: string;
  status: string;
  priority: string;
  schedule?: string;
  lastRun?: string;
  allowedActions?: string;
  agent?: string;
  skills?: string;
  maxSubagents: number;
  maxStepsPerSubagent: number;
  content: string;
  outputDir: string;

  // Tier 1A - Agent Roles
  role?: 'planner' | 'executor' | 'reviewer' | 'synthesizer' | 'coordinator';

  // Tier 2A - Evaluation
  evaluationStatus?: 'pending' | 'evaluating' | 'passed' | 'failed';
  skipEvaluation?: boolean;

  // Tier 2B - Hierarchical Planning
  planHierarchically?: boolean;
  complexWorkflow?: boolean;

  // Multi-Agent Features
  multiAgent?: boolean;
  collaborationPattern?: 'sequential' | 'parallel' | 'consensus' | 'hierarchical' | 'brainstorm';

  // Context Profile
  context?: string;

  // Dependencies
  dependsOn?: string[];


  // Result data
  resultData?: ResultData;
}

export interface TaskSummary {
  name: string;
  title?: string;
  type?: string;
  project: string;
  status: string;
  priority: string;
  schedule?: string;
  lastRun?: string;
  cost?: number;
  agent?: string;
  skills?: string;
  projectEnabled?: boolean;
  role?: string;
  evaluationStatus?: string;
  multiAgentPattern?: string;
  maxSubagents?: number;
  snippet?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ResultData {
  task: string;
  status: 'Completed' | 'Failed';
  completedAt: string;
  durationMs: number;

  metadata: {
    role?: string;
    planningLevel?: string;
    taskType?: string;
  };

  summary?: string[];
  metrics?: {
    tokensUsed?: number;
    costUsd?: number;
    filesCreated?: number;
  };
  deliverables?: string[];

  cost?: {
    usd: number;
    tokens: number;
  };

  evaluation?: {
    passed: boolean;
    reviewerFeedback: string;
    evaluatedAt: string;
  };

  hierarchicalPlan?: {
    planPath: string;
    strategic: string;
    tactical: string;
  };

  multiAgent?: {
    pattern: string;
    agents: Array<{
      role: string;
      goal: string;
      status: string;
    }>;
    durationMs: number;
    contextSummary: string;
  };

  error?: {
    type: string;
    message: string;
    stack?: string;
  };
}

export interface OutputFile {
  name: string;
  size: number;
  modified: string;
}

// Execution Trace types
export interface TraceEvent {
  seq: number;
  type: string;
  task: string;
  ts: string;
  elapsedMs: number;
  tool?: string;
  args?: string;
  status?: string;
  errorType?: string;
  message?: string;
  turn?: number;
  passed?: boolean;
  model?: string;
  _index?: number;
  // Subagent lifecycle fields
  subagentId?: string;
  goal?: string;
  maxSteps?: number;
  outcome?: string;
  cost?: number;
  tokens?: number;
  step?: number;
  event?: string;
  error?: string;
  // Factory pipeline fields
  agents?: number;
  pattern?: string;
  phases?: number;
  childTasks?: number;
  hasMultiAgent?: boolean;
  hasPlan?: boolean;
  hasCheckpoint?: boolean;
  length?: number;
}

export type FactoryStage = 'multiagent' | 'planning' | 'execution' | 'evaluation' | 'skill_extraction';
export type FactoryStageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export interface FactoryPipelineState {
  stage: FactoryStage;
  status: FactoryStageStatus;
  detail?: string;
}

// Activity Timeline
export interface Activity {
  taskName: string;
  timestamp: string;
  status: string;
  durationMs: number;
  summary: string[];
  metrics?: {
    tokensUsed?: number;
    costUsd?: number;
    filesCreated?: number;
  };
  role?: string;
}

// Activity Card Stream (Task Detail Log Viewer)
export type ActivityCardType = 'tool' | 'thinking' | 'system' | 'error';
export type ActivityCardStatus = 'running' | 'complete' | 'error';

export interface CardDetails {
  input?: string;
  result?: string;
  reasoning?: string;
  raw?: string;
}

export interface ActivityCard {
  id: string;
  type: ActivityCardType;
  title: string;
  summary: string;
  details?: string;
  structuredDetails?: CardDetails;
  timestamp: string;
  status: ActivityCardStatus;
  toolName?: string;
}
