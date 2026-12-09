import { useState, useRef, useCallback } from 'react';
import { useWebSocketBase } from './useWebSocketBase';
import { useMediaCallbacks } from './useMediaCallbacks';
import { parseTurnMessage, parsePeekMessage, EMPTY_VOICE_PEEK, type TurnVerdict, type VoicePeek } from '../lib/voiceTurn';
import type {
  LiveAssistConfig,
  TranscriptChunk,
  ActionCard,
  LiveAssistServerMessage,
  ResumeContextMode,
} from '../lib/types';

export interface UseLiveAssistSocketReturn {
  isConnected: boolean;
  sessionId: string | null;
  isPaused: boolean;
  chunks: TranscriptChunk[];
  cards: ActionCard[];
  processingChunkIds: Set<string>;
  streamingCards: Map<string, string>;
  activeCardId: string | null;
  setActiveCardId: (id: string | null) => void;
  setChunks: React.Dispatch<React.SetStateAction<TranscriptChunk[]>>;
  setCards: React.Dispatch<React.SetStateAction<ActionCard[]>>;
  startSession: (config: LiveAssistConfig) => void;
  resumeSession: (sessionId: string, contextMode: ResumeContextMode) => void;
  sendChunk: (chunkId: string, text: string, timestamp: string, source?: 'voice' | 'text') => void;
  pauseSession: () => void;
  unpauseSession: () => void;
  stopSession: () => void;
  updateConfig: (config: { agentName?: string; agentDescription?: string; skills?: string[] }) => void;
  lastConfigUpdate: { agentName: string; agentDescription: string; skills: string[] } | null;
  error: string | null;
  // Server-side STT support
  startStt: (config?: { model?: string; language?: string; vadMode?: string; initialBufferMs?: number }) => void;
  stopStt: () => void;
  sendAudioBinary: (buffer: ArrayBuffer) => void;
  /**
   * Send one screen frame. JSON, not binary: everything binary on this socket
   * is untagged PCM16, so a discriminator byte would mean choosing a magic
   * value that real audio could legitimately contain.
   */
  sendScreenFrame: (frame: { data: string; mimeType: string; source: string; capturedAt: number }) => void;
  /** Tell the server the share is over, so it drops the buffered frames. */
  stopShare: () => void;
  sttPeek: VoicePeek;
  /** Last end-of-turn verdict from the server (null until one arrives). */
  turnVerdict: TurnVerdict | null;
  /** Ask whether the utterance so far sounds finished; answered as `turnVerdict`. */
  checkTurn: (id: number) => void;
  suggestedTitle: string | null;
  pinnedChunkIds: Set<string>;
  togglePin: (chunkId: string) => void;
  // TTS support
  startTts: (config?: { voice?: string; speed?: number; warm?: boolean }) => void;
  stopTts: (ttsSessionId?: string) => void;
  speakMessage: (text: string, messageId: string, ttsSessionId: string, options?: { autoPlay?: boolean }) => void;
  ttsPlaying: boolean;
  ttsVoices: string[];
}

export function useLiveAssistSocket(): UseLiveAssistSocketReturn {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [chunks, setChunks] = useState<TranscriptChunk[]>([]);
  const [cards, setCards] = useState<ActionCard[]>([]);
  const [processingChunkIds, setProcessingChunkIds] = useState<Set<string>>(new Set());
  const [streamingCards, setStreamingCards] = useState<Map<string, string>>(new Map());
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sttPeek, setSttPeek] = useState<VoicePeek>(EMPTY_VOICE_PEEK);
  const [turnVerdict, setTurnVerdict] = useState<TurnVerdict | null>(null);
  const [suggestedTitle, setSuggestedTitle] = useState<string | null>(null);
  const [lastConfigUpdate, setLastConfigUpdate] = useState<{ agentName: string; agentDescription: string; skills: string[] } | null>(null);
  const [pinnedChunkIds, setPinnedChunkIds] = useState<Set<string>>(new Set());
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsVoices, setTtsVoices] = useState<string[]>([]);

  // Ref to access current chunks inside message handler without stale closures
  const chunksRef = useRef<TranscriptChunk[]>([]);
  chunksRef.current = chunks;

  // Streaming card content ref for batched updates
  const streamingCardsRef = useRef<Map<string, string>>(new Map());

  const handleMessage = useCallback((raw: Record<string, unknown>) => {
    const msg = raw as unknown as LiveAssistServerMessage;
    switch (msg.type) {
      case 'session_started':
        setSessionId(msg.sessionId);
        setChunks([]);
        setCards([]);
        setProcessingChunkIds(new Set());
        setIsPaused(false);
        streamingCardsRef.current = new Map();
        setStreamingCards(new Map());
        setError(null);
        setSuggestedTitle(null);
        break;

      case 'session_resumed':
        setSessionId(msg.sessionId);
        setProcessingChunkIds(new Set());
        setIsPaused(false);
        streamingCardsRef.current = new Map();
        setStreamingCards(new Map());
        setError(null);
        setSuggestedTitle(null);
        break;

      case 'session_paused':
        setIsPaused(true);
        break;

      case 'session_unpaused':
        setIsPaused(false);
        break;

      case 'chunk_processing':
        setProcessingChunkIds((prev) => {
          const next = new Set(prev);
          next.add(msg.chunkId);
          return next;
        });
        break;

      case 'card_start': {
        streamingCardsRef.current.set(msg.cardId, '');
        scheduleStreamingCardsUpdate();
        setActiveCardId(msg.cardId);
        setChunks((prev) =>
          prev.map((c) =>
            c.chunkId === msg.chunkId
              ? { ...c, linkedCards: [...c.linkedCards, msg.cardId] }
              : c
          )
        );
        break;
      }

      case 'card_delta': {
        const current = streamingCardsRef.current.get(msg.cardId) || '';
        streamingCardsRef.current.set(msg.cardId, current + msg.text);
        scheduleStreamingCardsUpdate();
        break;
      }

      case 'card_end': {
        // The streamed text was the raw response (TITLE/SUMMARY/CONTENT markers
        // and all) and only previews the open card; the card keeps the parsed body.
        const fullContent = msg.content;
        streamingCardsRef.current.delete(msg.cardId);
        scheduleStreamingCardsUpdate();

        const chunkId = chunksRef.current.find((c) =>
          c.linkedCards.includes(msg.cardId)
        )?.chunkId || '';

        const newCard: ActionCard = {
          cardId: msg.cardId,
          chunkId,
          title: msg.title,
          summary: msg.summary,
          fullContent,
          skillsUsed: [],
          timestamp: new Date().toISOString(),
          ...(msg.ui ? { ui: msg.ui } : {}),
        };

        setCards((prev) => [...prev, newCard]);
        setActiveCardId(msg.cardId);

        setProcessingChunkIds((prev) => {
          const next = new Set(prev);
          next.delete(chunkId);
          return next;
        });
        break;
      }

      case 'chunk_noop': {
        setProcessingChunkIds((prev) => {
          const next = new Set(prev);
          next.delete(msg.chunkId);
          return next;
        });
        break;
      }

      case 'session_ended':
        setSessionId(null);
        setIsPaused(false);
        break;

      case 'title_suggestion':
        setSuggestedTitle(msg.title);
        break;

      case 'config_updated':
        setLastConfigUpdate(msg.config);
        break;

      case 'stt_partial':
        setSttPeek(parsePeekMessage(msg));
        break;

      case 'stt_final': {
        setSttPeek(EMPTY_VOICE_PEEK);
        if (msg.text) {
          setChunks((prev) => [
            ...prev,
            {
              chunkId: msg.chunkId,
              text: msg.text,
              timestamp: msg.timestamp || new Date().toISOString(),
              linkedCards: [],
              source: 'voice' as const,
            },
          ]);
        }
        break;
      }

      // End-of-turn (Smart Turn) verdict for the utterance the server has heard
      // so far. The client asked with check_turn; see lib/voiceTurn.ts.
      case 'turn': {
        const verdict = parseTurnMessage(msg);
        if (verdict) setTurnVerdict(verdict);
        break;
      }

      case 'stt_ready':
        break;

      case 'stt_error':
        setSttPeek(EMPTY_VOICE_PEEK);
        setError(msg.message || 'Server STT error');
        break;

      case 'tts_ready': {
        if (msg.voices && Array.isArray(msg.voices)) {
          setTtsVoices(msg.voices);
        }
        break;
      }

      case 'tts_audio_header': {
        // Phase B.1: header precedes a raw binary PCM16 frame on this socket.
        if (pendingTtsHeaderRef.current) {
          console.warn('[LiveAssistSocket] tts_audio_header overwrote pending header (previous binary frame never arrived)');
        }
        pendingTtsHeaderRef.current = msg;
        setTtsPlaying(true);
        break;
      }

      case 'tts_done': {
        window.dispatchEvent(new CustomEvent('tts_done', { detail: msg }));
        break;
      }

      case 'tts_error': {
        setTtsPlaying(false);
        setError(msg.message || 'TTS error');
        break;
      }

      case 'error':
        setError(msg.message);
        break;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Phase B.1: pair tts_audio_header JSON with its binary PCM16 frame.
  const pendingTtsHeaderRef = useRef<Record<string, unknown> | null>(null);
  const handleBinary = useCallback((buffer: ArrayBuffer) => {
    const header = pendingTtsHeaderRef.current;
    if (!header) return;
    pendingTtsHeaderRef.current = null;
    window.dispatchEvent(new CustomEvent('tts_audio', {
      detail: { ...header, audioBuffer: buffer },
    }));
  }, []);

  // Clear any stale header on (re)connect so a leftover header from a dropped
  // connection cannot pair with the first binary frame of the new socket.
  const handleOpen = useCallback(() => {
    pendingTtsHeaderRef.current = null;
  }, []);

  const { isConnected, send, sendBinary, scheduleUpdate } = useWebSocketBase({
    path: '/ws/live-assist',
    onMessage: handleMessage,
    onBinary: handleBinary,
    onOpen: handleOpen,
    label: 'LiveAssistSocket',
  });

  const scheduleStreamingCardsUpdate = useCallback(() => {
    scheduleUpdate(() => {
      setStreamingCards(new Map(streamingCardsRef.current));
    });
  }, [scheduleUpdate]);

  const startSession = useCallback((config: LiveAssistConfig) => {
    send({ type: 'start_session', config } as unknown as Record<string, unknown>);
  }, [send]);

  const resumeSession = useCallback((sid: string, contextMode: ResumeContextMode) => {
    send({ type: 'resume_session', sessionId: sid, contextMode } as unknown as Record<string, unknown>);
  }, [send]);

  const sendChunk = useCallback((chunkId: string, text: string, timestamp: string, source?: 'voice' | 'text') => {
    setChunks((prev) => [
      ...prev,
      { chunkId, text, timestamp, linkedCards: [], source },
    ]);

    send({ type: 'transcript_chunk', chunkId, text, timestamp } as unknown as Record<string, unknown>);
  }, [send]);

  const pauseSession = useCallback(() => {
    send({ type: 'pause_session' });
  }, [send]);

  const unpauseSession = useCallback(() => {
    send({ type: 'unpause_session' });
  }, [send]);

  const stopSession = useCallback(() => {
    send({ type: 'stop_session' });
  }, [send]);

  const sendScreenFrame = useCallback((frame: { data: string; mimeType: string; source: string; capturedAt: number }) => {
    send({ type: 'screen_frame', ...frame } as unknown as Record<string, unknown>);
  }, [send]);

  const stopShare = useCallback(() => {
    send({ type: 'stop_share' });
  }, [send]);

  const updateConfig = useCallback((config: { agentName?: string; agentDescription?: string; skills?: string[] }) => {
    send({ type: 'update_config', config } as unknown as Record<string, unknown>);
  }, [send]);

  // Server-side STT + TTS methods (shared with useChatSocket)
  const { startStt, stopStt, checkTurn, startTts, stopTts, speakMessage } = useMediaCallbacks({
    send, setTtsPlaying, setSttPeek,
  });

  const togglePin = useCallback((chunkId: string) => {
    setPinnedChunkIds((prev) => {
      const next = new Set(prev);
      if (next.has(chunkId)) {
        next.delete(chunkId);
      } else {
        next.add(chunkId);
      }
      return next;
    });
  }, []);

  return {
    isConnected,
    sessionId,
    isPaused,
    chunks,
    cards,
    processingChunkIds,
    streamingCards,
    activeCardId,
    setActiveCardId,
    setChunks,
    setCards,
    startSession,
    resumeSession,
    sendChunk,
    pauseSession,
    unpauseSession,
    stopSession,
    updateConfig,
    lastConfigUpdate,
    error,
    startStt,
    stopStt,
    sendAudioBinary: sendBinary,
    sendScreenFrame,
    stopShare,
    sttPeek,
    turnVerdict,
    checkTurn,
    suggestedTitle,
    pinnedChunkIds,
    togglePin,
    startTts,
    stopTts,
    speakMessage,
    ttsPlaying,
    ttsVoices,
  };
}
