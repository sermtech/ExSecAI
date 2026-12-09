import { DEFAULT_SAVE_LEVEL } from './agent-activity.js';
export const DEFAULT_SETTINGS = {
  daily_cost_budget_usd: 10.0,
  daily_cost_budget_enabled: true,
  /**
   * Spend ceiling for ONE workflow run, used when `workflow.json` sets no
   * `budget` of its own. 0 means no ceiling.
   *
   * IT DEFAULTS TO 0 ON PURPOSE, and the default is not the fix -- the LOG is.
   * `workflow-generator.js` writes `budget: null` with `budgetAction: 'halt'`
   * into every workflow it creates, and `workflow-graph-runner.js#checkBudget`
   * returns early unless `budget > 0`. So every generated workflow has carried a
   * halt configured against no threshold: a control that exists and is wrong,
   * which reads as safety. All four of the owner's real workflows (lecture at 11
   * branches, B 13, C 17, D 11) are in that
   * state.
   *
   * Picking a number here would be worse than the bug, because a threshold this
   * file invents could halt a real lecture run half way through. So the runner
   * now RESOLVES an effective budget and SAYS which one is in force at the top of
   * every run, including when the answer is "none". The value is the owner's
   * decision; being unable to miss the question is this setting's job.
   */
  workflow_budget_usd: 0,
  max_concurrent_tasks: 1,
  max_concurrent_tasks_enabled: true,
  // Global cap on simultaneously-running worktree threads (Workspaces Mission
  // Control). Consumed by ThreadManager._maxParallel().
  max_parallel_threads: 3,
  // Whether a General Manager chat's `spend` capability calls make a confirm card.
  // OFF by owner decision (2026-11-03, docs/plans/2026-11-02-gm-super-agent-router.md):
  // the GM is steered by its role prompt alone. Every other caller always gets a card.
  gm_confirm_cards: false,
  // Global cap on workspace agent chats RUNNING a turn at once, across every
  // workspace. A prompt beyond it is held and started when any turn ends;
  // idle live runtimes are evicted above twice this. Consumed per call by
  // WorkspaceAgentManager._maxParallelChats().
  max_parallel_chats: 4,
  // Editor command for open-in-editor. On Windows 'code' is a .cmd shim; the
  // route spawner wraps it with cmd /c so execFile resolves it correctly.
  editor_command: 'code',
  // Nav pages hidden from the sidebar + command palette (route paths). Nav-only:
  // a hidden page is still reachable by its URL. Dashboard ('/') and Settings
  // ('/settings') can never be hidden (enforced client-side). Analytics, Agents
  // and Skills start hidden by default.
  hidden_pages: ['/analytics', '/agents', '/skills'],
  // Where a saved prompt's Run button sends it on a plain click: the chat on
  // screen ('current'), the General main chat ('general') or a new chat in the
  // current project ('new'). The Prompts page's split button stores the last pick.
  prompt_run_target: 'current',
  // A stopped terminal whose shell was interrupted (host died, reboot) restarts itself and
  // re-opens its agent: 'visible' = when its tile is on screen, 'off' = only by its buttons.
  terminal_auto_resume: 'visible',
  lock_ttl_seconds: 300,
  // How long served media in DOWNLOADS/ is kept before the hourly sweep removes
  // it (with its .json sidecar). Also the cutoff for leftover *.part files and
  // orphaned sidecars. Read by index.js and passed to sweepDownloads as hours.
  downloads_retention_days: 30,
  enable_multiagent_autodetect: true,
  enable_hierarchical_planning_default: false,
  enable_evaluation_medium_priority: false,
  evaluation_skip_keywords: [],
  enable_memory_flush: true,
  enable_agent_skill_autoinstall: false,
  default_model: null,
  claude_code_default_model: null,
  chat_model_override: null,
  // Ceiling on the role text an AGENTS/<name>.md file injects into a system
  // prompt (body only; frontmatter is config and is stripped first). Over it,
  // `core/agent-role.js` THROWS rather than truncating: the 1500-char cap this
  // replaced cut live-assistant.md to a tenth of itself on the supervisor path
  // while Live Assist read all of it, and a role severed mid-sentence keeps the
  // abilities it grants and loses the constraints that follow them.
  agent_role_max_chars: 24000,
  // Which harness + model READ a screen frame for Live Assist, resolved
  // independently of the model that then reasons about it -- a reasoning model
  // need not be able to see (the shipped default here, zen_bridge/big-pickle,
  // is declared input:["text"]). Both null = no vision stage: frames attach
  // directly if the reasoning model is vision-capable, and are refused loudly
  // if it is not. See lib/vision-config.js.
  live_assist_vision: { harness: null, model: null },
  screen_vision: { harness: null, model: null },
  // How long a whole Live Assist chunk may take -- the vision read AND the
  // reasoning turn it feeds. 5 minutes, because the case that decides it is a
  // LOCAL model on a consumer GPU under load: measured on a 1080 Ti, one turn
  // took 139.8s and a vision read alone 315.7s. The previous hardcoded 90s was
  // a hosted-model number.
  live_assist_chunk_timeout_ms: 300000,
  // Fast mode: when true, every agent surface (chat, tasks, live-assist,
  // councils, channels) gets a short "the user is in a hurry" block
  // (core/fast-mode.js), and chats drop the Rich UI hint. No model change. Interactive
  // chats may override this per-chat (both ways) via chat-store fastOverride.
  fast_mode_enabled: false,
  // What of an agent's activity is saved with each reply: tool output is NOT saved by
  // default (owner ruling 2026-09-28). Values and default live in agent-activity.js.
  chat_activity_save: DEFAULT_SAVE_LEVEL,
  // A random Bible verse under a new chat's prompt suggestions (docs/plans/2026-10-29-
  // chat-empty-state-verses.md). Book codes and translation ids are bible.helloao.org's;
  // the valid ones are lib/bible-books.js, checked by the settings validator.
  chat_verses: { enabled: true, books: ['PRO', 'ECC'], translation: 'BSB' },
  // Location sharing: when true the browser's coordinates ride EVERY chat turn
  // as a [Location] block, so a spoken "what's near me" works hands-free. The
  // accuracy radius always travels with them -- a desktop has no GPS and its
  // network fix can be tens of km wide while looking identical on the wire.
  // Server-wide rather than per-browser on purpose: localStorage is per ORIGIN
  // and this app answers on four addresses, which is how the barge-in flag came
  // to hold four disagreeing copies on one laptop.
  location_enabled: false,
  // Audio feedback: play a short beep when a chat reply finishes streaming, so
  // the user can look away and be alerted when the answer is ready. Server-wide
  // (one value for every browser/device), default ON. Applies to the main agent
  // chat and the workspace agent chat.
  chime_on_finish_enabled: true,
  // TTS synthesis dtype for the kokoro worker pool. fp32 (default) is measured
  // ~6x faster and ~140x less jittery than q8 on x86 CPU (int8 ONNX kernels are
  // poorly optimized), fixing both TTS latency and run-to-run non-determinism.
  // One of: fp32 | fp16 | q8 | q4 | q4f16. Applied via TTS_DTYPE env by the
  // server before ttsService.start() (see index.js).
  tts_dtype: 'fp32',
  // Minutes a warm kokoro pool may sit unused before it is released. The worker
  // holds ~700 MB resident and used to live until the process exited, on a box
  // that runs several other servers. 0 keeps it resident forever (the old
  // behaviour). The cost of a release is one cold model load on the next reply,
  // which is why this is a setting rather than a constant. Default 0 (never
  // release): measured cost of staying warm is ~740 MB reserved RAM, 0 CPU idle,
  // 0 VRAM.
  tts_idle_shutdown_min: 0,
  compaction_enabled: true,
  compaction_threshold_pct: 85,
  compaction_keep_recent_tokens: 20000,
  // THE definition of what a profile injects. bootstrap-context.js imports this
  // rather than keeping its own copy, because the two DID diverge and the client
  // fallback in SettingsPage.tsx had already dropped learnings.md silently.
  //
  // `full` used to also carry MEMORY/system-overview.md and
  // MEMORY/knowledge/personal/learnings.md. Both were removed on 2026-09-16:
  // system-overview.md was hand-written and wrong in five checked places, and is
  // replaced by the GENERATED MEMORY/APP-MAP.md (scripts/gen-app-map.mjs), which
  // cannot drift. learnings.md is a 76 KB file that was being spliced to an 8 KB
  // head-and-tail on EVERY turn; memory_search already indexes all of it, so it
  // is now pulled on demand instead of paid for unconditionally.
  context_profiles: {
    full:  { files: ['MEMORY/SOUL.md', 'MEMORY/core.md', 'MEMORY/APP-MAP.md'] },
    light: { files: ['MEMORY/SOUL.md'] },
    none:  { files: [] },
  },
  context_defaults: {
    task: 'full',
    task_self: 'light',
    chat: 'full',
    live_assist: 'light',
    council: 'none',
    ralph: 'none',
    subagent: 'light',
  },
  // --- Subagent Spawning ---
  subagents_enabled: false,
  subagents_in_tasks: true,
  subagents_in_chat: false,
  subagents_in_ralph: false,
  subagents_in_council: false,
  subagents_max: 3,
  subagents_max_steps: 15,
  subagents_use_parent_model: true,
  subagents_timeout_minutes: 15,
  // --- Factory AI Missions ---
  factory_enable_auto_decompose: true,
  // The four chat FACTORY stages default OFF (2026-08-02). `mergeFactoryConfig`
  // (factory-pipeline.js) is called ONLY from chat (chat.js:263, :561), so with these
  // true every chat prompt on a root that never mentions them ran four extra stages --
  // "reply with the word PONG" triggered TACTICAL step decomposition and a subagent
  // spawn. THIS is the switch: a fallback argument in mergeFactoryConfig can never
  // fire, because readAdvancedSettings spreads DEFAULT_SETTINGS (file-ops.js:15) so
  // the key is never undefined. No supervisor or task path reads these four.
  factory_enable_pre_execution_planning: false,
  factory_enable_multiagent_injection: false,
  factory_enable_evaluation: false,
  factory_enable_model_per_role: false,
  factory_orchestrator_model: null,
  factory_worker_model: null,
  factory_validator_model: null,
  // Chat Skill Extract: ON since 2026-10-02 -- a one-line, once-per-chat offer riding
  // the turn text (core/skill-suggest.js), no extra model call. Not a factory stage.
  factory_enable_skill_extraction: true,
  factory_enable_checkpoints: false,
  factory_enable_steering: true,
  factory_enable_progress_ui: true,
  knowledge_graph: {
    enabled: true,
    auto_inject: {
      task: false,
      chat: false,
      live_assist: false,
      council: false,
      subagent: false,
    },
    auto_inject_max_entities: 5,
    auto_inject_max_relationships: 10,
    tools_enabled: {
      task: true,
      chat: true,
      live_assist: true,
      council: false,
      subagent: false,
    },
    llm_enrichment_enabled: true,
    llm_enrichment_model: null,
    extraction_on_sync: 'rule',
  },
  // Recency half-life (days) for entity-graph ranking. graphSearch multiplies
  // each fused entity score by 0.5 + 0.5*exp(-ageDays / halflife), so an entity
  // older than the half-life keeps at least half its score (never vanishes).
  // Consumed by the memory routes, which thread it into graphSearch.
  memory_recency_halflife_days: 90,
  // --- Memory index sync ---
  // Master kill switch for the chokidar watcher on MEMORY/. When 'off',
  // the watcher does not start and no automatic sync runs after file
  // changes. .search() / .graphSearch() still trigger sync on demand
  // (lazy first-use), so memory tools keep working. Use POST
  // /api/memory/sync to force a refresh.
  // Persisted in CONFIG/advanced-settings.json so the choice survives
  // server restarts.
  memory_index: {
    auto_sync: 'on', // 'on' | 'off'
  },
  self_evolution: {
    enabled: true,
    max_insights: 50,
    max_insight_age_days: 90,
    // Insight pruning is WIRED (supervisor calls pruneInsights after each task
    // reflection) but OFF by default. Turning this on DELETES insights: the live
    // store is far above max_insights, so the first enabled run removes a lot.
    prune_enabled: false,
    insight_injection_max_chars: 1500,
    insight_injection_max_results: 5,
    reflection_timeout_ms: 180000,
    reflect_min_priority: 'Medium',
    auto_inject: {
      task: false,
      chat: false,
      live_assist: false,
      council: false,
      subagent: false,
    },
    tools_enabled: {
      task: true,
      chat: true,
      live_assist: true,
      council: false,
      subagent: false,
    },
    // No `ralph` context: the per-iteration ralph reflection was removed
    // 2026-08-06 (its output was discarded and it wrote into global MEMORY/).
    // A loop's lessons live in its own guardrails.md / progress.md.
    reflect_contexts: {
      task: true,
      chat: false,
      live_assist: false,
    },
    user_learning_enabled: true,
  },
};
