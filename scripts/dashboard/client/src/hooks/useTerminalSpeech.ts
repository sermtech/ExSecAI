import { isServerTts } from '../lib/ttsEngines';
import { useCallback } from 'react';
import { useSpeechOutput } from './useSpeechOutput';
import { useTtsSettings } from './useTtsSettings';
import { useVoiceConfig } from './useVoiceConfig';
import { useToast } from './useToast';
import { TERMINAL_TTS_SOURCE } from '../lib/tts-event-source';
import { BASE, JSON_HEADERS } from '../lib/api/base';
import { voiceLog } from '../lib/voiceLog';

/**
 * Speaking DYNAMIC text for the voice-terminal feature: the read-back ("read
 * it") and the run-command echo ("Ran: git status").
 *
 * A sibling of `useVoiceCuePlayer`, not an extension of it: cues are
 * pre-rendered at save time and that player refuses to synthesize by design.
 * A terminal's output cannot exist at save time, so this hook synthesizes ON
 * DEMAND -- over HTTP (`POST /api/tts/synthesize`), never a chat socket,
 * because the socket's tts_* events are tagged with the CHAT source and this
 * audio must be attributable to its own (`TERMINAL_TTS_SOURCE`); playback goes
 * through `useSpeechOutput#playCueFile`, so speech activity is published and
 * the wake agent cannot re-arm blind to it. On the browser backend the device
 * speaks via `speak()` and no server round trip happens at all.
 *
 * FAILURE IS SPOKEN ABOUT, never silent: this feature is used eyes-free, and a
 * read-back that produces no sound is indistinguishable from an empty
 * terminal. A synthesis failure (TTS disabled, dead pool) becomes a toast
 * naming the reason.
 *
 * THE ECHO IS THE DESIGN'S ANSWER to running without a confirmation ceremony:
 * a misheard command executes, and hearing WHAT executed within a couple of
 * seconds is what makes the stop button worth having. Gated by voice.json
 * `terminal.speakCommand`, read live so the toggle applies to the next run.
 */
export interface TerminalSpeech {
  /** Read-back audio: speak this text now. Ungated. */
  speakText: (text: string) => void;
  /** Say what a terminalRun just executed. Gated by `terminal.speakCommand`. */
  echoRunCommand: (command: string) => void;
}

/** The echo names the command, not the whole paragraph: past this it stops
 *  being a confirmation and becomes a recital. */
const ECHO_MAX_CHARS = 80;

export function useTerminalSpeech(): TerminalSpeech {
  const [ttsSettings] = useTtsSettings();
  const { language, terminal } = useVoiceConfig();
  const { showToast } = useToast();

  const speech = useSpeechOutput({
    backend: ttsSettings.backend,
    source: TERMINAL_TTS_SOURCE,
    volume: ttsSettings.volume,
    speed: ttsSettings.speed,
    language,
    // The kokoro path here synthesizes over HTTP (below) and plays the WAV;
    // it never speaks through a socket. Fail fast if a refactor wires one in.
    speakMessage: () => {
      throw new Error('useTerminalSpeech synthesizes over HTTP -- it has no socket to speak through');
    },
  });
  const { speak, playCueFile } = speech;

  const speakText = useCallback((text: string) => {
    const body = (text || '').trim();
    if (!body) return;
    if (!isServerTts(ttsSettings.backend)) {
      // The device's own voice; useSpeechOutput publishes the activity.
      speak(body, `terminal-${Date.now()}`);
      return;
    }
    void (async () => {
      try {
        const res = await fetch(`${BASE}/tts/synthesize`, {
          method: 'POST',
          headers: JSON_HEADERS,
          // No voice or speed: the server speaks with the selected engine's own,
          // from voice.json (a kokoro voice would be refused by pocket).
          body: JSON.stringify({ text: body }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => null) as { error?: string } | null;
          throw new Error(err?.error || `synthesis answered ${res.status}`);
        }
        const url = URL.createObjectURL(await res.blob());
        try {
          const ok = await playCueFile(url);
          if (!ok) throw new Error('playback refused');
        } finally {
          URL.revokeObjectURL(url);
        }
      } catch (err) {
        voiceLog('terminal read-back FAILED', { error: (err as Error).message });
        showToast('warning', `Terminal read-back could not speak: ${(err as Error).message}`);
      }
    })();
  }, [ttsSettings.backend, speak, playCueFile, showToast]);

  const echoRunCommand = useCallback((command: string) => {
    if (terminal.speakCommand === false) return;
    const named = command.length > ECHO_MAX_CHARS ? `${command.slice(0, ECHO_MAX_CHARS)}...` : command;
    speakText(`Ran: ${named}`);
  }, [terminal.speakCommand, speakText]);

  return { speakText, echoRunCommand };
}
