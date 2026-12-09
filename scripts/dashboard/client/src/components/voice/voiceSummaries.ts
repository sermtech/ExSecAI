/**
 * One line per Voice settings group saying what it is doing NOW, so a user can
 * see the state of the whole panel without opening seven groups.
 *
 * ONE definition, read by the panel's rail (`VoiceSettingsPanel`) and by the
 * Voice section of the Settings page (`VoiceSettingsCard`), so the two lists of
 * groups can never describe the same config two ways. The label maps live here
 * too because both the summaries and the panel's selects read them.
 */
import { SERVER_TTS_ENGINES, isServerEngine } from '../../lib/ttsEngines';
import type { CaptureModel } from '../../lib/voiceDefaults';
import type { VoiceConfig, VoiceOutputSettings } from '../../lib/api/voice';
import type { VoiceGroupId } from './voiceSettingsIndex';

export const LANGUAGE_OPTIONS = [
  { value: 'auto', label: 'Auto -- detect the language spoken (default)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'es-ES', label: 'Spanish' },
  { value: 'fr-FR', label: 'French' },
  { value: 'de-DE', label: 'German' },
  { value: 'it-IT', label: 'Italian' },
  { value: 'pt-BR', label: 'Portuguese (BR)' },
  { value: 'ja-JP', label: 'Japanese' },
  { value: 'ko-KR', label: 'Korean' },
  { value: 'zh-CN', label: 'Chinese (Simplified)' },
  { value: 'ar-SA', label: 'Arabic' },
  { value: 'hi-IN', label: 'Hindi' },
  { value: 'ru-RU', label: 'Russian' },
];

/**
 * What each background transcription engine is FOR, in the terms the choice is
 * actually made on: accuracy against speed. Typed as a total map over
 * CaptureModel, so a model added to the mirrored list without a label fails the
 * type-check here rather than rendering a raw id.
 */
export const CAPTURE_MODEL_LABELS: Record<CaptureModel, string> = {
  'whisper-large-v3-turbo-q8': 'Turbo -- best accuracy per second (default)',
  'whisper-large-v3-q8': 'Whisper large v3 -- most accurate, slowest',
  'canary-1b-v2-q8': 'Canary 1B v2',
  'qwen3-asr-1.7b-q8': 'Qwen3 ASR 1.7B',
  'parakeet-tdt-0.6b-v3-q8': 'Parakeet 0.6B -- fastest',
};

/** Labels for the end-of-turn modes, matching the panel's ToggleGroup options. */
export const END_MODE_LABEL: Record<string, string> = {
  vad: 'Silence timer', smartturn: 'Smart Turn', endword: 'End phrase',
};

type SummaryConfig = Pick<
  VoiceConfig, 'language' | 'input' | 'endpoint' | 'wake' | 'output' | 'routing' | 'desk' | 'capture'
>;

/** `leaseDescription` is `useWakeLease().description` -- WHO is listening. */
export function voiceGroupSummaries(c: SummaryConfig, leaseDescription: string): Record<VoiceGroupId, string> {
  const languageLabel = LANGUAGE_OPTIONS.find((o) => o.value === c.language)?.label ?? c.language;
  return {
    mic: `${c.input.vadMode === 'auto' ? 'Auto' : 'Push-to-talk'}, ${c.input.defaultMode === 'dictation' ? 'dictation' : 'auto-send'}, ${languageLabel}`,
    turn: `Mic: ${END_MODE_LABEL[c.endpoint.mode] ?? c.endpoint.mode}, hands-free: ${END_MODE_LABEL[c.wake.endpoint] ?? c.wake.endpoint}`,
    wake: leaseDescription,
    replies: c.output.enabled
      ? repliesSummary(c.output)
      : 'Off',
    agents: c.routing.mode === 'multi' ? `Several agents, ${c.routing.agents.length} phrases` : 'One agent',
    desk: [
      c.desk.enabled && 'Dictation on',
      c.desk.chatEnabled && 'chat on',
      // output.autoplay is the desk's switch only (docs/plans/2026-10-27-tts-per-device-spec.md D5).
      (c.desk.enabled || c.desk.chatEnabled) && c.output.enabled && c.output.autoplay && 'replies spoken',
    ].filter(Boolean).join(', ') || 'Off',
    rec: CAPTURE_MODEL_LABELS[c.capture.model]?.split(' -- ')[0] ?? c.capture.model,
  };
}

/** "Pocket TTS george", "Kokoro bm_george, 1.3x", "This device, 1.0x": an engine
 *  without speed control shows no speed (D6). */
function repliesSummary(o: VoiceOutputSettings): string {
  if (!isServerEngine(o.backend)) return `This device, ${o.speed}x`;
  const e = SERVER_TTS_ENGINES[o.backend];
  return e.speed ? `${e.label} ${o[e.voiceField]}, ${o.speed}x` : `${e.label} ${o[e.voiceField]}`;
}
