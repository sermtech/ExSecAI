/**
 * Translate between the server Voice config and the shapes the existing voice
 * hooks expose (SttSettings / TtsSettings / PhoenixSettings).
 *
 * This exists so the three legacy hooks can become thin VIEWS over the one
 * server-owned config WITHOUT changing their public API -- no consumer has to
 * change, and the settings divergence disappears because all three now read the
 * same source. Keeping the translation pure and separate also means every
 * rename is covered by a test rather than buried in a hook.
 *
 * The renames are historical drift between the stores, not a redesign:
 *   output.autoplay   <-> TtsSettings.autoPlay
 *   output.autoplayMode <-> TtsSettings.autoplayMode (same name)
 *   wake.threshold    <-> PhoenixSettings.wakeThreshold
 *   wake.bargeIn      <-> PhoenixSettings.bargeInEnabled
 *   wake.engine       <-> PhoenixSettings.wakeEngine
 *   wake.phrases      <-> PhoenixSettings.wakePhrases
 */
import type { VoiceConfig, VoiceConfigPatch } from './api/voice';
import type { SttSettings, EngineId } from '../hooks/useSttSettings';
import type { TtsSettings } from './types';
import type { PhoenixSettings } from '../hooks/usePhoenixSettings';

/** The one and only STT engine; a stored value must never resurrect a removed one. */
const PINNED_ENGINE: EngineId = 'server-stt';

/** Copy a key only when present, so an empty partial yields an empty patch. */
function put(
  into: Record<string, unknown>,
  from: Record<string, unknown>,
  key: string,
  as: string = key,
): void {
  if (from[key] !== undefined) into[as] = from[key];
}

// --- STT ---------------------------------------------------------------------

export function sttFromConfig(config: VoiceConfig): SttSettings {
  const i = config.input;
  return {
    engineId: PINNED_ENGINE,
    vadMode: i.vadMode,
    defaultMode: i.defaultMode,
    preRecordingBufferMs: i.preRecordingBufferMs,
    silenceAfterSpeechMs: i.silenceAfterSpeechMs,
    vadSensitivity: i.vadSensitivity,
    noiseSuppression: i.noiseSuppression,
    echoCancellation: i.echoCancellation,
    autoGainControl: i.autoGainControl,
  };
}

export function sttPatch(partial: Partial<SttSettings>): VoiceConfigPatch {
  const p = partial as Record<string, unknown>;
  const input: Record<string, unknown> = {};
  // engineId is intentionally absent: it is pinned, not a preference.
  for (const key of [
    'vadMode', 'defaultMode', 'preRecordingBufferMs', 'silenceAfterSpeechMs',
    'vadSensitivity', 'noiseSuppression', 'echoCancellation', 'autoGainControl',
  ]) {
    put(input, p, key);
  }
  return Object.keys(input).length ? { input: input as VoiceConfigPatch['input'] } : {};
}

// --- TTS ---------------------------------------------------------------------

export function ttsFromConfig(config: VoiceConfig): TtsSettings {
  const o = config.output;
  return {
    enabled: o.enabled,
    backend: o.backend,
    autoPlay: o.autoplay,
    autoplayMode: o.autoplayMode,
    voice: o.voice,
    speed: o.speed,
    volume: o.volume,
  };
}

export function ttsPatch(partial: Partial<TtsSettings>): VoiceConfigPatch {
  const p = partial as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  put(output, p, 'enabled');
  put(output, p, 'backend');
  put(output, p, 'autoPlay', 'autoplay');
  put(output, p, 'autoplayMode');
  put(output, p, 'voice');
  put(output, p, 'speed');
  put(output, p, 'volume');
  return Object.keys(output).length ? { output: output as VoiceConfigPatch['output'] } : {};
}

// --- Phoenix / wake ----------------------------------------------------------

// `enabled` is deliberately absent from both directions. The hands-free switch is
// a LEASE naming one device (`wake.listener`), not a boolean this shape could
// carry, and it is written by useWakeAgent through useVoiceConfig directly.

export function phoenixFromConfig(config: VoiceConfig): PhoenixSettings {
  const w = config.wake;
  return {
    wakeThreshold: w.threshold,
    bargeInEnabled: w.bargeIn,
    wakeEngine: w.engine,
    wakePhrases: w.phrases,
    wakeWords: w.words,
  };
}

export function phoenixPatch(partial: Partial<PhoenixSettings>): VoiceConfigPatch {
  const p = partial as Record<string, unknown>;
  const wake: Record<string, unknown> = {};
  put(wake, p, 'wakeThreshold', 'threshold');
  put(wake, p, 'bargeInEnabled', 'bargeIn');
  put(wake, p, 'wakeEngine', 'engine');
  put(wake, p, 'wakePhrases', 'phrases');
  put(wake, p, 'wakeWords', 'words');
  return Object.keys(wake).length ? { wake: wake as VoiceConfigPatch['wake'] } : {};
}
