import type { CostSummary } from './common';

export interface SystemStatus {
  lastRun?: string;
  isRunning: boolean;
  taskCounts: {
    pending: number;
    inProgress: number;
    completed: number;
    failed: number;
  };
  dailyCost: CostSummary;
}

/** `chat_verses` (docs/plans/2026-10-29-chat-empty-state-verses.md): book codes and
 *  translation ids are bible.helloao.org's, listed by GET /api/verses/catalog. */
export interface ChatVersesSetting {
  enabled: boolean;
  books: string[];
  translation: string;
}

export interface SettingsConfig {
  // Cost Budget
  daily_cost_budget_usd: number;
  daily_cost_budget_enabled: boolean;
  // Task Concurrency
  max_concurrent_tasks: number;
  max_concurrent_tasks_enabled: boolean;
  /**
   * GLOBAL cap on simultaneously-running worktree threads, across EVERY
   * workspace -- not per workspace. Local-mode threads are unaffected: they
   * serialize one-at-a-time per workspace because they share its working
   * directory. Server range 1..20; no "unlimited" companion flag, unlike
   * max_concurrent_tasks, because each thread holds a live agent session and a
   * git worktree.
   */
  max_parallel_threads: number;
  /**
   * GLOBAL cap on workspace agent chats running a turn at once, across every
   * workspace. A prompt beyond it waits and starts when any turn ends. Server
   * range: integer 1..16.
   */
  max_parallel_chats: number;
  // Advanced Settings
  lock_ttl_seconds: number;
  enable_multiagent_autodetect: boolean;
  enable_hierarchical_planning_default: boolean;
  enable_evaluation_medium_priority: boolean;
  // Evaluation Rules
  evaluation_skip_keywords: string[];
  // Memory
  enable_memory_flush: boolean;
  // Registry
  enable_agent_skill_autoinstall: boolean;
  // Navigation: route paths hidden from the sidebar + command palette (nav-only;
  // hidden pages are still reachable by URL). Dashboard and Settings are never hidden.
  hidden_pages?: string[];
  /** The desktop sidebar's layout (lib/sidebar-layout.ts); absent or null = the default layout. */
  sidebar_layout?: import('../sidebar-layout').SidebarLayout | null;
  /** Where a saved prompt's Run goes on a plain click (lib/prompt-run-target.ts). */
  prompt_run_target?: import('../prompt-run-target').PromptRunTarget;
  /** Whether a stopped terminal restarts itself once on screen ('visible') or only by its buttons ('off'). */
  terminal_auto_resume?: 'off' | 'visible';
  // Model Selection
  default_model: string | null;
  claude_code_default_model?: string | null;
  /** "Default harness for new chats" (Settings > Models). Never written by a harness
   *  pick inside a chat (chat UX plan E); absent = pi, as the server reads it. */
  chat_backend?: 'pi' | 'claude-code';
  // Chat model override
  chat_model_override?: string | null;
  // Fast mode: app-wide brief/focused answers (output-style only). Chats may
  // override this per-chat.
  fast_mode_enabled?: boolean;
  /** Attach the browser's coordinates to every chat turn. */
  location_enabled?: boolean;
  // Audio feedback: beep when a chat reply finishes streaming. Server-wide,
  // default ON. Consumed by useChimeSetting + the main/workspace chat surfaces.
  chime_on_finish_enabled?: boolean;
  // Compaction
  compaction_enabled?: boolean;
  compaction_threshold_pct?: number;
  compaction_keep_recent_tokens?: number;
  // Context Profiles
  context_profiles?: Record<string, { files: string[] }>;
  context_defaults?: Record<string, string>;
  // Factory AI Missions
  factory_enable_auto_decompose?: boolean;
  factory_enable_pre_execution_planning?: boolean;
  factory_enable_multiagent_injection?: boolean;
  factory_enable_evaluation?: boolean;
  factory_enable_model_per_role?: boolean;
  factory_orchestrator_model?: string | null;
  factory_worker_model?: string | null;
  factory_validator_model?: string | null;
  factory_enable_skill_extraction?: boolean;
  factory_enable_checkpoints?: boolean;
  factory_enable_steering?: boolean;
  factory_enable_progress_ui?: boolean;
  // Subagent Spawning
  subagents_enabled?: boolean;
  subagents_in_tasks?: boolean;
  subagents_in_chat?: boolean;
  subagents_in_ralph?: boolean;
  subagents_in_council?: boolean;
  subagents_max?: number;
  subagents_max_steps?: number;
  subagents_use_parent_model?: boolean;
  subagents_timeout_minutes?: number;
  subagent_max_depth?: number;
  // Knowledge Graph
  knowledge_graph?: {
    enabled: boolean;
    auto_inject: Record<string, boolean>;
    auto_inject_max_entities?: number;
    auto_inject_max_relationships?: number;
    tools_enabled: Record<string, boolean>;
    llm_enrichment_enabled: boolean;
    llm_enrichment_model?: string | null;
    extraction_on_sync: string;
  };
  // WhatsApp agent tools. Both gates default OFF (absent === off): reading
  // exposes private correspondence to a model prompt, and sending acts on the
  // world from the owner's own number, so neither may arrive switched on.
  whatsapp_tools?: {
    read_enabled?: boolean;
    send_enabled?: boolean;
    send_rate_per_minute?: number;
  };
  // Self-Evolution
  self_evolution?: {
    enabled: boolean;
    max_insights?: number;
    max_insight_age_days?: number;
    insight_injection_max_chars?: number;
    insight_injection_max_results?: number;
    reflection_timeout_ms?: number;
    reflect_min_priority?: string;
    auto_inject: Record<string, boolean>;
    tools_enabled: Record<string, boolean>;
    reflect_contexts?: Record<string, boolean>;
    user_learning_enabled?: boolean;
  };
  // Chat panel Projects > Chats left pane: side-pane open/width/tab per panel
  // mode (docked/floating/fullscreen -- see hooks/useChatPanes.ts).
  chat_panes?: Partial<Record<'docked' | 'floating' | 'fullscreen', {
    leftOpen?: boolean;
    rightOpen?: boolean;
    leftWidth?: number;
    rightWidth?: number;
    rightTab?: 'files' | 'changes' | 'agents' | 'subagents';
  }>>;
  // What of an agent's activity is SAVED with each reply (the live view always
  // shows everything): none | steps (DEFAULT: tool output never written) | full.
  // Values: lib/agent-activity-types.ts CHAT_ACTIVITY_SAVE_LEVELS, mirrored from
  // scripts/core/agent-activity.js SAVE_LEVELS.
  chat_activity_save?: import('../agent-activity-types').ChatActivitySaveLevel;
  // A random Bible verse under a new chat's prompt suggestions. The server's
  // DEFAULT_SETTINGS always supplies it; validated by routes/system/settings.js.
  chat_verses?: ChatVersesSetting;
  // The navigator's detail level + focus toggle, per panel mode -- 'phone' is
  // its own entry regardless of panel mode (see hooks/useChatNavView.ts) --
  // plus the shared manually-collapsed project id set.
  chat_nav?: {
    modes?: Partial<Record<'docked' | 'floating' | 'fullscreen' | 'phone', {
      detail?: 'compact' | 'standard' | 'detailed';
      focus?: boolean;
      scope?: 'chats' | 'agents' | 'rooms' | 'workspaces';
      filtersOpen?: boolean;
    }>>;
    collapsed?: string[];
  };
  // The chat panel's open AGENT tabs, ONE set shared by every device and
  // browser (hooks/useChatTabsSync.ts; shape and cap: components/chat/chat-tabs.ts).
  chat_tabs?: import('../../components/chat/chat-tabs').SavedChatTabs;
}

export interface ScheduleEntry {
  taskName: string;
  schedule: string;
  lastRun?: string;
  nextRun?: string;
  status: string;
  enabled: boolean;
  catchUp?: string;
  lastFired?: string;
  project?: string;
  rrule?: string;
  humanLabel?: string;
}

export type SchedulerJobState = 'active' | 'paused' | 'cancelled' | 'broken';

/** Outcome of the last `Gate:` script run (scheduler.js fireScheduled). */
export type SchedulerGateResult = 'skip' | 'fired' | 'error';

export interface SchedulerStatus {
  enabled: boolean;
  jobs: Array<{
    taskName: string;
    schedule: string;
    cronExpr: string | null;
    state?: SchedulerJobState;
    parseError?: string;
    nextRun?: string;
    lastFired?: string;
    isRunning: boolean;
    rrule?: string;
    humanLabel?: string;
    gate?: string;
    lastGateAt?: string;
    lastGateResult?: SchedulerGateResult;
    gateError?: string;
  }>;
}

// Heartbeat Status
export interface HeartbeatStatus {
  configured: boolean;
  taskName?: string;
  agent?: string;
  schedule?: string;
  lastRun?: string;
  nextRun?: string | null;
  minutesUntilNext?: number | null;
  status?: string; // 'active' | 'overdue' | 'paused'
  summary?: string[];
  metrics?: {
    tokensUsed?: number;
    costUsd?: number;
    filesCreated?: number;
  };
  message?: string;
  deliverables?: string[];
  resultStatus?: string;
  durationMs?: number;
  cost?: { usd: number; tokens: number };
  error?: { type: string; message: string };
  multiAgent?: { pattern: string; agents: number };
}

export interface HeartbeatConfig {
  enabled: boolean;
  interval_minutes: number;
  active_hours_start: string;
  active_hours_end: string;
  active_days: string[];
  status: string;
  lastRun: string | null;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  api: string;
  reasoning: boolean;
  input?: ('text' | 'image')[];
  available?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}
