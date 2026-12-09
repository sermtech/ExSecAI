import { useCallback } from 'react';
import type { TtsSettings } from '../lib/types';
import { useVoiceConfig } from './useVoiceConfig';
import { ttsFromConfig, ttsPatch } from '../lib/voiceSettingsAdapters';
import { VOICE_OUTPUT_DEFAULTS } from '../lib/voiceDefaults';

/**
 * TTS settings, now a VIEW over the server Voice config (CONFIG/voice.json)
 * instead of its own localStorage store.
 *
 * The public API is unchanged on purpose -- [settings, update, reset] -- so
 * ChatPanel, AgentLane and the settings modal did not have to change. What DOES
 * change is that these values are shared: the same settings apply on the phone,
 * and they can no longer drift from the settings the microphone and wake word
 * read, which is the bug this phase exists to kill.
 *
 * Writes are async now (a PUT rather than a localStorage set). react-query
 * updates the shared ['voice'] cache on success, so every instance of this hook
 * re-renders with the new value.
 */
export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  enabled: VOICE_OUTPUT_DEFAULTS.enabled,
  backend: VOICE_OUTPUT_DEFAULTS.backend,
  autoPlay: VOICE_OUTPUT_DEFAULTS.autoplay,
  autoplayMode: VOICE_OUTPUT_DEFAULTS.autoplayMode,
  voice: VOICE_OUTPUT_DEFAULTS.voice,
  speed: VOICE_OUTPUT_DEFAULTS.speed,
  volume: VOICE_OUTPUT_DEFAULTS.volume,
};

export function useTtsSettings(): [
  TtsSettings,
  (partial: Partial<TtsSettings>) => void,
  () => void,
] {
  const { config, update } = useVoiceConfig();

  const settings = ttsFromConfig(config);

  const updateSettings = useCallback((partial: Partial<TtsSettings>) => {
    const patch = ttsPatch(partial);
    if (patch.output) update(patch);
  }, [update]);

  const resetDefaults = useCallback(() => {
    update(ttsPatch(DEFAULT_TTS_SETTINGS));
  }, [update]);

  return [settings, updateSettings, resetDefaults];
}
