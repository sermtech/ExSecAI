// Ralph Loops
export interface RalphLoop {
  id: string;
  name: string;
  directory: string;
  agent: 'pi' | 'claude' | 'generic';
  model?: string | null;
  effectiveModel?: string | null;
  maxIterations: number;
  timeout: number;
  delay: number;
  status: 'idle' | 'running' | 'complete' | 'failed';
  createdAt: string;
  lastRunAt: string | null;
  pid: number | null;
  prdFile: string;
  progressFile: string;
  storiesTotal?: number;
  storiesDone?: number;
  currentIteration?: number;
  isProcessAlive?: boolean;
  mode: 'prd' | 'evolve' | 'gan' | 'goal';
  stuckThreshold?: number;
  iterationsCompleted?: number;
  // Evolve mode fields
  evolveFile?: string;
  bestScore?: number;
  evolveHistory?: EvolveHistoryEntry[];
  // Goal mode fields
  goalFile?: string;
  judge?: boolean;
  goalHistory?: GoalHistoryEntry[];
  goalDone?: boolean;
  goalStuck?: boolean;
  // GAN mode fields
  runtime?: 'pi' | 'claude-code';
  criticEnabled?: boolean;
  criticState?: GanCriticState | null;
  stuckCriticStory?: string | null;
  // Category tag
  category?: string | null;
}

export interface RalphLoopDetail extends RalphLoop {
  progress: string;
  output: string[];
}

export interface RalphLoopPrd {
  content: string;
  stories: RalphStory[];
}

export interface RalphStory {
  id: string;
  title: string;
  priority: number;
  complete: boolean;
  checkboxes: { text: string; checked: boolean }[];
}

export interface RalphTemplate {
  name: string;
  filename: string;
  description: string;
  storyCount: number;
  content: string;
}

export interface GanCriticState {
  lastStoryId: string | null;
  lastVerdict: 'passed' | 'failed' | 'uncertain' | null;
  lastScore: number | null;
  lastSummary: string | null;
  findings: Array<{ severity: string; file?: string; msg: string }>;
  stuckCritic: boolean;
}

export interface CreateRalphLoopInput {
  name: string;
  directory: string;
  agent: RalphLoop['agent'];
  model?: string | null;
  maxIterations: number;
  prdContent?: string;
  mode?: 'prd' | 'evolve' | 'gan' | 'goal';
  evolveContent?: string;
  goalContent?: string;
  judge?: boolean;
  guardrailsContent?: string;
  stuckThreshold?: number;
  category?: string | null;
  // GAN mode
  runtime?: 'pi' | 'claude-code';
  criticEnabled?: boolean;
}

export interface EvolveState {
  bestScore: number;
  iterations: number;
  history: EvolveHistoryEntry[];
}

export interface EvolveHistoryEntry {
  iteration: number;
  score: number;
  kept: boolean;
  duration: number;
  message: string;
}

export interface GoalHistoryEntry {
  iteration: number;
  claimed: boolean;
  score: number | null;
  done: boolean;
  reason: string;
}

export interface GoalState {
  bestScore: number | null;
  iterations: number;
  history: GoalHistoryEntry[];
}

export interface EvolveDetail {
  content: string;
  goal: string;
  verification: string;
  constraints: string;
  context: string;
}

// Ralph Loop Grouped (workflow timeline)
export interface RalphLoopGrouped {
  workflows: WorkflowLoopGroup[];
  standalone: RalphLoop[];
}

export interface WorkflowLoopGroup {
  folder: string;
  name: string;
  status: string;
  phases: WorkflowPhaseLoopGroup[];
}

export interface WorkflowPhaseLoopGroup {
  id: string;
  name: string;
  status: string;
  branches: (RalphLoop & { branchId: string; branchName: string })[];
}
