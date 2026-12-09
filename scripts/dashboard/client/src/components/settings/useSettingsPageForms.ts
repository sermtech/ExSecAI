/**
 * Every form the Settings page edits, owned at PAGE level.
 *
 * The page shows one section (phone) or one group of sections (desktop) at a
 * time, so a section unmounts when the user moves on. Holding the forms here,
 * not in the sections, means an unsaved edit survives a trip to another section
 * -- the old tabs behaved the same way, and the Telegram form (which used to be
 * saved by the page header) depended on it.
 *
 * Two forms are SHARED by several sections, as they were by several cards:
 *  - `general` holds the advanced settings (models, compaction, context
 *    profiles, budget, concurrency, feature flags, evaluation, task factory).
 *    Each block draws a `slice` of it and its Save sends ONLY that slice's
 *    fields (formSlices.ts) -- a Save never writes an edit made elsewhere.
 *  - `selfEvolution` is the `self_evolution` object, which the server REPLACES
 *    whole (routes/system/settings.js merges top-level keys only). "Insights per
 *    prompt" in Context and memory is a slice of this same form; being a
 *    `replace` form, its save sends the last server state with that one field
 *    laid over it, so neither save wipes or commits the other's fields.
 *
 * `dirtySections` (below) is the one answer to "what is unsaved, and where",
 * read by the section nav's markers, the leave guard and the phone save bar.
 */
import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchTelegramConfig, updateTelegramConfig, testTelegramConnection,
  fetchWhatsAppConfig, updateWhatsAppConfig, testWhatsAppConnection,
  fetchSettings, updateSettings, fetchHeartbeatConfig, updateHeartbeatConfig,
  fetchThinkingLevel, updateThinkingLevel,
} from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { useSettingsForm, type FormSlice } from '../../hooks/useSettingsForm';
import { GENERAL_SLICES, INSIGHTS_KEYS, SELF_EVOLUTION_KEYS } from './formSlices';
import type { SettingsSectionId } from './settingsIndex';
import type {
  TelegramConfig, TelegramGroupSettings, WhatsAppConfig, WhatsAppGroupSettings, SettingsConfig, HeartbeatConfig,
} from '../../lib/types';

export type ContextMap = Record<string, boolean>;

/** What a single-block section needs: the whole form as one slice. */
export type FormHandle<T> = FormSlice<T, keyof T>;

/** A form several blocks draw: each takes its own `slice(keys)`. */
export type SlicedForm<T extends object> = ReturnType<typeof useSettingsForm<T>>;

export const ALL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export interface SubagentForm {
  subagents_enabled: boolean;
  subagents_in_tasks: boolean;
  subagents_in_chat: boolean;
  subagents_in_ralph: boolean;
  subagents_in_council: boolean;
  subagents_max: number;
  subagents_max_steps: number;
  subagents_use_parent_model: boolean;
  subagents_timeout_minutes: number;
  subagent_max_depth: number;
}

export interface KnowledgeGraphForm {
  enabled: boolean;
  auto_inject: ContextMap;
  tools_enabled: ContextMap;
  llm_enrichment_enabled: boolean;
  extraction_on_sync: string;
}

export interface SelfEvolutionForm {
  enabled: boolean;
  max_insights: number;
  max_insight_age_days: number;
  insight_injection_max_chars: number;
  insight_injection_max_results: number;
  reflect_min_priority: string;
  reflection_timeout_ms: number;
  auto_inject: ContextMap;
  tools_enabled: ContextMap;
  reflect_contexts: ContextMap;
  user_learning_enabled: boolean;
}

export interface WhatsAppToolsForm {
  read_enabled: boolean;
  send_enabled: boolean;
  send_rate_per_minute: number;
}

export type TestResult = { ok: boolean; message: string } | null;

interface SaveUnit { dirty: boolean; save: () => void; isPending: boolean }

/** A section with unsaved edits: one Save that commits every changed block in it. */
export interface SectionSave { save: () => void; isPending: boolean }

function useTelegramForm() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { data: config, isLoading } = useQuery({
    queryKey: ['telegram-config'],
    queryFn: fetchTelegramConfig,
  });
  const [form, setForm] = useState<TelegramConfig>({
    enabled: false,
    bot_token: '',
    allowed_user_ids: [],
    send_typing_action: true,
    groups: { allowlist: [], settings: {} },
  });
  const [dirty, setDirty] = useState(false);
  const [testResult, setTestResult] = useState<TestResult>(null);
  const [isTesting, setIsTesting] = useState(false);

  // Sync form state with loaded config
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (config) {
      setForm({
        enabled: config.enabled ?? false,
        bot_token: config.bot_token ?? '',
        allowed_user_ids: config.allowed_user_ids ?? [],
        send_typing_action: config.send_typing_action ?? true,
        groups: config.groups ?? { allowlist: [], settings: {} },
      });
    }
  }, [config]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const mutation = useMutation({
    mutationFn: (data: Partial<TelegramConfig>) => updateTelegramConfig(data),
    onSuccess: () => {
      setDirty(false);
      showToast('success', 'Settings saved. Restart the dashboard server to apply Telegram changes.');
      qc.invalidateQueries({ queryKey: ['telegram-config'] });
    },
    onError: (err: Error) => {
      showToast('error', err.message);
    },
  });

  function update(partial: Partial<TelegramConfig>) {
    setForm(prev => ({ ...prev, ...partial }));
    setDirty(true);
  }

  async function testConnection() {
    setIsTesting(true);
    setTestResult(null);
    try {
      const result = await testTelegramConnection(form.bot_token || undefined);
      if (result.ok && result.bot) {
        setTestResult({ ok: true, message: `Connected! Bot: @${result.bot.username} (${result.bot.first_name})` });
      } else {
        setTestResult({ ok: false, message: result.error || 'Connection failed' });
      }
    } catch (err) {
      setTestResult({ ok: false, message: (err as Error).message });
    }
    setIsTesting(false);
  }

  /** Returns false (and toasts why) when the id is refused. */
  function addUserId(raw: string): boolean {
    const id = parseInt(raw, 10);
    if (isNaN(id)) {
      showToast('error', 'User ID must be a number');
      return false;
    }
    if (form.allowed_user_ids.includes(id)) {
      showToast('error', 'User ID already in list');
      return false;
    }
    update({ allowed_user_ids: [...form.allowed_user_ids, id] });
    return true;
  }

  function removeUserId(id: number) {
    update({ allowed_user_ids: form.allowed_user_ids.filter(uid => uid !== id) });
  }

  function addGroup(rawId: string, name: string): boolean {
    const id = parseInt(rawId, 10);
    if (isNaN(id)) {
      showToast('error', 'Group ID must be a number (usually negative)');
      return false;
    }
    if (form.groups.allowlist.includes(id)) {
      showToast('error', 'Group ID already in list');
      return false;
    }
    const newAllowlist = [...form.groups.allowlist, id];
    const newSettings = { ...form.groups.settings };
    newSettings[String(id)] = {
      enabled: true,
      requireMention: true,
      name: name || `Group ${id}`,
    };
    update({ groups: { allowlist: newAllowlist, settings: newSettings } });
    return true;
  }

  function removeGroup(id: number) {
    const newAllowlist = form.groups.allowlist.filter(gid => gid !== id);
    const newSettings = { ...form.groups.settings };
    delete newSettings[String(id)];
    update({ groups: { allowlist: newAllowlist, settings: newSettings } });
  }

  function updateGroupSetting(groupId: string, key: keyof TelegramGroupSettings, value: boolean | string) {
    const newSettings = { ...form.groups.settings };
    newSettings[groupId] = { ...newSettings[groupId], [key]: value };
    update({ groups: { ...form.groups, settings: newSettings } });
  }

  return {
    config, isLoading, form, dirty, update,
    save: () => mutation.mutate(form), isSaving: mutation.isPending,
    testResult, isTesting, testConnection,
    addUserId, removeUserId, addGroup, removeGroup, updateGroupSetting,
  };
}
export type TelegramFormHandle = ReturnType<typeof useTelegramForm>;

const WA_NOTIFICATIONS_DEFAULT = {
  enabled: false,
  default_chat_id: null,
  notify_on_task_complete: false,
  notify_on_task_failure: false,
  notify_priorities: ['High'],
  rate_limit_per_minute: 30,
};

function useWhatsAppForm() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { data: config } = useQuery({
    queryKey: ['whatsapp-config'],
    queryFn: fetchWhatsAppConfig,
  });

  const [form, setForm] = useState<WhatsAppConfig>({
    enabled: false,
    session_path: 'CONFIG/whatsapp-session',
    allowed_user_ids: [],
    send_typing_action: true,
    groups: { allowlist: [], settings: {} },
    notifications: { ...WA_NOTIFICATIONS_DEFAULT },
  });
  const [dirty, setDirty] = useState(false);
  const [testResult, setTestResult] = useState<TestResult>(null);
  const [isTesting, setIsTesting] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (config) {
      setForm({
        enabled: config.enabled ?? false,
        session_path: config.session_path ?? 'CONFIG/whatsapp-session',
        allowed_user_ids: config.allowed_user_ids ?? [],
        send_typing_action: config.send_typing_action ?? true,
        groups: config.groups ?? { allowlist: [], settings: {} },
        notifications: config.notifications ?? { ...WA_NOTIFICATIONS_DEFAULT },
      });
    }
  }, [config]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const mutation = useMutation({
    mutationFn: (data: Partial<WhatsAppConfig>) => updateWhatsAppConfig(data),
    onSuccess: () => {
      setDirty(false);
      showToast('success', 'WhatsApp settings saved. Restart the dashboard server to apply changes.');
      qc.invalidateQueries({ queryKey: ['whatsapp-config'] });
    },
    onError: (err: Error) => showToast('error', err.message),
  });

  function update(partial: Partial<WhatsAppConfig>) {
    setForm(prev => ({ ...prev, ...partial }));
    setDirty(true);
  }

  function updateNotifications(partial: Partial<NonNullable<WhatsAppConfig['notifications']>>) {
    setForm(prev => ({ ...prev, notifications: { ...prev.notifications!, ...partial } }));
    setDirty(true);
  }

  async function testConnection() {
    setIsTesting(true);
    setTestResult(null);
    try {
      const result = await testWhatsAppConnection();
      if (result.ok && result.connection) {
        const conn = result.connection;
        setTestResult({ ok: conn.connected, message: conn.message });
      } else {
        setTestResult({ ok: false, message: result.error || 'Connection check failed' });
      }
    } catch (err) {
      setTestResult({ ok: false, message: (err as Error).message });
    }
    setIsTesting(false);
  }

  function addUserId(raw: string): boolean {
    const phone = raw.trim();
    if (!phone) return false;
    if (form.allowed_user_ids.includes(phone)) {
      showToast('error', 'Phone number already in list');
      return false;
    }
    update({ allowed_user_ids: [...form.allowed_user_ids, phone] });
    return true;
  }

  function removeUserId(phone: string) {
    update({ allowed_user_ids: form.allowed_user_ids.filter(p => p !== phone) });
  }

  function addGroup(rawJid: string, name: string): boolean {
    const jid = rawJid.trim();
    if (!jid) return false;
    if (form.groups.allowlist.includes(jid)) {
      showToast('error', 'Group already in list');
      return false;
    }
    const newAllowlist = [...form.groups.allowlist, jid];
    const newSettings = { ...form.groups.settings };
    newSettings[jid] = { enabled: true, requireMention: true, name: name || jid };
    update({ groups: { allowlist: newAllowlist, settings: newSettings } });
    return true;
  }

  function removeGroup(jid: string) {
    const newAllowlist = form.groups.allowlist.filter(g => g !== jid);
    const newSettings = { ...form.groups.settings };
    delete newSettings[jid];
    update({ groups: { allowlist: newAllowlist, settings: newSettings } });
  }

  function updateGroupSetting(jid: string, key: keyof WhatsAppGroupSettings, value: boolean | string) {
    const newSettings = { ...form.groups.settings };
    newSettings[jid] = { ...newSettings[jid], [key]: value };
    update({ groups: { ...form.groups, settings: newSettings } });
  }

  return {
    config, form, dirty, update, updateNotifications,
    save: () => mutation.mutate(form), isSaving: mutation.isPending,
    testResult, isTesting, testConnection,
    addUserId, removeUserId, addGroup, removeGroup, updateGroupSetting,
  };
}
export type WhatsAppFormHandle = ReturnType<typeof useWhatsAppForm>;

export function useSettingsPageForms() {
  const qc = useQueryClient();
  const { showToast } = useToast();

  const { data: settingsData, isLoading: settingsLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
  });

  const general = useSettingsForm<SettingsConfig, SettingsConfig>({
    initial: {
      daily_cost_budget_usd: 10.0,
      daily_cost_budget_enabled: true,
      max_concurrent_tasks: 1,
      max_concurrent_tasks_enabled: true,
      max_parallel_threads: 3,
      max_parallel_chats: 4,
      lock_ttl_seconds: 300,
      enable_multiagent_autodetect: true,
      enable_hierarchical_planning_default: false,
      enable_evaluation_medium_priority: false,
      evaluation_skip_keywords: [],
      enable_memory_flush: true,
      enable_agent_skill_autoinstall: false,
      default_model: null,
      chat_model_override: null,
      compaction_enabled: true,
      compaction_threshold_pct: 85,
      compaction_keep_recent_tokens: 20000,
    },
    source: settingsData,
    extract: (data) => data,
    // A save sends only the fields its block changed. Keys owned by live
    // controls elsewhere (chat panel model picker, top-bar Fast toggle) cannot
    // be in a block's slice (formSlices.ts, by type), so no save reverts them.
    mode: 'patch',
    mutationFn: (patch) => updateSettings(patch),
    invalidate: [['settings']],
    successMsg: 'Settings saved.',
  });

  const subagents = useSettingsForm<SubagentForm, SettingsConfig>({
    initial: {
      subagents_enabled: false,
      subagents_in_tasks: true,
      subagents_in_chat: false,
      subagents_in_ralph: false,
      subagents_in_council: false,
      subagents_max: 3,
      subagents_max_steps: 15,
      subagents_use_parent_model: true,
      subagents_timeout_minutes: 15,
      subagent_max_depth: 2,
    },
    source: settingsData,
    extract: (data, prev) => ({
      subagents_enabled: data.subagents_enabled ?? prev.subagents_enabled,
      subagents_in_tasks: data.subagents_in_tasks ?? prev.subagents_in_tasks,
      subagents_in_chat: data.subagents_in_chat ?? prev.subagents_in_chat,
      subagents_in_ralph: data.subagents_in_ralph ?? prev.subagents_in_ralph,
      subagents_in_council: data.subagents_in_council ?? prev.subagents_in_council,
      subagents_max: data.subagents_max ?? prev.subagents_max,
      subagents_max_steps: data.subagents_max_steps ?? prev.subagents_max_steps,
      subagents_use_parent_model: data.subagents_use_parent_model ?? prev.subagents_use_parent_model,
      subagents_timeout_minutes: data.subagents_timeout_minutes ?? prev.subagents_timeout_minutes,
      subagent_max_depth: data.subagent_max_depth ?? prev.subagent_max_depth,
    }),
    mode: 'patch',
    mutationFn: (patch) => updateSettings(patch),
    invalidate: [['settings']],
    successMsg: 'Subagent settings saved.',
  });

  const knowledgeGraph = useSettingsForm<KnowledgeGraphForm, NonNullable<SettingsConfig['knowledge_graph']>>({
    initial: {
      enabled: true,
      auto_inject: { task: false, chat: false, live_assist: false, council: false, subagent: false },
      tools_enabled: { task: true, chat: true, live_assist: true, council: false, subagent: false },
      llm_enrichment_enabled: true,
      extraction_on_sync: 'rule',
    },
    source: settingsData?.knowledge_graph,
    extract: (kg, prev) => ({
      enabled: kg.enabled ?? prev.enabled,
      auto_inject: { ...prev.auto_inject, ...(kg.auto_inject || {}) },
      tools_enabled: { ...prev.tools_enabled, ...(kg.tools_enabled || {}) },
      llm_enrichment_enabled: kg.llm_enrichment_enabled ?? prev.llm_enrichment_enabled,
      extraction_on_sync: kg.extraction_on_sync ?? prev.extraction_on_sync,
    }),
    mode: 'replace',
    mutationFn: (data) => updateSettings({ knowledge_graph: data } as Partial<SettingsConfig>),
    invalidate: [['settings']],
    successMsg: 'Knowledge Graph settings saved.',
  });

  const selfEvolution = useSettingsForm<SelfEvolutionForm, NonNullable<SettingsConfig['self_evolution']>>({
    initial: {
      enabled: true,
      max_insights: 50,
      max_insight_age_days: 90,
      insight_injection_max_chars: 1500,
      insight_injection_max_results: 5,
      reflect_min_priority: 'Medium',
      reflection_timeout_ms: 180000,
      auto_inject: { task: false, chat: false, live_assist: false, council: false, subagent: false },
      tools_enabled: { task: true, chat: true, live_assist: true, council: false, subagent: false },
      reflect_contexts: { task: true, chat: false, live_assist: false },
      user_learning_enabled: true,
    },
    source: settingsData?.self_evolution,
    extract: (se, prev) => ({
      enabled: se.enabled ?? prev.enabled,
      max_insights: se.max_insights ?? prev.max_insights,
      max_insight_age_days: se.max_insight_age_days ?? prev.max_insight_age_days,
      insight_injection_max_chars: se.insight_injection_max_chars ?? prev.insight_injection_max_chars,
      insight_injection_max_results: se.insight_injection_max_results ?? prev.insight_injection_max_results,
      reflect_min_priority: se.reflect_min_priority ?? prev.reflect_min_priority,
      reflection_timeout_ms: se.reflection_timeout_ms ?? prev.reflection_timeout_ms,
      auto_inject: { ...prev.auto_inject, ...(se.auto_inject || {}) },
      tools_enabled: { ...prev.tools_enabled, ...(se.tools_enabled || {}) },
      reflect_contexts: { ...prev.reflect_contexts, ...(se.reflect_contexts || {}) },
      user_learning_enabled: se.user_learning_enabled ?? prev.user_learning_enabled,
    }),
    mode: 'replace',
    mutationFn: (data) => updateSettings({ self_evolution: data } as Partial<SettingsConfig>),
    invalidate: [['settings']],
    successMsg: 'Self-Evolution settings saved.',
  });

  // WhatsApp agent tools. Separate from the CHANNEL config (which decides
  // whether the bot answers messages); these decide whether the AGENT can read
  // the archive and send from the owner's number. Both default off, and the
  // send gate is deliberately not implied by the read gate.
  const whatsappTools = useSettingsForm<WhatsAppToolsForm, NonNullable<SettingsConfig['whatsapp_tools']>>({
    initial: { read_enabled: false, send_enabled: false, send_rate_per_minute: 10 },
    source: settingsData?.whatsapp_tools,
    extract: (wt, prev) => ({
      read_enabled: wt.read_enabled ?? prev.read_enabled,
      send_enabled: wt.send_enabled ?? prev.send_enabled,
      send_rate_per_minute: wt.send_rate_per_minute ?? prev.send_rate_per_minute,
    }),
    mode: 'replace',
    mutationFn: (data) => updateSettings({ whatsapp_tools: data } as Partial<SettingsConfig>),
    invalidate: [['settings']],
    successMsg: 'WhatsApp agent tool settings saved.',
  });

  // Thinking level (Pi SDK): saves immediately, no form.
  const { data: thinkingData } = useQuery({
    queryKey: ['thinking-level'],
    queryFn: fetchThinkingLevel,
  });
  const thinkingMutation = useMutation({
    mutationFn: (level: string) => updateThinkingLevel(level),
    onSuccess: () => {
      showToast('success', 'Thinking level saved.');
      qc.invalidateQueries({ queryKey: ['thinking-level'] });
    },
    onError: (err: Error) => showToast('error', err.message),
  });
  const thinking = {
    level: thinkingData?.level ?? 'medium',
    available: thinkingData?.available ?? ['off', 'minimal', 'low', 'medium', 'high', 'unlimited'],
    set: (level: string) => thinkingMutation.mutate(level),
    isPending: thinkingMutation.isPending,
  };

  const { data: heartbeatData } = useQuery({
    queryKey: ['heartbeat-config'],
    queryFn: fetchHeartbeatConfig,
  });
  const heartbeat = useSettingsForm<HeartbeatConfig, HeartbeatConfig>({
    initial: {
      enabled: true,
      interval_minutes: 30,
      active_hours_start: '07:00',
      active_hours_end: '20:00',
      active_days: [...ALL_DAYS],
      status: 'Completed',
      lastRun: null,
    },
    source: heartbeatData,
    extract: (data) => data,
    mode: 'patch',
    mutationFn: (patch) => updateHeartbeatConfig(patch),
    invalidate: [['heartbeat-config']],
    successMsg: 'Heartbeat settings saved.',
  });

  const telegram = useTelegramForm();
  const whatsapp = useWhatsAppForm();

  // What each section holds unsaved, as the Saves it would take to commit it.
  // ONE map, read by the nav's unsaved markers, the leave guard and the phone
  // save bar, so the three cannot disagree about what is unsaved.
  const keyed = <T extends object>(f: SlicedForm<T>, keys: readonly (keyof T)[]): SaveUnit => ({
    dirty: f.isDirty(keys), save: () => f.saveDirty(keys), isPending: f.isSaving(keys),
  });
  const whole = (f: { dirty: boolean; save: () => void }, isPending: boolean): SaveUnit => ({
    dirty: f.dirty, save: f.save, isPending,
  });
  const S = GENERAL_SLICES;
  const units: Partial<Record<SettingsSectionId, SaveUnit[]>> = {
    models: [keyed(general, [...S.defaultModel, ...S.claudeCodeModel, ...S.compaction])],
    context: [keyed(general, S.contextProfiles), keyed(selfEvolution, INSIGHTS_KEYS)],
    budget: [keyed(general, [...S.dailyBudget, ...S.advanced]), whole(heartbeat, heartbeat.mutation.isPending)],
    evaluation: [keyed(general, S.evaluation)],
    factory: [keyed(general, [...S.corePipeline, ...S.modelPerRole, ...S.intelligence])],
    telegram: [whole(telegram, telegram.isSaving)],
    whatsapp: [whole(whatsapp, whatsapp.isSaving), whole(whatsappTools, whatsappTools.mutation.isPending)],
    subagents: [whole(subagents, subagents.mutation.isPending)],
    'knowledge-graph': [whole(knowledgeGraph, knowledgeGraph.mutation.isPending)],
    'self-evolution': [keyed(selfEvolution, SELF_EVOLUTION_KEYS)],
  };
  const sectionSaves: Partial<Record<SettingsSectionId, SectionSave>> = {};
  for (const [id, list] of Object.entries(units) as [SettingsSectionId, SaveUnit[]][]) {
    if (!list.some(u => u.dirty)) continue;
    sectionSaves[id] = {
      save: () => { for (const u of list) if (u.dirty) u.save(); },
      isPending: list.some(u => u.isPending),
    };
  }

  return {
    settingsData,
    isLoading: telegram.isLoading || settingsLoading,
    general, subagents, knowledgeGraph, selfEvolution, whatsappTools,
    thinking, heartbeat, telegram, whatsapp,
    /** Sections with unsaved edits (absent = nothing unsaved), each with the Save that commits them. */
    sectionSaves,
  };
}
export type SettingsPageForms = ReturnType<typeof useSettingsPageForms>;
