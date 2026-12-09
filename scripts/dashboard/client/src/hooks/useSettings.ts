import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchGlobalGuardrails, updateGlobalGuardrails, fetchSettings, updateSettings } from '../lib/api';
import type { SettingsConfig } from '../lib/types';
import { useToast } from './useToast';
import { DEFAULT_CHAT_ACTIVITY_SAVE, type ChatActivitySaveLevel } from '../lib/agent-activity-types';
import type { PromptRunTarget } from '../lib/prompt-run-target';

// Shares the ['settings'] cache key with SettingsPage, so saving settings there
// invalidates this query and the sidebar/palette re-filter live (no reload).
export function useSettings() {
  return useQuery<SettingsConfig>({ queryKey: ['settings'], queryFn: fetchSettings });
}

const SETTINGS_KEY = ['settings'] as const;

/**
 * One server setting read through the shared ['settings'] cache and written
 * optimistically: the UI flips at once, then reconciles against the server on
 * settle (rolled back on error). Server-wide -- every browser and device sees
 * one value -- unlike per-origin localStorage.
 */
function useOptimisticSetting<K extends keyof SettingsConfig>(key: K) {
  const qc = useQueryClient();
  const { data } = useSettings();
  const mutation = useMutation({
    mutationFn: (next: SettingsConfig[K]) => updateSettings({ [key]: next } as Partial<SettingsConfig>),
    onMutate: async (next: SettingsConfig[K]) => {
      await qc.cancelQueries({ queryKey: SETTINGS_KEY });
      const prev = qc.getQueryData<SettingsConfig>(SETTINGS_KEY);
      if (prev) qc.setQueryData<SettingsConfig>(SETTINGS_KEY, { ...prev, [key]: next });
      return { prev };
    },
    onError: (_err, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(SETTINGS_KEY, ctx.prev);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: SETTINGS_KEY });
    },
  });
  return { value: data?.[key], set: (next: SettingsConfig[K]) => mutation.mutate(next) };
}

/**
 * The audio-feedback chime toggle, backed by the SERVER setting
 * chime_on_finish_enabled (advanced-settings.json). The modal toggle, both
 * chat-header bells, and the turn-end consumers all see one value and
 * re-render together when it changes. Defaults ON when unset.
 */
export function useChimeSetting(): { enabled: boolean; setEnabled: (next: boolean) => void; toggle: () => void } {
  const { value, set } = useOptimisticSetting('chime_on_finish_enabled');
  const enabled = value ?? true;
  return { enabled, setEnabled: set, toggle: () => set(!enabled) };
}

/**
 * The `chat_activity_save` setting (see lib/agent-activity-types.ts): what of an
 * agent's activity is written to disk with each reply. Unset reads as the
 * default, 'steps'.
 */
/**
 * Settings > Chat > "Resume terminals after a restart": the server setting
 * `terminal_auto_resume`. `value` is undefined only until settings load; the server's
 * DEFAULT_SETTINGS always supplies it, so there is no client-side default to drift.
 */
export function useTerminalAutoResumeSetting() {
  return useOptimisticSetting('terminal_auto_resume');
}

export function useChatActivitySave(): { level: ChatActivitySaveLevel; setLevel: (next: ChatActivitySaveLevel) => void } {
  const { value, set } = useOptimisticSetting('chat_activity_save');
  return { level: value ?? DEFAULT_CHAT_ACTIVITY_SAVE, setLevel: set };
}

/**
 * A new chat's Bible verse (`chat_verses`; docs/plans/2026-10-29-chat-empty-state-verses.md),
 * read by the verse itself, the chat menu's switch and Settings > Chat. `value` is
 * undefined only until settings load: the server's DEFAULT_SETTINGS always supplies it,
 * so there is no client-side default to drift from it.
 */
export function useChatVersesSetting() {
  return useOptimisticSetting('chat_verses');
}

/**
 * Where a saved prompt's Run button sends it on a plain click
 * (`prompt_run_target`; lib/prompt-run-target.ts). The Prompts page's split
 * button writes the last pick here. Unset reads as 'current', the server default.
 */
export function usePromptRunTarget(): { target: PromptRunTarget; setTarget: (next: PromptRunTarget) => void } {
  const { value, set } = useOptimisticSetting('prompt_run_target');
  return { target: value ?? 'current', setTarget: set };
}

const GLOBAL_GUARDRAILS_KEY = ['global-guardrails'] as const;

export function useGlobalGuardrails() {
  return useQuery({
    queryKey: GLOBAL_GUARDRAILS_KEY,
    queryFn: fetchGlobalGuardrails,
  });
}

export function useUpdateGlobalGuardrails() {
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: (content: string) => updateGlobalGuardrails(content),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: GLOBAL_GUARDRAILS_KEY });
      showToast('success', 'Global guardrails updated');
    },
    onError: (error: Error) => {
      showToast('error', error.message || 'Failed to update global guardrails');
    },
  });
}
