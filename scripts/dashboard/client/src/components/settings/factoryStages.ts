/** The task factory's pipeline switches (Settings > Task factory), read by the
 *  section and by the nav summary that counts how many are on. */
type FactoryFlag =
  | 'factory_enable_evaluation' | 'factory_enable_pre_execution_planning' | 'factory_enable_multiagent_injection'
  | 'factory_enable_auto_decompose' | 'factory_enable_checkpoints' | 'factory_enable_steering';

export const PIPELINE_STAGES: { key: FactoryFlag; label: string; description: string; fallback: boolean }[] = [
  { key: 'factory_enable_evaluation', label: 'Task evaluation', description: 'Enable post-task quality evaluation (PASS/FAIL scoring)', fallback: false },
  { key: 'factory_enable_pre_execution_planning', label: 'Pre-execution planning', description: 'Run hierarchical planning BEFORE task execution (not after)', fallback: false },
  { key: 'factory_enable_multiagent_injection', label: 'Multi-agent context injection', description: 'Inject multi-agent pre-analysis into main session prompt', fallback: false },
  { key: 'factory_enable_auto_decompose', label: 'Auto-decompose tasks', description: 'Automatically break complex tasks into child task files', fallback: true },
  { key: 'factory_enable_checkpoints', label: 'Mid-task checkpoints', description: 'Allow agents to save progress checkpoints for crash recovery', fallback: false },
  { key: 'factory_enable_steering', label: 'Mid-execution steering', description: 'Allow redirecting running tasks from the dashboard', fallback: true },
];


/** The three model-per-role pickers (Settings > Task factory > Model per role). */
export const FACTORY_ROLES = [
  { key: 'factory_orchestrator_model', label: 'Orchestrator / planner model' },
  { key: 'factory_worker_model', label: 'Worker / subagent model' },
  { key: 'factory_validator_model', label: 'Validator / evaluator model' },
] as const;
