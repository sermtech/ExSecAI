import { useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getVoiceConfig, updateVoiceConfig,
  type VoiceConfig, type VoiceConfigPatch,
} from '../lib/api/voice';
import { buildMigrationPatch, MIGRATION_MARKER } from '../lib/voiceSettingsMigration';
import {
  VOICE_INPUT_DEFAULTS, VOICE_WAKE_DEFAULTS, VOICE_ENDPOINT_DEFAULTS,
  VOICE_OUTPUT_DEFAULTS, VOICE_CAPTURE_DEFAULTS, VOICE_ROUTING_DEFAULTS,
  VOICE_TERMINAL_DEFAULTS, VOICE_DESK_DEFAULTS, VOICE_LANGUAGE_DEFAULT, VOICE_DEFAULT_STT_MODEL,
} from '../lib/voiceDefaults';
import { useToast } from './useToast';

/**
 * Optimistic default used until the GET resolves. It must be the FULL shape,
 * because consumers read config.input/output directly and a first mic press
 * before the fetch lands still has to send a valid config. Values mirror the
 * server's own defaults (scripts/core/voice-config.js VOICE_DEFAULTS).
 */
const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  language: VOICE_LANGUAGE_DEFAULT,
  model: VOICE_DEFAULT_STT_MODEL,
  input: VOICE_INPUT_DEFAULTS,
  wake: VOICE_WAKE_DEFAULTS,
  endpoint: VOICE_ENDPOINT_DEFAULTS,
  output: VOICE_OUTPUT_DEFAULTS,
  capture: VOICE_CAPTURE_DEFAULTS,
  routing: VOICE_ROUTING_DEFAULTS,
  terminal: VOICE_TERMINAL_DEFAULTS,
  desk: VOICE_DESK_DEFAULTS,
};

/**
 * Read/write the server Voice config (GET/PUT /api/voice) -- the single source
 * of truth for every voice setting. Replaces the three localStorage stores that
 * had diverged; a user's existing choices are carried over ONCE on first load
 * (see lib/voiceSettingsMigration.ts).
 *
 * Server-owned state also means settings are shared between the desktop and the
 * phone, and every instance of this hook stays in sync automatically because
 * react-query shares one cache entry for the ['voice'] key -- which is what the
 * old Phoenix store needed a bespoke window CustomEvent to achieve.
 */
/** The server's own words for a refused save: its JSON `error`/`message`, else the error text. */
export function voiceSaveRefusal(err: unknown): string {
  const body = (err as { body?: { error?: unknown; message?: unknown } } | null)?.body;
  const text = [body?.error, body?.message].find((v) => typeof v === 'string');
  return typeof text === 'string' ? text : err instanceof Error ? err.message : String(err);
}

export function useVoiceConfig() {
  const qc = useQueryClient();
  const { showToast } = useToast();

  const query = useQuery({ queryKey: ['voice'], queryFn: getVoiceConfig });

  const mutation = useMutation({
    mutationFn: (patch: VoiceConfigPatch) => updateVoiceConfig(patch),
    onSuccess: (data) => qc.setQueryData(['voice'], data),
    onError: (err: unknown) =>
      showToast('error', `Save voice settings failed: ${(err as Error).message || 'Unknown error'}`),
  });

  // --- one-time migration of the legacy browser stores ---------------------
  const migratedRef = useRef(false);
  useEffect(() => {
    if (migratedRef.current) return;
    if (!query.data) return;                     // wait for real server state
    let patch: VoiceConfigPatch | null = null;
    try {
      patch = buildMigrationPatch((k) => localStorage.getItem(k));
    } catch {
      return;                                    // localStorage unavailable
    }
    if (!patch) {
      migratedRef.current = true;
      return;
    }
    migratedRef.current = true;
    updateVoiceConfig(patch)
      .then((data) => {
        qc.setQueryData(['voice'], data);
        // Mark ONLY on success: a failed migration should be retried on the next
        // load rather than silently losing the user's settings.
        try { localStorage.setItem(MIGRATION_MARKER, '1'); } catch { /* quota */ }
      })
      .catch(() => { migratedRef.current = false; });
  }, [query.data, qc]);

  const config = query.data ?? DEFAULT_VOICE_CONFIG;

  return {
    config,
    language: config.language,
    model: config.model,
    input: config.input,
    wake: config.wake,
    endpoint: config.endpoint,
    output: config.output,
    capture: config.capture,
    routing: config.routing,
    terminal: config.terminal,
    desk: config.desk,
    isLoading: query.isLoading,
    /** Save any subset; the server merges, so send only what changed. */
    update: (patch: VoiceConfigPatch) => mutation.mutate(patch),
    /**
     * The same save as `update` (same PUT, same cache write, same error toast),
     * for a caller that must ACT on a refusal: the promise rejects with an Error
     * whose message is the server's own words (its 400 body), so the Settings
     * row and the spoken "bind" command can say exactly why a change was refused.
     */
    save: (patch: VoiceConfigPatch) => mutation.mutateAsync(patch).catch((err: unknown) => {
      throw new Error(voiceSaveRefusal(err));
    }),
    setLanguage: (language: string) => mutation.mutate({ language }),
  };
}
