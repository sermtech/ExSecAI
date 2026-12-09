import { useCallback } from 'react';
import { useVoiceConfig } from './useVoiceConfig';
import { phoenixFromConfig, phoenixPatch } from '../lib/voiceSettingsAdapters';
import { VOICE_WAKE_DEFAULTS } from '../lib/voiceDefaults';
import type { WakeEngine } from '../lib/api/voice';
import type { WakeWords } from '../lib/voiceWakeSet';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PhoenixSettings {
  /** Wake-word fire threshold in [0,1] (openWakeWord default 0.5). Shared: it is
   *  a property of the wake head rather than of the room. */
  wakeThreshold: number;
  /** Barge-in: talk over the reply to interrupt it. Per device; the shared seed
   *  here has been ON since 2026-07-26. Resolve through `useWakeTuning`. */
  bargeInEnabled: boolean;
  /** Which wake detector listens: sherpa keyword spotting or openWakeWord. Shared. */
  wakeEngine: WakeEngine;
  /** The phrases the sherpa engine spots (ignored by openWakeWord). Shared. */
  wakePhrases: readonly string[];
  /** openWakeWord head id -> role ('general' | { workspaceId }); an absent id is
   *  off. Shared. A PATCH merges per key on the server and `null` turns a word off,
   *  so an update must send `null` for a word it switches off. */
  wakeWords: WakeWords;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Tuning UI range for the wakeThreshold slider (VoiceSettingsPanel). Kept away
 * from the extremes: below ~0.3 the stock hey_jarvis head false-accepts on
 * ordinary speech, above ~0.95 it barely fires at all. */
export const PHOENIX_WAKE_THRESHOLD_MIN = 0.3;
export const PHOENIX_WAKE_THRESHOLD_MAX = 0.95;

/**
 * Mirrored from the server's VOICE_DEFAULTS.wake via lib/voiceDefaults, so the
 * optimistic value shown before the GET resolves cannot drift from what the
 * server would actually return.
 */
export const DEFAULT_PHOENIX_SETTINGS: PhoenixSettings = {
  wakeThreshold: VOICE_WAKE_DEFAULTS.threshold,
  bargeInEnabled: VOICE_WAKE_DEFAULTS.bargeIn,
  wakeEngine: VOICE_WAKE_DEFAULTS.engine,
  wakePhrases: VOICE_WAKE_DEFAULTS.phrases,
  wakeWords: VOICE_WAKE_DEFAULTS.words,
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * Wake-word settings, now a VIEW over the server Voice config
 * (CONFIG/voice.json `wake` section) rather than its own localStorage store.
 * Phase 4c of the voice cleanup, and the last of the four stores to move.
 *
 * The public API is unchanged -- [settings, update, reset, loaded] -- so its
 * consumers did not have to change with it. (It used to say usePhoenix here;
 * that hook was deleted in Phase 4e and useWakeAgent reads this instead.) What DOES
 * change: these values now live in ONE place with the language, microphone and
 * output settings, so the wake agent can no longer read a different store than
 * the microphone does -- that divergence is why setting the language to Spanish
 * never reached it -- and they follow the user between the desktop and the phone.
 *
 * WITH TWO EXCEPTIONS. `bargeIn` here is the shared SEED, not the value in force:
 * a device may override it (see hooks/useDeviceWakeSettings.ts for why). And the
 * hands-free SWITCH is not here at all -- it is a lease naming one device
 * (`wake.listener`), so anything asking "is Phoenix listening HERE" must read
 * `useWakeTuning`. `useWakeAgent` reads this hook for the detector's build
 * settings (engine, phrases, threshold) and the loaded gate only, and does not
 * write through it.
 *
 * The cross-instance CustomEvent this hook used to broadcast is GONE. It existed
 * because every instance owned its own useState, so a write from the settings
 * panel was invisible to the live instance in Layout until it remounted.
 * react-query already solves that: every caller shares one cache entry for the
 * ['voice'] key, so one write re-renders all of them.
 *
 * Legacy localStorage values are carried over once by
 * lib/voiceSettingsMigration.ts (run from useVoiceConfig), so nobody loses the
 * wake tuning they had -- on a device that runs that migration. A device that
 * never does starts from the defaults above: accepted, owner decision 2026-07-25.
 *
 * Writes are async now (a PUT rather than a localStorage set).
 */
export function usePhoenixSettings(): [
  PhoenixSettings,
  (partial: Partial<PhoenixSettings>) => void,
  () => void,
  /**
   * False until the server config has actually arrived. Until then `settings`
   * holds optimistic DEFAULTS, and a consumer that reacts to changes needs to
   * know the difference -- treating the default-to-stored transition as a user
   * edit tore down the wake detector on every page load.
   */
  boolean,
] {
  const { config, update, isLoading } = useVoiceConfig();

  const settings = phoenixFromConfig(config);

  const updateSettings = useCallback((partial: Partial<PhoenixSettings>) => {
    const patch = phoenixPatch(partial);
    // A partial naming nothing this hook owns yields an EMPTY patch; PUTting that
    // would be a pointless write to the whole voice config.
    if (patch.wake) update(patch);
  }, [update]);

  const resetDefaults = useCallback(() => {
    update(phoenixPatch(DEFAULT_PHOENIX_SETTINGS));
  }, [update]);

  return [settings, updateSettings, resetDefaults, !isLoading];
}
