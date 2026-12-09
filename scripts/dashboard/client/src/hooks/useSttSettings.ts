import { useCallback } from 'react';
import { useVoiceConfig } from './useVoiceConfig';
import { sttFromConfig, sttPatch } from '../lib/voiceSettingsAdapters';
import { VOICE_INPUT_DEFAULTS } from '../lib/voiceDefaults';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// The app runs a single STT engine: the server does inference (server-stt).
// EngineId is a one-member type kept only so the capture hook and its consumers
// have a stable name to reference; it is never user-selectable and there is no
// engine picker anywhere. The former client-side ONNX / Chrome-native engines
// have been removed.
export type EngineId = 'server-stt';

export type VadMode = 'auto' | 'push-to-talk';
export type OutputMode = 'dictation' | 'auto-send';

export interface SttSettings {
  // Basic. engineId is pinned to 'server-stt' (server does inference); it is
  // never surfaced as a choice. Language + the resolved STT model live in the
  // server Voice config (/api/voice, useVoiceConfig), NOT here.
  engineId: EngineId;
  vadMode: VadMode;
  defaultMode: OutputMode;

  // Advanced
  preRecordingBufferMs: number;  // default 500, range 0-2000
  silenceAfterSpeechMs: number;  // default 600, range 200-3000
  vadSensitivity: number;        // 0-100, default 50
  noiseSuppression: boolean;     // default true
  echoCancellation: boolean;     // default true
  autoGainControl: boolean;      // default true
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * The one and only STT engine. Pinned, never read from storage, so a stale
 * value (e.g. an old 'moonshine-tiny') can never resurrect a removed engine.
 */
const PINNED_ENGINE: EngineId = 'server-stt';

/**
 * Defaults, mirrored from the server's VOICE_DEFAULTS via lib/voiceDefaults so
 * the optimistic value shown before the GET resolves cannot drift from what the
 * server would actually return.
 */
export const DEFAULT_STT_SETTINGS: SttSettings = {
  engineId: PINNED_ENGINE,
  vadMode: VOICE_INPUT_DEFAULTS.vadMode,
  defaultMode: VOICE_INPUT_DEFAULTS.defaultMode,
  preRecordingBufferMs: VOICE_INPUT_DEFAULTS.preRecordingBufferMs,
  silenceAfterSpeechMs: VOICE_INPUT_DEFAULTS.silenceAfterSpeechMs,
  vadSensitivity: VOICE_INPUT_DEFAULTS.vadSensitivity,
  noiseSuppression: VOICE_INPUT_DEFAULTS.noiseSuppression,
  echoCancellation: VOICE_INPUT_DEFAULTS.echoCancellation,
  autoGainControl: VOICE_INPUT_DEFAULTS.autoGainControl,
};

/**
 * STT/mic settings, now a VIEW over the server Voice config (CONFIG/voice.json)
 * instead of its own localStorage store.
 *
 * The public API is unchanged -- [settings, update, reset] -- so the capture hook,
 * VoiceInput, LiveAssistPage and the settings modal did not have to change.
 * What changes is that these values now live in ONE place with the language,
 * wake word and TTS settings, so they can no longer disagree; and they follow
 * the user between the desktop and the phone.
 *
 * Legacy localStorage values are carried over once by
 * lib/voiceSettingsMigration.ts (run from useVoiceConfig), so nobody loses the
 * mic tuning they had. engineId is never read from storage: it is pinned.
 */
export function useSttSettings(): [
  SttSettings,
  (partial: Partial<SttSettings>) => void,
  () => void,
] {
  const { config, update } = useVoiceConfig();

  const settings = sttFromConfig(config);

  const updateSettings = useCallback((partial: Partial<SttSettings>) => {
    const patch = sttPatch(partial);
    if (patch.input) update(patch);
  }, [update]);

  const resetDefaults = useCallback(() => {
    update(sttPatch(DEFAULT_STT_SETTINGS));
  }, [update]);

  return [settings, updateSettings, resetDefaults];
}
