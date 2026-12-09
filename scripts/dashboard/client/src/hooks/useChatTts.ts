import { useCallback, useEffect, useRef, useState } from 'react';
import { isServerTts } from '../lib/ttsEngines';
import { useSpeechOutput } from './useSpeechOutput';
import { useTtsSettings } from './useTtsSettings';
import { useChimeSetting } from './useSettings';
import { useVoiceConfig } from './useVoiceConfig';
import { useDeviceSpeech } from './useDeviceSpeech';
import { playChime } from '../lib/chime';
import { isTtsEventForSource, type TtsEventSource } from '../lib/tts-event-source';
import type { TtsAutoSender } from './useMediaCallbacks';

/**
 * Speaking a chat's replies aloud: the ~135 lines ChatPanel and AgentLane each
 * carried, near-verbatim identical, differing only in their source tag.
 *
 * THE SOURCE TAG IS THE LOAD-BEARING PART. ChatPanel is mounted in Layout at all
 * times, so on a workspace page two of these are alive on the same window at
 * once, listening to the same three events. `__ttsSource` is the only thing that
 * separates them; without it either surface would act on the other's audio and
 * hard-stop unrelated in-progress speech. Both directions are pinned by
 * AgentLane.test.tsx and ChatPanel.test.tsx.
 *
 * The chime rides `agent_end`, never per-turn, so an answer that took N tool
 * turns chimes ONCE. It fires even when the response produced no text (it
 * signals completion); speech does not (there is nothing to say).
 *
 * WHAT IS READ ALOUD, AND WHEN, is `output.autoplayMode` (2026-10-07):
 *   'live'  (default) -- AS IT IS WRITTEN. The SERVER cuts the reply into
 *           sentences and speaks it (V4, 2026-10-08): this hook only opts the
 *           socket in with `tts_auto { live, backend }`. On kokoro the audio
 *           arrives as the usual tts_* events; on the browser backend each
 *           sentence arrives as a `speech_piece` and goes to
 *           `speech.speakPiece`. The short notes the agent writes between tool
 *           calls are spoken too. turn_end only gives the turn's message the
 *           stop square.
 *   'final' -- the previous behaviour: only the LAST turn, once, at agent_end.
 * The two cannot be crossed ("only the final reply, but live"): which turn is
 * the last one is not known until agent_end says so.
 *
 * WHO SPEAKS A REPLY (docs/plans/2026-10-27-tts-per-device-spec.md D3): this
 * tab auto-speaks a reply only when ALL hold --
 *   1. `output.enabled` (the system switch; it also gates the kokoro pool),
 *   2. THIS DEVICE's `speech.autoplay` (`useDeviceSpeech`; absent, and an
 *      undeclared browser, = off). The global `output.autoplay` is the DESK
 *      PC's switch only; no browser reads it,
 *   3. the surface is displayed (below),
 *   4. THIS TAB started the turn (`socket.ownTurn`, hooks/useOwnTurn.ts): a turn
 *      from another device, Telegram, a schedule, desk dictation or the agent's
 *      own chat_control is never spoken here.
 * 'live': idle, the socket is opted OUT. The socket runs `onOwnTurnStartRef`
 * just before it sends a prompt, and that opts it IN (`tts_auto live:true`) on
 * the same connection, so the server's first sentence is not lost; the effect
 * below opts it out again when the own turn ends. 'final': agent_end speaks
 * only an own turn (`socket.isOwnTurn()`, still true inside onAgentEndRef).
 * `tts_auto.speaks` (D6) stays "this surface reads its chat aloud at all"
 * (1 AND 2 AND 3) -- per surface, not per turn; nothing consults it for desk
 * any more. Manual Read aloud (`playMessage`) ignores all of this (D4).
 *
 * ONLY THE DISPLAYED SURFACE SPEAKS (2026-10-25, design E.2). `displayed`
 * false -- ChatPanel's main chat while the window shows an agent -- opts the
 * socket out of live speech and keeps 'final' mode quiet at agent_end. The
 * chime still rides agent_end. Absent means true: AgentLane and AgentChatView
 * only exist while on screen. Never derive it from page visibility: a
 * hands-free turn with the screen off must still be spoken.
 */

/** The parts of a chat socket this needs. Both sockets already expose exactly
 *  these, with identical signatures -- which is why one hook can serve both. */
export interface ChatTtsSocket {
  isConnected: boolean;
  startTts: (config?: { voice?: string; speed?: number; warm?: boolean }) => void;
  stopTts: (ttsSessionId?: string) => void;
  speakMessage: (
    text: string, messageId: string, ttsSessionId: string, options?: { autoPlay?: boolean },
  ) => void;
  /** Opt this socket in or out of server-driven live speech (`tts_auto`). */
  setTtsAuto: TtsAutoSender;
  onTurnEndRef: React.MutableRefObject<((text: string, messageId: string) => void) | null>;
  onAgentEndRef: React.MutableRefObject<((text: string, messageId: string) => void) | null>;
  /** This tab started the turn now running in the socket's chat (hooks/useOwnTurn.ts). */
  ownTurn: boolean;
  /** The same, read at once; still true inside onTurnEndRef / onAgentEndRef of an own turn. */
  isOwnTurn: () => boolean;
  /** Runs synchronously when an own turn starts, BEFORE the prompt frame is sent. */
  onOwnTurnStartRef: React.MutableRefObject<(() => void) | null>;
}

export interface UseChatTtsOptions {
  /** Which surface this is. See the note above -- getting it wrong is silent. */
  source: TtsEventSource;
  socket: ChatTtsSocket;
  /** The transcript, so "play the last reply" can find one. */
  messages: Array<{ id: string; role: string; content: string }>;
  /** This surface is the chat on screen (see the header note). Default true. */
  displayed?: boolean;
}

export interface ChatTts {
  enabled: boolean;
  /** THIS device reads replies aloud by itself (`speech.autoplay`, per device). */
  autoPlay: boolean;
  /** This browser has been named; until then `setAutoPlay(true)` names it first. */
  deviceNamed: boolean;
  isPlaying: boolean;
  /** This surface is talking (useSpeechOutput#speaking): what a stop control keys on. */
  speaking: boolean;
  hasAssistantMessage: boolean;
  playingMessageId: string | null;
  playMessage: (message: { id: string; content: string }) => void;
  stopMessage: () => void;
  playLastMessage: () => void;
  testVoice: (text: string) => void;
  /**
   * Speak something that is not a transcript message. ChatPanel's only caller is
   * `useVoiceWatch`, which announces a finished council or ralph loop -- gated on
   * the same setting that reads replies aloud, on the reasoning that if the app
   * is speaking to you it should say when the thing you asked for is done.
   */
  speak: (text: string, messageId: string, options?: { autoPlay?: boolean }) => void;
  /** Open the AudioContext during a user gesture so auto-play can speak later.
   *  A no-op unless auto-play is actually on. */
  warmUpForSend: () => void;
  setEnabled: (on: boolean) => void;
  /** "Speak replies on this device" (the chat header's switch): THIS device's
   *  `speech.autoplay`. Turning it on in an unnamed browser names it first. */
  setAutoPlay: (on: boolean) => void;
  chimeEnabled: boolean;
  toggleChime: () => void;
  /** Hand to VoiceSettingsPanel's onOutputChange. */
  onVoiceOutputChange: (partial: { voice?: string; speed?: number }) => void;
}

export function useChatTts({ source, socket, messages, displayed = true }: UseChatTtsOptions): ChatTts {
  const { isConnected, startTts, stopTts, speakMessage, setTtsAuto,
    onTurnEndRef, onAgentEndRef, ownTurn, isOwnTurn, onOwnTurnStartRef } = socket;

  const [ttsSettings, updateTtsSettings] = useTtsSettings();
  const deviceSpeech = useDeviceSpeech();
  const { enabled: chimeEnabled, toggle: toggleChime } = useChimeSetting();
  const { language: voiceLanguage } = useVoiceConfig();

  // ONE decision about who speaks: the device (output.backend 'browser', the
  // default -- near-instant) or the server's kokoro (better voice, slower start).
  const speech = useSpeechOutput({
    backend: ttsSettings.backend,
    source,
    volume: ttsSettings.volume,
    speed: ttsSettings.speed,
    language: voiceLanguage,
    speakMessage,
  });

  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
  const ttsExpectedSegmentsRef = useRef<number | null>(null);

  // Stop must also abort the server-side synthesizeStream, else the remaining
  // sentences keep streaming and playback resumes after Stop.
  useEffect(() => {
    speech.setStopSignalSender((ttsSessionId) => stopTts(ttsSessionId));
    return () => { speech.setStopSignalSender(null); };
  }, [stopTts, speech]);

  // The socket dispatches tts_* as window CustomEvents rather than prop-drilling
  // them; every listener therefore has to filter by source. See the header note.
  useEffect(() => {
    const handleTtsStarted = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!isTtsEventForSource(source, detail)) return;
      if (detail?.ttsSessionId) {
        if (typeof detail.totalSegments === 'number') {
          ttsExpectedSegmentsRef.current = detail.totalSegments;
        }
        speech.beginSession(detail.ttsSessionId);
      }
    };

    const handleTtsAudio = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!isTtsEventForSource(source, detail)) return;
      if (!detail || !(detail.audioBuffer instanceof ArrayBuffer)) return;
      // Drop chunks of STOPPED sessions early. Denylist form, never
      // accept-only-if-the-current-id-matches: the match form dropped legitimate
      // chunks whenever the current id was stale or null, killing long answers
      // mid-stream.
      if (speech.isSessionStopped(detail.ttsSessionId)) return;
      // enqueuePcmChunk READS (never transfers) detail.audioBuffer, so the shared
      // window-event buffer is never detached and a second listener on the same
      // detail stays safe.
      speech.enqueuePcmChunk(detail);
    };

    const handleTtsDone = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!isTtsEventForSource(source, detail)) return;
      if (!detail?.ttsSessionId) return;
      if (detail.ttsSessionId !== speech.getCurrentSessionId()) return;
      ttsExpectedSegmentsRef.current = null;
    };

    // Browser backend, live mode: the server sends each sentence as text and
    // the device speaks it. A new `run` number is a new run (speakPiece).
    const handleSpeechPiece = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!isTtsEventForSource(source, detail)) return;
      if (typeof detail.text !== 'string' || typeof detail.run !== 'number') return;
      speech.speakPiece(detail.text, detail.run);
    };

    window.addEventListener('speech_piece', handleSpeechPiece);
    window.addEventListener('tts_started', handleTtsStarted);
    window.addEventListener('tts_audio', handleTtsAudio);
    window.addEventListener('tts_done', handleTtsDone);
    return () => {
      window.removeEventListener('speech_piece', handleSpeechPiece);
      window.removeEventListener('tts_started', handleTtsStarted);
      window.removeEventListener('tts_audio', handleTtsAudio);
      window.removeEventListener('tts_done', handleTtsDone);
    };
  }, [speech, source]);

  // Auto-start the SERVER session -- server engines only. On the browser backend
  // the device speaks, so asking the server would load a model that is never
  // used. No voice or speed is sent: the server speaks with the selected
  // engine's own from voice.json (a kokoro voice would be refused by pocket).
  useEffect(() => {
    if (ttsSettings.enabled && isConnected && isServerTts(ttsSettings.backend)) {
      startTts({});
    }
    // Deliberately not keyed on voice/speed: those update via tts_start when the
    // settings change, and re-running here would restart the session twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsSettings.enabled, isConnected, ttsSettings.backend]);

  // D3 minus the turn: this SURFACE reads its chat aloud at all. Also the
  // `tts_auto.speaks` the server keeps (D6).
  const speaks = ttsSettings.enabled && deviceSpeech.autoplay && displayed;
  const liveMode = speaks && ttsSettings.autoplayMode === 'live';
  // Tell the server whether to speak this socket's replies while they are
  // written, and with which backend: live only while an OWN turn runs. Sent on
  // connect and reconnect (a new socket starts opted out), whenever a value
  // changes, and live:false when the own turn ends or speech turns off.
  const live = liveMode && ownTurn;
  useEffect(() => {
    if (!isConnected) return;
    setTtsAuto(live, ttsSettings.backend, speaks);
  }, [isConnected, live, speaks, ttsSettings.backend, setTtsAuto]);

  // The opt-in for an own turn must leave BEFORE the prompt frame, or the
  // server's first sentence is cut with nobody listening; an effect would run a
  // render too late. The socket calls this synchronously from its prompt send.
  useEffect(() => {
    onOwnTurnStartRef.current = liveMode
      ? () => { setTtsAuto(true, ttsSettings.backend, speaks); }
      : null;
    return () => { onOwnTurnStartRef.current = null; };
  }, [liveMode, speaks, ttsSettings.backend, setTtsAuto, onOwnTurnStartRef]);

  // Install null in every slot that is not wanted, so the socket does no work.
  useEffect(() => {
    if (liveMode) {
      onTurnEndRef.current = (_text: string, messageId: string) => {
        // The turn's message now exists, so its button can own the stop square
        // -- only when this tab is the one speaking it.
        if (isOwnTurn()) setPlayingMessageId(messageId);
      };
    } else {
      onTurnEndRef.current = null;
    }

    if (speaks || chimeEnabled) {
      onAgentEndRef.current = (text: string, messageId: string) => {
        if (chimeEnabled) playChime();
        // Live mode is spoken by the server; nothing to say here.
        if (liveMode) return;
        if (speaks && text && isOwnTurn()) {
          // The auto-played reply OWNS the stop button exactly as a manual
          // play does (2026-08-28). Without this, no button showed the square
          // while a reply read itself aloud, so clicking a speaker STARTED A
          // SECOND READ over the first -- "it only starts, never stops". The
          // finished-playback effect clears it, same as the manual path.
          setPlayingMessageId(messageId);
          speech.speak(text, messageId, { autoPlay: true });
        }
      };
    } else {
      onAgentEndRef.current = null;
    }
    // AgentLane had this cleanup and ChatPanel did not. Kept, because these are
    // SINGLE mutable-ref slots on a SHARED socket: a surface that unmounts
    // without clearing leaves a dead closure installed, and the next surface to
    // mount would be writing over a live one. ChatPanel never unmounts (it lives
    // in Layout), so for it this is unobservable; for the workspace surfaces,
    // which are mutually exclusive tabs, it is what keeps the slot honest.
    return () => {
      onTurnEndRef.current = null;
      onAgentEndRef.current = null;
    };
  }, [speaks, liveMode, chimeEnabled, isOwnTurn, onTurnEndRef, onAgentEndRef, speech]);

  // Clear the stop square when speech has really ended. Keyed on `speaking`, not
  // `isPlaying`: the latter drops after every browser utterance, which handed the
  // square back to "Read aloud" mid-reply, and a tap started a second read. An
  // own live turn also keeps it through a quiet gap (the next sentence is still
  // being written); the turn ending clears it.
  useEffect(() => {
    if (!speech.speaking && !live) setPlayingMessageId(null);
  }, [speech.speaking, live]);

  const playMessage = useCallback((message: { id: string; content: string }) => {
    speech.warmUp();
    setPlayingMessageId(message.id);
    speech.speak(message.content, message.id);
  }, [speech]);

  const stopMessage = useCallback(() => {
    speech.stop();
    setPlayingMessageId(null);
  }, [speech]);

  const playLastMessage = useCallback(() => {
    const last = [...messages].reverse().find((m) => m.role === 'assistant');
    if (last) playMessage(last);
  }, [messages, playMessage]);

  const testVoice = useCallback((text: string) => {
    speech.warmUp();
    speech.speak(text, 'test-' + Date.now());
  }, [speech]);

  const warmUpForSend = useCallback(() => {
    if (!speaks) return;
    speech.warmUp();
    // Server engine: page an idle-trimmed engine back into RAM while the model
    // thinks (the server throttles this to once a minute; see warmPageIn).
    if (isServerTts(ttsSettings.backend)) {
      startTts({ warm: true });
    }
  }, [speaks, ttsSettings.backend, speech, startTts]);

  const setEnabled = useCallback((on: boolean) => {
    updateTtsSettings({ enabled: on });
  }, [updateTtsSettings]);

  const { update: updateDeviceSpeech } = deviceSpeech;
  const setAutoPlay = useCallback((on: boolean) => {
    updateDeviceSpeech({ autoplay: on });
  }, [updateDeviceSpeech]);

  const onVoiceOutputChange = useCallback((partial: { voice?: string; pocketVoice?: string; speed?: number }) => {
    // The server reads voice and speed from voice.json on every call, so a
    // change needs no restart; re-sending tts_start warms the (possibly new)
    // engine. On the browser backend there is no server session to warm.
    if (ttsSettings.enabled && isServerTts(ttsSettings.backend) && (partial.voice || partial.pocketVoice || partial.speed)) {
      startTts({});
    }
  }, [ttsSettings.enabled, ttsSettings.backend, startTts]);

  return {
    enabled: ttsSettings.enabled,
    autoPlay: deviceSpeech.autoplay,
    deviceNamed: deviceSpeech.isDeclared,
    isPlaying: speech.isPlaying,
    speaking: speech.speaking,
    hasAssistantMessage: messages.some((m) => m.role === 'assistant'),
    playingMessageId,
    playMessage,
    stopMessage,
    playLastMessage,
    testVoice,
    speak: speech.speak,
    warmUpForSend,
    setEnabled,
    setAutoPlay,
    chimeEnabled,
    toggleChime,
    onVoiceOutputChange,
  };
}
