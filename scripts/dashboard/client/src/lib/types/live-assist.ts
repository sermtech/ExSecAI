import type { UiBlock } from '../agent-activity-types';

// Live Assist
export interface LiveAssistConfig {
  agentName: string;
  agentDescription: string;
  skills: string[];
  sessionMode: 'sliding' | 'fresh';
  transcriptionModel: string;
  sessionLabel?: string;
  vadMode?: 'auto' | 'push-to-talk';
  model?: string | null;
}

export interface TranscriptChunk {
  chunkId: string;
  text: string;
  timestamp: string;
  linkedCards: string[];
  edited?: boolean;
  editedAt?: string;
  source?: 'voice' | 'text';
}

export interface ActionCard {
  cardId: string;
  chunkId: string;
  title: string;
  summary: string;
  fullContent: string;
  skillsUsed: string[];
  timestamp: string;
  edited?: boolean;
  editedAt?: string;
  /** show_ui blocks the agent showed during this card's turn (docs/plans/2026-10-08-generative-ui.md). */
  ui?: UiBlock[];
}

export interface LiveAssistStats {
  duration: number;
  totalChunks: number;
  totalCards: number;
  tokensUsed: number;
  pausedDuration?: number;
}

export type ResumeContextMode = 'fresh' | 'full' | 'append';

export interface LiveAssistRun {
  runId: string;
  startedAt: string;
  endedAt: string | null;
  status: 'active' | 'paused' | 'completed';
  transcript: TranscriptChunk[];
  cards: ActionCard[];
  stats: LiveAssistStats;
  resumeContext?: {
    mode: ResumeContextMode;
    priorRunId?: string;
    contextSummary?: string;
  };
}

export interface LiveAssistSession {
  id: string;
  label: string;
  createdAt: string;
  endedAt: string | null;
  status: 'active' | 'paused' | 'stopped';
  config: LiveAssistConfig;
  runs: LiveAssistRun[];
  currentRunId: string | null;
}

export interface SessionMeta {
  id: string;
  label: string;
  createdAt: string;
  endedAt: string | null;
  status: 'active' | 'paused' | 'stopped';
  agentName: string;
  sessionMode: 'sliding' | 'fresh';
  duration: number;
  totalChunks: number;
  totalCards: number;
  totalRuns: number;
  fileName: string;
}

export type LiveAssistClientMessage =
  | { type: 'start_session'; config: LiveAssistConfig }
  | { type: 'transcript_chunk'; chunkId: string; text: string; timestamp: string }
  | { type: 'pause_session' }
  | { type: 'unpause_session' }
  | { type: 'resume_session'; sessionId: string; contextMode: ResumeContextMode }
  | { type: 'update_config'; config: { agentName?: string; agentDescription?: string; skills?: string[] } }
  | { type: 'stop_session' }
  | { type: 'stt_start'; config: { model?: string; language?: string } }
  | { type: 'stt_stop' };

export type LiveAssistServerMessage =
  | { type: 'session_started'; sessionId: string }
  | { type: 'session_resumed'; sessionId: string; runId: string }
  | { type: 'session_paused' }
  | { type: 'session_unpaused' }
  | { type: 'chunk_processing'; chunkId: string }
  | { type: 'card_start'; cardId: string; chunkId: string }
  | { type: 'card_delta'; cardId: string; text: string }
  /** `content` is the parsed card body; the streamed deltas were the raw response, markers included. */
  | { type: 'card_end'; cardId: string; title: string; summary: string; content: string; ui?: UiBlock[] }
  | { type: 'chunk_noop'; chunkId: string }
  | { type: 'session_ended' }
  | { type: 'stt_partial'; text: string }
  /** `reason` is OPTIONAL and only ever accompanies an EMPTY `text`: it is the
   *  server saying WHY a turn produced no transcript. Absent means no reason was
   *  given, which is the ordinary case and never an error. */
  | { type: 'stt_final'; text: string; chunkId: string; timestamp: string; reason?: string }
  | { type: 'stt_ready' }
  | { type: 'stt_error'; message: string }
  /** End-of-turn verdict answering a `check_turn`; `error` means scoring failed. */
  | { type: 'turn'; id: number; complete: boolean; p: number; ms?: number; error?: string }
  | { type: 'title_suggestion'; title: string }
  | { type: 'config_updated'; config: { agentName: string; agentDescription: string; skills: string[] } }
  | { type: 'tts_ready'; voice: string; voices: string[] }
  | { type: 'tts_started'; ttsSessionId: string; messageId: string; totalSegments: number }
  | { type: 'tts_audio_header'; ttsSessionId?: string; messageId?: string; chunkId?: string; sequence?: number; segmentIndex?: number; totalSegments?: number; sampleRate: number; byteLength: number; durationMs?: number; sentenceIndex?: number; text: string; isFinal: boolean }
  | { type: 'tts_done'; ttsSessionId: string; messageId: string }
  | { type: 'tts_error'; ttsSessionId?: string; messageId?: string; message: string }
  | { type: 'tts_buffer_status'; ttsSessionId: string; bufferedMs: number; state: 'low' | 'ok' | 'high' }
  | { type: 'error'; message: string };
