import type { TtsBackend } from '../lib/ttsEngines';
import { useCallback } from 'react';
import { EMPTY_VOICE_PEEK, type VoicePeek } from '../lib/voiceTurn';

interface MediaCallbackDeps {
  send: (payload: Record<string, unknown>) => void;
  setTtsPlaying?: (value: boolean) => void;
  setSttPeek?: (value: VoicePeek) => void;
}

export function useMediaCallbacks({ send, setTtsPlaying, setSttPeek }: MediaCallbackDeps) {
  const startStt = useCallback(
    (config?: {
      model?: string; language?: string; vadMode?: string; initialBufferMs?: number;
      /** Which client voice session owns the turn; the server echoes it back. */
      turnId?: number | null;
    }) => {
      send({ type: 'stt_start', config: config || {} });
    }, [send]);

  /**
   * `turnId` names the turn being closed (2026-10-08). The server answers a stop
   * it has no stream for -- a stop re-sent after a reconnect, a second stop --
   * with an empty 'no_stream' final FOR THAT TURN; without the id it can only
   * guess the connection's last turn, and a guessed id lands on the wrong one.
   */
  const stopStt = useCallback((opts?: { turnId?: number | null }) => {
    if (setSttPeek) setSttPeek(EMPTY_VOICE_PEEK);
    send({ type: 'stt_stop', turnId: opts?.turnId });
  }, [send, setSttPeek]);

  /**
   * Ask the server whether the utterance it has heard so far sounds finished
   * (Smart Turn, scored server-side from the audio it already holds). The reply
   * is a `turn` message echoing this `id`, so a verdict for a pause the user has
   * since spoken past can be discarded. The CLIENT owns the surrounding policy:
   * when to ask, how often to re-ask, and the hard cap that ends a turn even if
   * every check fails.
   */
  const checkTurn = useCallback((id: number) => {
    send({ type: 'check_turn', id });
  }, [send]);

  const startTts = useCallback(
    (config?: { voice?: string; speed?: number; warm?: boolean }) => {
      send({ type: 'tts_start', config: config || {} });
    }, [send]);

  const stopTts = useCallback((ttsSessionId?: string) => {
    if (setTtsPlaying) setTtsPlaying(false);
    send({ type: 'tts_stop', ttsSessionId });
  }, [send, setTtsPlaying]);

  const speakMessage = useCallback(
    (text: string, messageId: string, ttsSessionId: string, options?: { autoPlay?: boolean }) => {
      send({ type: 'tts_speak', text, messageId, ttsSessionId, autoPlay: options?.autoPlay === true });
    }, [send]);

  /**
   * Opt this socket in or out of server-driven live speech: while `live`, the
   * server cuts each reply into sentences and speaks it (kokoro: tts_* audio;
   * browser: `speech_piece` text). See chat-tts-handlers.js. `speaks` says
   * whether this surface reads its chat's replies aloud at all (displayed,
   * speech on), in any mode: desk chat's one-speaker rule counts it.
   */
  const setTtsAuto = useCallback((live: boolean, backend: TtsBackend, speaks: boolean) => {
    send({ type: 'tts_auto', live, backend, speaks });
  }, [send]);

  return { startStt, stopStt, checkTurn, startTts, stopTts, speakMessage, setTtsAuto };
}

export type TtsAutoSender = (live: boolean, backend: TtsBackend, speaks: boolean) => void;
