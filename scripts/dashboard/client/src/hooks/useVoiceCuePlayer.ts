import { useCallback, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSpeechOutput } from './useSpeechOutput';
import { useTtsSettings } from './useTtsSettings';
import { useVoiceConfig } from './useVoiceConfig';
import { useToast } from './useToast';
import { useSSESnapshotToCache } from './useSSESnapshot';
import { STREAM_TOPICS } from '../lib/stream-topics';
import { getCueManifest, ensureAgentCues } from '../lib/api/voice';
import { pickCueFile, cueUrl, hasAgentLines, type CueManifest, type CueStage } from '../lib/voiceCues';
import { playChime } from '../lib/chime';
import { VOICE_CUE_TTS_SOURCE } from '../lib/tts-event-source';
import { voiceLog } from '../lib/voiceLog';

/**
 * The spoken boundary cues: "sent", "cancelled", "replyFinished".
 *
 * Playback goes through `useSpeechOutput#playCueFile` and NEVER `chime.ts` --
 * that is the load-bearing part, not a style choice. The beep engine publishes
 * no speech activity, so a cue played through it is audio the wake agent's
 * reply gate cannot see: the detector re-arms into the app's own voice and
 * wakes itself. `playCueFile` opens and closes a speech session around the
 * playback (holding the detector disarmed exactly as a reply does, while its
 * shared cue reasons let the gate's finished-decision tell it from the answer)
 * and SERIALIZES, so two rostered agents finishing at once produce sequential
 * audio, never overlap.
 *
 * The beep IS the fallback: no rendered file, or a manifest `note` (TTS off,
 * render failed), degrades to the existing chime rather than silence. A stage
 * with no lines is a NORMAL state -- cues are optional -- so it beeps without
 * a warning; a file the manifest NAMED that then fails to play is a defect and
 * gets a toast naming the stage.
 *
 * NOTHING plays while an STT turn is open (`isTurnOpen`): a spoken cue against
 * an open turn is transcribed straight into the live partial the head-anchored
 * address matcher reads, corrupting the prompt. The boundary stages fire with
 * the turn already closed by construction; the guard exists for replyFinished,
 * which an agent can raise mid-dictation.
 *
 * AGENT LINES ARE RENDERED ON DEMAND (2026-10-08). Rendering every `{agent}`
 * line for every roster row on each save was 258 files per render with 48
 * agents, all on the kokoro worker live replies share. So the first play for an
 * agent with nothing rendered plays the fallback above, unchanged, and asks the
 * server ONCE per phrase per page load to render that agent; the answer replaces
 * the cached manifest so the NEXT play speaks. The play path never waits on it,
 * and a failed ask is a trace line, never a toast or a throw.
 *
 * THE MANIFEST IS PUSHED (`voice-cues` topic). A voice or speed change re-renders
 * the files and deletes the old ones, and the cache below never goes stale on
 * its own, so without the push a page names deleted files (beep plus a warning
 * toast) until reload. A pushed manifest also forgets which phrases were asked
 * for: the agent whose lines were just deleted has to be asked again.
 */
export interface VoiceCuePlayer {
  playCue: (stage: CueStage, agentPhrase: string | null) => void;
}

export interface UseVoiceCuePlayerOptions {
  /** Multi-mode only. Off = inert and no manifest fetch: absence of routing is
   *  today's behavior byte for byte (design criterion 1). */
  enabled: boolean;
  /** True while an STT turn is capturing. Supplied by the caller because only
   *  the wake session knows its own state. */
  isTurnOpen: () => boolean;
}

export function useVoiceCuePlayer({ enabled, isTurnOpen }: UseVoiceCuePlayerOptions): VoiceCuePlayer {
  const [ttsSettings] = useTtsSettings();
  const { language } = useVoiceConfig();
  const { showToast } = useToast();

  // Fetched ONCE per page (design: playback only ever reads a file; the
  // manifest is re-rendered on save and reconciled at boot, both server-side).
  // A fetch failure leaves `manifest` undefined and every cue degrades to the
  // beep -- feedback sounds must never throw into the voice path.
  // Per-phrase ask dedupe (see ensureAgent). Declared before the subscription,
  // whose snapshot callback clears it.
  const askedAgents = useRef(new Set<string>());
  const { data: manifest } = useQuery({
    queryKey: ['voice-cue-manifest'],
    queryFn: getCueManifest,
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  // Only while enabled: single mode fetches nothing and must not hold a
  // subscription either. The snapshot lands in the query cache the fetch above
  // fills; the callback runs on every pushed manifest.
  useSSESnapshotToCache<CueManifest>(
    ['voice-cue-manifest'],
    enabled ? STREAM_TOPICS.voiceCues : null,
    () => askedAgents.current.clear(),
  );

  const speech = useSpeechOutput({
    backend: ttsSettings.backend,
    source: VOICE_CUE_TTS_SOURCE,
    volume: ttsSettings.volume,
    speed: ttsSettings.speed,
    language,
    // The cue player is PLAYBACK-ONLY: cues are pre-rendered server-side, and
    // synthesizing on this path is exactly what the design refuses. Fail fast
    // if anyone ever wires speak() through here.
    speakMessage: () => {
      throw new Error('useVoiceCuePlayer is playback-only -- cues are pre-rendered, never synthesized');
    },
  });
  const playCueFile = speech.playCueFile;

  const queryClient = useQueryClient();
  // Phrases already asked for: one ask per phrase per manifest, so a phrase the
  // server refuses cannot turn every play into a request. Cleared only when a
  // NEW manifest is pushed (above), because that is when the answer may differ.
  const ensureAgent = useCallback((phrase: string) => {
    if (askedAgents.current.has(phrase)) return;
    askedAgents.current.add(phrase);
    voiceLog('cue agent render requested', { phrase });
    ensureAgentCues(phrase).then(
      ({ manifest: next }) => {
        queryClient.setQueryData<CueManifest>(['voice-cue-manifest'], next);
        voiceLog('cue agent rendered', { phrase });
      },
      (err: unknown) => {
        voiceLog('cue agent render FAILED', { phrase, error: err instanceof Error ? err.message : String(err) });
      },
    );
  }, [queryClient]);

  const playCue = useCallback((stage: CueStage, agentPhrase: string | null) => {
    if (!enabled) return;
    if (isTurnOpen()) {
      // Not deferred, dropped: by the time the turn closes the moment the cue
      // described has passed, and the badge already carries the news.
      voiceLog('cue SKIPPED -- STT turn open', { stage });
      return;
    }
    if (agentPhrase && manifest && !manifest.note && !hasAgentLines(manifest, stage, agentPhrase)) {
      ensureAgent(agentPhrase);
    }
    const file = manifest && !manifest.note
      ? pickCueFile(manifest, stage, agentPhrase)
      : null;
    if (!file) {
      voiceLog('cue fallback beep', { stage, note: manifest?.note ?? null });
      playChime();
      return;
    }
    voiceLog('cue playing', { stage, file });
    void playCueFile(cueUrl(file)).then((ok) => {
      if (ok) return;
      playChime();
      showToast('warning', `Voice cue "${stage}" could not play (${file}) -- played the beep instead.`);
    });
  }, [enabled, isTurnOpen, manifest, playCueFile, showToast, ensureAgent]);

  return { playCue };
}
