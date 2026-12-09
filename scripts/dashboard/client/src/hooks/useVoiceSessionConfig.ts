import { useVoiceConfig } from './useVoiceConfig';
import type { UseVoiceSessionOptions } from './useVoiceSession';

/**
 * The thirteen `useVoiceSession` options that come from the SERVER voice config
 * and are identical on every surface, resolved once.
 *
 * They were typed out field for field at three call sites -- VoiceInput,
 * LiveAssistPage and useWakeAgent -- so a new endpointing field reached whichever
 * surfaces someone remembered, and Live Assist reached half of them through
 * `useSttSettings` while VoiceInput read `voice.input` directly: two spellings of
 * one source, which is precisely how the old localStorage stores diverged. Adding
 * a field here reaches all three by construction.
 *
 * `routing` rides along even though only wake mode acts on it: the hook itself
 * ignores it outside wake mode, and resolving it here rather than in
 * useWakeAgent keeps this the one place a config-derived option can be added.
 *
 * What deliberately stays at the call sites is what genuinely differs: `mode`,
 * `sink`, `socket`, `label`, the sinks and callbacks, and the wake-only
 * `wakeThreshold` / `quickRearm` / `bargeIn` (the last two are PER DEVICE, so
 * they cannot come from the shared config at all).
 *
 * NOT memoized, and it does not need to be: every caller spreads the result into
 * a fresh options object on each render anyway, and `useVoiceSession` reads these
 * as plain values rather than depending on the identity of the bag.
 */
export type VoiceSessionConfig = Required<Pick<UseVoiceSessionOptions,
  | 'language'
  | 'sttModel'
  | 'endpoint'
  | 'maxWaitMs'
  | 'endPhrases'
  | 'endwordMaxTurnMs'
  | 'routing'
  | 'preRecordingBufferMs'
  | 'silenceAfterSpeechMs'
  | 'vadSensitivity'
  | 'noiseSuppression'
  | 'echoCancellation'
  | 'autoGainControl'
>>;

export function useVoiceSessionConfig(): VoiceSessionConfig {
  const { language, model, endpoint, input, routing } = useVoiceConfig();

  return {
    language,
    // Server-derived from the language; read-only from here.
    sttModel: model,
    endpoint: endpoint.mode,
    maxWaitMs: endpoint.maxWaitMs,
    endPhrases: endpoint.phrases,
    endwordMaxTurnMs: endpoint.maxTurnMs,
    routing,
    preRecordingBufferMs: input.preRecordingBufferMs,
    silenceAfterSpeechMs: input.silenceAfterSpeechMs,
    vadSensitivity: input.vadSensitivity,
    noiseSuppression: input.noiseSuppression,
    echoCancellation: input.echoCancellation,
    autoGainControl: input.autoGainControl,
  };
}
