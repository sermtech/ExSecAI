/**
 * Which fields each block of the Settings page saves (calm redesign fix SET-02,
 * 2026-10-27).
 *
 * The general advanced-settings form is drawn by eleven blocks in five sections,
 * and its Save used to send ALL of it: an edit in one section was written by a
 * Save pressed in another. Each block now takes `general.slice(<its keys>)`,
 * whose `update` is typed to those keys and whose `save` sends only them, so a
 * block cannot edit a field it does not save. One field is shown twice on
 * purpose -- "Evaluate medium priority" is a switch under Advanced and the
 * Medium row under Evaluation -- and so sits in both slices.
 *
 * "Insights per prompt" (Context and memory) is a key of the self_evolution
 * OBJECT, which the server replaces whole; it is a slice of that form, and the
 * Self-evolution section saves the rest.
 */
import type { SettingsConfig } from '../../lib/types';
import type { GENERAL_FORM_EXCLUDED_KEYS } from '../../lib/settings-payload';
import type { SelfEvolutionForm } from './useSettingsPageForms';
import { PIPELINE_STAGES, FACTORY_ROLES } from './factoryStages';

/** The supervisor switches under Budget > Advanced, in display order. */
export const ADVANCED_FEATURE_TOGGLES = [
  { key: 'enable_multiagent_autodetect', label: 'Multi-agent auto-detection', description: 'Automatically detect multi-agent keywords' },
  { key: 'enable_hierarchical_planning_default', label: 'Hierarchical planning default', description: 'Enable by default for complex tasks' },
  { key: 'enable_evaluation_medium_priority', label: 'Evaluate medium priority', description: 'Also evaluate medium priority tasks' },
  { key: 'enable_memory_flush', label: 'Post-task memory flush', description: 'Save task insights to daily memory log after High/Medium tasks' },
  { key: 'enable_agent_skill_autoinstall', label: 'Agent skill auto-install', description: 'Allow agents to search and install ClawHub skills during task execution (default: off)' },
] as const satisfies readonly { key: keyof SettingsConfig; label: string; description: string }[];

/** A key a Settings block may save: never one owned by a live control elsewhere
 *  (the chat model pin, the Fast toggle -- lib/settings-payload.ts), so no
 *  block's Save can revert it. Enforced by the type of GENERAL_SLICES. */
type BlockKey = Exclude<keyof SettingsConfig, (typeof GENERAL_FORM_EXCLUDED_KEYS)[number]>;

export const GENERAL_SLICES = {
  defaultModel: ['default_model'],
  claudeCodeModel: ['claude_code_default_model'],
  chatHarness: ['chat_backend'],
  compaction: ['compaction_enabled', 'compaction_threshold_pct', 'compaction_keep_recent_tokens'],
  contextProfiles: ['context_profiles', 'context_defaults'],
  dailyBudget: ['daily_cost_budget_enabled', 'daily_cost_budget_usd'],
  advanced: [
    'max_concurrent_tasks_enabled', 'max_concurrent_tasks', 'max_parallel_threads', 'max_parallel_chats',
    'lock_ttl_seconds', ...ADVANCED_FEATURE_TOGGLES.map(t => t.key),
  ],
  evaluation: ['enable_evaluation_medium_priority', 'evaluation_skip_keywords'],
  corePipeline: PIPELINE_STAGES.map(s => s.key),
  modelPerRole: ['factory_enable_model_per_role', ...FACTORY_ROLES.map(r => r.key)],
  intelligence: ['factory_enable_skill_extraction', 'factory_enable_progress_ui'],
} as const satisfies Record<string, readonly BlockKey[]>;

export const INSIGHTS_KEYS = ['insight_injection_max_results'] as const satisfies readonly (keyof SelfEvolutionForm)[];

/** Every self_evolution field the Self-evolution section draws (all but Insights per prompt). */
export const SELF_EVOLUTION_KEYS = [
  'enabled', 'max_insights', 'max_insight_age_days', 'insight_injection_max_chars',
  'reflect_min_priority', 'reflection_timeout_ms', 'auto_inject', 'tools_enabled',
  'reflect_contexts', 'user_learning_enabled',
] as const satisfies readonly (keyof SelfEvolutionForm)[];

/** Fails to compile when a self_evolution field is drawn by neither slice. */
type AssertNever<T extends never> = T;
export type SelfEvolutionKeysComplete = AssertNever<
  Exclude<keyof SelfEvolutionForm, (typeof SELF_EVOLUTION_KEYS)[number] | (typeof INSIGHTS_KEYS)[number]>
>;
