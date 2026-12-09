import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useWebSocketBase } from './useWebSocketBase';
import { useCaptureDeviceId } from '../lib/captureDeviceId';
import { useMediaCallbacks, type TtsAutoSender } from './useMediaCallbacks';
import type { LocationNote, TurnLocation } from '../lib/geolocation';
import { parseTurnMessage, parsePeekMessage, clearedPeekFor, EMPTY_VOICE_PEEK, type TurnVerdict, type VoicePeek } from '../lib/voiceTurn';
import type { ImageAttachment } from './useAttachments';
import type { ChatFactoryConfig, ChatFactoryStage, TraceEvent } from '../lib/types';
import { CHAT_TTS_SOURCE } from '../lib/tts-event-source';
import { openChatInPanel } from '../lib/chat-open';
import { createCaptureClaim, type CaptureClaim } from '../lib/captureClaim';
import { reduceActivity, attachActivityToRun, activitySeed, toolItemsFrom } from '../lib/agent-activity';
import type { ActivityRecord } from '../lib/agent-activity-types';
import { useStopControl } from './useStopControl';
import { useOwnTurn, ownTurnKey } from './useOwnTurn';
import { parseTurnStopped, restoredDraftText, cancelledNoticeText, STOP_UNCONFIRMED_TEXT } from '../lib/turn-stop';
import { parsePromptQueued, parsePromptDequeued, parseQueuedSnapshot, moveToEnd, withQueuedBubbles } from '../lib/prompt-queue';

/**
 * Server messages that belong to ONE main chat's turn and carry its `chatId`
 * (routes/realtime/chat.js#sendToChat). Dropped when they name a chat this tab is
 * not showing. Not in here: chat_history (it changes which chat is
 * shown) and the socket-wide voice, TTS, model and chat-list messages.
 */
const CHAT_SCOPED_TYPES = new Set([
  'user_message_received', 'text_delta', 'thinking', 'activity', 'tool_start', 'tool_end',
  'turn_end', 'agent_end', 'turn_stopped', 'api_error', 'error', 'status', 'chat_status', 'session_contaminated',
  'fast_override_updated', 'agent_changed', 'prompt_queued', 'prompt_dequeued',
  'factory_pipeline_start', 'factory_stage_start', 'factory_stage_complete', 'factory_stage_error',
  'factory_context_injected', 'factory_pipeline_complete', 'factory_pipeline_skipped',
  'factory_evaluation_result', 'factory_config_updated',
  'subtask_spawn', 'subtask_activity', 'subtask_complete', 'subtask_error',
]);

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  /** A system line that is a NOTICE, not a failure ("Stopped", "Model changed
   *  to ..."): drawn muted. Absent: an error, drawn in the error colour. */
  tone?: 'muted';
  /** The run's agent activity, on the run's LAST assistant message: the saved
   *  record from history, or the live record attached at agent_end / error. */
  activity?: ActivityRecord;
  channelId?: string;
  imageCount?: number;
  /** Set on a turn sent while location sharing was ON: the accuracy it carried,
   *  or why it carried nothing. Absent while sharing is off. Local to this
   *  browser -- the server neither stores nor returns it. */
  location?: LocationNote;
  /** Set on a stored agent switch (`routes/realtime/chat.js#applyAgentRole`):
   *  `kind: 'agent_role'` with the role's name in `agent`. */
  kind?: 'agent_role';
  agent?: string;
}

/**
 * A stored message as the transcript SHOWS it (LIBA-13, calm fixes 2026-10-27).
 * The server keeps an agent switch in history as `[Agent switched to <name>]`
 * followed by the role's whole text -- the model needs the role -- and after a
 * reload that came back as a red line carrying the agent's .md. On screen it is
 * the same muted notice the live `agent_changed` line is, naming the agent only.
 * The server tags the message (`kind: 'agent_role'`, `agent`); the PREFIX match
 * remains only to read switches stored before the tag existed, which carry none.
 */
const AGENT_SWITCH_PREFIX = /^\[Agent switched to ([^\]\n]+)\]/;
function displayHistoryMessage(m: ChatMessage): ChatMessage {
  if (m.role !== 'system') return m;
  const agent = m.kind === 'agent_role' ? m.agent : AGENT_SWITCH_PREFIX.exec(m.content)?.[1];
  return agent ? { ...m, content: `Agent switched to ${agent}`, tone: 'muted' } : m;
}

export interface UseChatSocketOptions {
  /**
   * Where this socket gets the position it attaches to every outgoing turn.
   *
   * Injected rather than read from a context inside the hook so the wire can be
   * tested without a provider, and so the ordering is explicit: the ONE place
   * that decides is `ChatSocketProvider`. A socket with no source simply sends
   * no location -- a capability check, not a swallowed failure.
   */
  locationForTurn?: () => Promise<TurnLocation>;
  /**
   * A PINNED socket shows this one General chat and nothing else: a second
   * General chat in a split pane (components/chat/GeneralPinnedPane.tsx). It
   * names the chat on every connect, never reads or writes the window's reload
   * memory (that is the main socket's), and declares no capture device, so the
   * marker tap never counts it. Fixed for the hook's life -- a different chat
   * is a different pane, keyed by chat.
   */
  pinnedChatId?: string;
}

export type ChatBackendName = 'pi' | 'claude-code';

/**
 * The chat a harness switch CONTINUED (chat UX plan E): a used chat picked onto the
 * other harness is left whole and a new chat carries on from it. The server sends
 * it on the new chat's `chat_history` (General) or `chat_created` (workspace).
 */
export interface ContinuedFrom { chatId: string; title: string | null }

export type AgentPhase =
  | 'idle'
  | 'preparing'
  | 'thinking'
  | 'preparing-response'
  | 'tool-running'
  | 'processing-results'
  | 'streaming'
  | 'continuing'
  | 'compacting'
  | 'retrying';

interface UseChatSocketReturn {
  messages: ChatMessage[];
  isConnected: boolean;
  /** How many `error` replies this socket has received: a change means a request was refused. */
  errorCount: number;
  isStreaming: boolean;
  isThinking: boolean;
  currentStreamText: string;
  /** The run in flight's activity (thinking, tools), folded from `activity`
   *  wire messages; null when no run is in flight. The ONE source of which tool
   *  is running -- agentPhase is derived from it. */
  liveActivity: ActivityRecord | null;
  statusMessage: string | null;
  agentPhase: AgentPhase;
  phaseStartedAt: number;
  // Active chat metadata
  chatId: string | null;
  chatTitle: string | null;
  parentChatId: string | null;
  parentMessageId: string | null;
  // Per-chat Fast-mode override (null = inherit global) + the global setting.
  fastOverride: boolean | null;
  fastGlobal: boolean;
  setFastOverride: (value: boolean | null) => void;
  // Generation counter; bumps every time chat_list_updated fires so
  // the history panel knows to refetch.
  chatListVersion: number;
  /** Fire an unrequested turn about the screen. No user message is added. */
  sendProactivePrompt: (images: ImageAttachment[]) => void;
  /**
   * Send to the chat ON SCREEN (`chatId`), named on the wire so the server runs
   * it there or refuses it. False = not taken (no chat shown yet, socket not
   * open): nothing is shown as sent, and the caller keeps the words.
   */
  sendPrompt: (text: string, images?: ImageAttachment[], options?: { includeGraph?: boolean; includeInsights?: boolean; phoenix?: boolean; messageId?: string }) => boolean;
  /** First press: a plain stop. A press while `isStopping`: a force stop. */
  abort: () => void;
  /** A stop was sent and the server has not yet confirmed it (`turn_stopped`). */
  isStopping: boolean;
  /**
   * Ids of the user messages the server is HOLDING for this chat (sent while it was
   * busy), in the order they will run (lib/prompt-queue.ts). Their bubbles are drawn
   * after the running turn, with a Queued chip.
   */
  queuedIds: string[];
  /** Take a held prompt back (`cancel_queued`); its bubble goes when the server confirms. */
  cancelQueued: (messageId: string) => void;
  /** The same, and its words go back to THIS tab's composer (onRestoreDraftRef). */
  editQueued: (messageId: string) => void;
  /** New chat on `backend`, else on the on-screen chat's backend. Never a backend switch, which lands on the latest chat. */
  /**
   * `keepRole`: this window's OWN New (header, Alt+N, "Discard and start new") -- the
   * server makes the new chat a General Manager when the chat on screen is one. The
   * navigator "+" never sends it, so it cannot make a second GM.
   */
  newSession: (backend?: ChatBackendName, opts?: { keepRole?: boolean }) => void;
  /** New chat, then send `text` into it once its chat_history lands. False = not
   *  sent (socket not open): the caller keeps the words. A failed New chat shows
   *  them in a notice. */
  newSessionThenSend: (text: string) => boolean;
  /** `pin`: pin the chat in the same step (the server's set_agent). */
  /** `harness`: Chief's + only -- the server keeps it for the General Manager role. */
  setAgent: (agent: string, opts?: { pin?: boolean; harness?: ChatBackendName }) => void;
  reloadModel: (modelSpec?: string | null) => void;
  // Active agent backend (Pi in-process vs local Claude Code CLI) + switcher.
  backend: ChatBackendName;
  setBackend: (backend: ChatBackendName) => void;
  /** Whether a person is watching the chat this socket shows (panel open on it,
   *  page visible). Only a watched chat's answer ends read; the rest go unread.
   *  Re-sent on every reconnect. The ONE caller is ChatPanel. */
  setWatching: (watching: boolean) => void;
  // Chat history actions
  openChat: (id: string) => void;
  rewindToMessage: (messageId: string) => void;
  /** Put back what the last rewind removed, in the same chat (`undo_rewind`). */
  undoRewind: () => void;
  /** A new chat holding this user message's exchange and all before it; the tab moves to it. */
  forkFromMessage: (messageId: string) => void;
  renameChat: (id: string, title: string) => void;
  pinChat: (id: string, pinned: boolean) => void;
  archiveChat: (id: string, archived: boolean) => void;
  deleteChat: (id: string) => void;
  listChats: () => void;
  // Fired after a rewind with the prompt that should populate the textarea (and the undo banner).
  onRewoundPromptRef: React.MutableRefObject<((prompt: string) => void) | null>;
  // Fired when the chat now shown CONTINUES another one on `backend` (a harness
  // switch on a used chat); the panel toasts it.
  onContinuedFromRef: React.MutableRefObject<((from: ContinuedFrom, backend: ChatBackendName) => void) | null>;
  // Fired on `turn_stopped` with the words of prompts that were queued and never
  // reached the agent; the view APPENDS them to the composer (nothing typed is lost).
  onRestoreDraftRef: React.MutableRefObject<((text: string) => void) | null>;
  // Server-side STT support
  startStt: (config?: { model?: string; language?: string; vadMode?: string; initialBufferMs?: number }) => void;
  /** `turnId` names the turn being closed; see useMediaCallbacks#stopStt. */
  stopStt: (opts?: { turnId?: number | null }) => void;
  sendAudioBinary: (buffer: ArrayBuffer) => void;
  /** Live partial text WITH the turn it belongs to -- two voice sessions share
   *  this socket, and a partial is only the owner's to display. */
  sttPeek: VoicePeek;
  /**
   * `turnId` is the server saying which voice session opened the turn.
   * `reason` is the server saying WHY a final came back with no text, and is
   * OPTIONAL: absent means no reason was given, which is the ordinary case.
   */
  sttResult: {
    text: string; chunkId: string; timestamp: string;
    turnId?: number | null; reason?: string;
  } | null;
  /** Last end-of-turn verdict from the server (null until one arrives). */
  turnVerdict: TurnVerdict | null;
  /** The server's `stt_accepted` ack for a `stt_start`; a new object per message. */
  sttAccepted?: { turnId: number | null; at: number } | null;
  /** The server's `stt_error` for a turn; a new object per message. Ends the
   *  capture session's final wait for that turn early (useVoiceSession). */
  sttError?: { turnId: number | null; message: string; at: number } | null;
  /** Ask whether the utterance so far sounds finished; answered as `turnVerdict`. */
  checkTurn: (id: number) => void;
  /**
   * Arbitrates the ONE server-side STT stream this connection has between the two
   * capture sessions that ride it -- the composer's microphone and the hands-free
   * wake agent. Per connection, so it lives here rather than in a module-level
   * registry. See lib/captureClaim.ts.
   */
  captureClaim: CaptureClaim;
  // TTS support
  startTts: (config?: { voice?: string; speed?: number; warm?: boolean }) => void;
  stopTts: (ttsSessionId?: string) => void;
  speakMessage: (text: string, messageId: string, ttsSessionId: string, options?: { autoPlay?: boolean }) => void;
  sendTtsBufferStatus: (status: { ttsSessionId: string; bufferedMs: number; state: 'low' | 'ok' | 'high' }) => void;
  ttsPlaying: boolean;
  ttsVoices: string[];
  // Callback ref fired with (text, messageId) when a single turn ends with text.
  onTurnEndRef: React.MutableRefObject<((text: string, messageId: string) => void) | null>;
  // Callback ref fired ONCE when the agent finishes all its responses (agent_end),
  // carrying the final turn's text/id ('' when the response produced no text).
  onAgentEndRef: React.MutableRefObject<((text: string, messageId: string) => void) | null>;
  /** Opt this socket in or out of server-driven live speech (`tts_auto`). */
  setTtsAuto: TtsAutoSender;
  /** This tab started the turn now running in this chat (hooks/useOwnTurn.ts). */
  ownTurn: boolean;
  /** The same, read at once (inside onTurnEndRef / onAgentEndRef). */
  isOwnTurn: () => boolean;
  /** Runs synchronously when an own turn starts, BEFORE the prompt frame. */
  onOwnTurnStartRef: React.MutableRefObject<(() => void) | null>;
  // Callback ref fired with server's persisted chatModel on connect
  onServerModelSyncRef: React.MutableRefObject<((model: string | null) => void) | null>;
  // Factory pipeline state
  factoryConfig: ChatFactoryConfig | null;
  factoryPipeline: ChatFactoryStage[];
  isFactoryRunning: boolean;
  setFactoryConfig: (config: ChatFactoryConfig | null) => void;
  skipFactory: () => void;
  /**
   * `subtask_*` trace events for subagents spawned by THIS chat, in arrival
   * order. Deliberately the raw event list rather than derived rows: the task
   * page's SubagentPanel already owns that derivation, and a second copy of it
   * is how the two views start disagreeing about what "running" means.
   */
  subagentTrace: TraceEvent[];
}

/** The General chat this WINDOW shows, so a reload re-opens it (sessionStorage). */
export const MAIN_CHAT_ID_STORAGE_KEY = 'secretary-main-chat-id';

export function useChatSocket(options?: UseChatSocketOptions): UseChatSocketReturn {
  // Behind a ref so a freshly-identified location source does not rebuild
  // sendPrompt -- and everything that depends on it -- on every render. Seeded
  // at mount so the very first turn already has it.
  const locationForTurnRef = useRef(options?.locationForTurn);
  useEffect(() => { locationForTurnRef.current = options?.locationForTurn; }, [options?.locationForTurn]);
  const [pinnedChatId] = useState(options?.pinnedChatId);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [currentStreamText, setCurrentStreamText] = useState('');
  const [liveActivity, setLiveActivityState] = useState<ActivityRecord | null>(null);
  // Index into liveActivity.items where the current STEP (model call) began, so
  // the phase reads "tools of this step" exactly as the old per-turn list did.
  const [turnItemStart, setTurnItemStart] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [turnCount, setTurnCount] = useState(0);
  const [sttPeek, setSttPeek] = useState<VoicePeek>(EMPTY_VOICE_PEEK);
  const [sttResult, setSttResult] = useState<{
    text: string; chunkId: string; timestamp: string;
    turnId?: number | null; reason?: string;
  } | null>(null);
  const [turnVerdict, setTurnVerdict] = useState<TurnVerdict | null>(null);
  const [sttAccepted, setSttAccepted] = useState<{ turnId: number | null; at: number } | null>(null);
  const [sttError, setSttError] = useState<{ turnId: number | null; message: string; at: number } | null>(null);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsVoices, setTtsVoices] = useState<string[]>([]);
  const [factoryConfig, setFactoryConfigState] = useState<ChatFactoryConfig | null>(null);
  const [factoryPipeline, setFactoryPipeline] = useState<ChatFactoryStage[]>([]);
  const [isFactoryRunning, setIsFactoryRunning] = useState(false);
  const [subagentTrace, setSubagentTrace] = useState<TraceEvent[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [chatTitle, setChatTitle] = useState<string | null>(null);
  const [parentChatId, setParentChatId] = useState<string | null>(null);
  const [parentMessageId, setParentMessageId] = useState<string | null>(null);
  // Per-chat Fast-mode override (null = inherit global) + the global setting,
  // both server-sourced so the chat button reflects the true effective state.
  const [fastOverride, setFastOverrideState] = useState<boolean | null>(null);
  const [fastGlobal, setFastGlobal] = useState<boolean>(false);
  const [errorCount, setErrorCount] = useState(0);
  const [chatListVersion, setChatListVersion] = useState(0);
  const [backend, setBackendState] = useState<ChatBackendName>('pi');
  // The chat's held prompts, in queue order (prompt_queued / prompt_dequeued / chat_history.queued).
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  // Held prompts this tab asked to EDIT: their words come back to this composer when
  // the server confirms the take-back (another tab's Remove must not fill it).
  const editingIdsRef = useRef<Set<string>>(new Set());
  // Read by sendPrompt: a prompt sent while a turn runs is shown queued at once.
  const isStreamingRef = useRef(false);
  isStreamingRef.current = isStreaming;

  // Pre-fetch TTS voices from REST API so the settings modal shows them immediately
  useEffect(() => {
    const BASE = import.meta.env.VITE_API_BASE || '/api';
    fetch(`${BASE}/tts/voices`)
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (data && Array.isArray(data)) {
          // REST returns [{id, name, language}], extract IDs to match WebSocket format
          const ids = data.map((v: { id?: string }) => v.id || v).filter(Boolean) as string[];
          setTtsVoices((prev) => prev.length > 0 ? prev : ids);
        }
      })
      .catch(() => { /* TTS may not be available */ });
  }, []);

  const streamTextRef = useRef('');
  // The live record's source of truth: handleMessage folds into the ref, so
  // several messages delivered in one batch never fold into a stale state value.
  const liveActivityRef = useRef<ActivityRecord | null>(null);
  const setLiveActivity = (record: ActivityRecord | null) => {
    liveActivityRef.current = record;
    setLiveActivityState(record);
    if (!record) setTurnItemStart(0);
  };
  /** The run is over: its live record goes onto the run's last assistant message. */
  const settleLiveActivity = () => {
    const record = liveActivityRef.current;
    if (record) setMessages((prev) => attachActivityToRun(prev, record));
    setLiveActivity(null);
  };
  // Text of each prompt this socket sent, by messageId, until the server accepts it
  // (user_message_received) or refuses it (chat_missing). A refusal can arrive after
  // a chat_history replaced the transcript, so the words cannot be read back from it.
  const sentPromptsRef = useRef<Map<string, string>>(new Map());
  const onTurnEndRef = useRef<((text: string, messageId: string) => void) | null>(null);
  const onAgentEndRef = useRef<((text: string, messageId: string) => void) | null>(null);
  // The most recent completed turn's text/id, so agent_end can announce the
  // final answer once (the chime, and auto-play in 'final' mode, ride agent_end,
  // not per-turn -- an agentic answer with N tool turns must chime/speak ONCE;
  // 'live' auto-play is spoken by the server, see tts_auto).
  const lastTurnRef = useRef<{ text: string; id: string } | null>(null);
  const onServerModelSyncRef = useRef<((model: string | null) => void) | null>(null);
  const onRewoundPromptRef = useRef<((prompt: string) => void) | null>(null);
  const onContinuedFromRef = useRef<((from: ContinuedFrom, backend: ChatBackendName) => void) | null>(null);
  const onRestoreDraftRef = useRef<((text: string) => void) | null>(null);
  // Set by turn_stopped, cleared by the next prompt: the stopped run may still
  // deliver one agent_end, which must not chime or auto-play as if it finished.
  const ignoreLateEndRef = useRef(false);
  // Whether THIS tab started the turn running in the chat on screen: only such a
  // turn is read aloud here (docs/plans/2026-10-27-tts-per-device-spec.md D1).
  const { ownTurn, isOwnTurn, onOwnTurnStartRef, begin: beginOwnTurn, share: shareOwnTurn, end: endOwnTurn } =
    useOwnTurn(ownTurnKey(null, chatId));
  const { isStopping, abort: stopAbort, settle: settleStop } = useStopControl(() => {
    endOwnTurn();
    setIsStreaming(false);
    setIsThinking(false);
    setStatusMessage(null);
    settleLiveActivity();
    setMessages((prev) => [...prev, {
      id: 'stop-unconfirmed-' + Date.now(),
      role: 'system' as const,
      content: STOP_UNCONFIRMED_TEXT,
      timestamp: Date.now(),
    }] as ChatMessage[]);
  });

  // THE CHAT ON SCREEN, as the last chat_history named it -- the ONLY writer
  // (2026-10-18). The chat filter below and every send read it. It used to be
  // re-copied from React state on every render, and session_reset nulled that
  // state, which switched the filter off until the next chat_history.
  const chatIdRef = useRef<string | null>(null);
  // The request that is MOVING this tab to another chat (open, new, fork, backend
  // switch), until the server answers it: a chat_history or an error echoing its
  // requestId. While set, sendPrompt refuses -- the words would name the chat the
  // tab is leaving. `thenSend`: words to send into the chat it lands on.
  const switchRef = useRef<{ requestId: string; thenSend: string | null } | null>(null);
  // sendPrompt, for the chat_history that completes a newSessionThenSend
  // (handleMessage has [] deps and is defined first).
  const sendPromptRef = useRef<((text: string) => boolean) | null>(null);

  // Phase timing refs
  const phaseStartedAtRef = useRef<number>(Date.now());
  const prevPhaseRef = useRef<AgentPhase>('idle');

  const handleMessage = useCallback((raw: Record<string, unknown>) => {
    const msg = raw as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    // The answer to the switch this tab asked for: the hold on sending ends here.
    // An answer to an older, superseded switch leaves the newer one holding.
    const answered = typeof msg.requestId === 'string' && switchRef.current?.requestId === msg.requestId
      ? switchRef.current : null;
    if (answered) switchRef.current = null;
    // Every main chat runs on its own, so this socket can still receive the tail of a
    // turn in a chat it has just left. Such an event names its chat; one for a chat
    // this tab is not showing must not land in the transcript on screen.
    // EXCEPT a chat_missing refusal: it names the REFUSED chat, which the person may
    // already have left, so the filter would drop exactly the notice that keeps their
    // words from vanishing.
    const isRefusal = msg.type === 'error' && msg.code === 'chat_missing'
      && typeof msg.messageId === 'string';
    if (!isRefusal && CHAT_SCOPED_TYPES.has(msg.type) && typeof msg.chatId === 'string'
      && chatIdRef.current && msg.chatId !== chatIdRef.current) {
      return;
    }
    switch (msg.type) {
      case 'user_message_received': {
        // The server accepted that prompt: its words no longer need remembering.
        if (typeof msg.message?.id === 'string') {
          // Its turn is STARTING (the server echoes at start): not queued any more --
          // also for a prompt marked queued locally that the server ran at once.
          const startedId = msg.message.id as string;
          setQueuedIds((prev) => (prev.includes(startedId) ? prev.filter((id) => id !== startedId) : prev));
          // THIS tab's prompt starting is a new run: a previous run's record (one whose
          // terminal event never came) is not this run's. Only its own: a channel's
          // message echoed mid-run (Telegram into the running turn) starts no run.
          if (sentPromptsRef.current.has(startedId)) setLiveActivity(null);
          sentPromptsRef.current.delete(startedId);
        }
        // A fresh response is starting: drop any final-turn left over from a
        // prior response that ended without agent_end (e.g. an abort).
        lastTurnRef.current = null;
        // Every tab on the chat receives it, the sender included -- which already
        // shows it under the same id (sendPrompt).
        if (msg.message) {
          setMessages((prev) => (prev.some((m) => m.id === msg.message.id)
            ? prev : [...prev, msg.message as ChatMessage]));
        }
        break;
      }

      case 'prompt_queued': {
        // HELD by the server behind the running turn. The sender already shows the
        // bubble (and marked it queued); another tab's prompt gets one here.
        const held = parsePromptQueued(msg);
        if (!held) break;
        setMessages((prev) => withQueuedBubbles(prev, [held], Date.now()) as ChatMessage[]);
        setQueuedIds((prev) => (prev.includes(held.messageId) ? prev : [...prev, held.messageId]));
        break;
      }

      case 'prompt_dequeued': {
        const dq = parsePromptDequeued(msg);
        if (!dq) break;
        setQueuedIds((prev) => prev.filter((id) => id !== dq.messageId));
        const editing = editingIdsRef.current.delete(dq.messageId);
        if (dq.outcome === 'cancelled') {
          // Taken back (here or in another tab): it never ran and was never saved.
          sentPromptsRef.current.delete(dq.messageId);
          setMessages((prev) => prev.filter((m) => m.id !== dq.messageId));
          if (editing && dq.text) onRestoreDraftRef.current?.(dq.text);
        } else if (dq.outcome === 'started') {
          // Its turn starts now: it follows the reply it waited behind, and the chat
          // is busy again. Sent from this tab, the turn is this tab's own (spoken here).
          setMessages((prev) => moveToEnd(prev, dq.messageId));
          if (sentPromptsRef.current.has(dq.messageId)) beginOwnTurn();
          ignoreLateEndRef.current = false;
          lastTurnRef.current = null;
          setIsStreaming(true);
        }
        // 'not_held': this tab's cancel came too late; the message has started and stays.
        break;
      }

      case 'text_delta': {
        setIsStreaming(true);
        streamTextRef.current += msg.delta;
        scheduleStreamTextUpdate();
        break;
      }

      case 'thinking': {
        setIsThinking(msg.isThinking);
        break;
      }

      // Agent activity (thinking, tools) of the run in flight. The legacy
      // tool_start / tool_end messages still arrive and are deliberately NOT
      // read: this record is the one source of which tool is running.
      case 'activity': {
        if (msg.event && typeof msg.harness === 'string' && msg.reported) {
          setLiveActivity(reduceActivity(liveActivityRef.current, msg.event, {
            harness: msg.harness, reported: msg.reported, now: Date.now(),
          }));
        }
        break;
      }

      case 'turn_end': {
        const text = streamTextRef.current.trim();
        if (text) {
          const turnMsg: ChatMessage = {
            id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            role: 'assistant',
            content: text,
            timestamp: Date.now(),
          };
          setMessages((prev) => [...prev, turnMsg] as ChatMessage[]);
          onTurnEndRef.current?.(text, turnMsg.id);
          lastTurnRef.current = { text, id: turnMsg.id };
        }
        streamTextRef.current = '';
        setCurrentStreamText('');
        setTurnItemStart(liveActivityRef.current?.items.length ?? 0);
        setIsThinking(false);
        setTurnCount((c) => c + 1);
        break;
      }

      case 'turn_stopped': {
        // (A turn_stopped naming another chat never gets here: CHAT_SCOPED_TYPES.)
        const stopped = parseTurnStopped(msg);
        settleStop();
        endOwnTurn();
        // Keep what streamed before the stop, as a finished message but WITHOUT
        // the per-turn / end-of-run announcements (no chime, no TTS auto-play).
        const partial = streamTextRef.current.trim();
        streamTextRef.current = '';
        setCurrentStreamText('');
        lastTurnRef.current = null;
        const restoredIds = new Set(stopped.restored.map((r) => r.messageId).filter((id): id is string => id !== null));
        for (const id of restoredIds) sentPromptsRef.current.delete(id);
        setQueuedIds((prev) => prev.filter((id) => !restoredIds.has(id)));
        setMessages((prev) => {
          const next = prev.filter((m) => !restoredIds.has(m.id));
          if (partial) {
            next.push({
              id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
              role: 'assistant', content: partial, timestamp: Date.now(),
            });
          }
          if (stopped.cancelled > 0) {
            next.push({
              id: 'stop-cancelled-' + Date.now(), role: 'system',
              content: cancelledNoticeText(stopped.cancelled), timestamp: Date.now(),
            });
          }
          return next as ChatMessage[];
        });
        settleLiveActivity();
        setIsStreaming(false);
        setIsThinking(false);
        setStatusMessage(null);
        setTurnCount(0);
        ignoreLateEndRef.current = true;
        const draft = restoredDraftText(stopped.restored);
        if (draft !== null) onRestoreDraftRef.current?.(draft);
        break;
      }

      case 'agent_end': {
        settleStop();
        // The stopped run's own late agent_end: the stop already ended the turn.
        if (ignoreLateEndRef.current) {
          ignoreLateEndRef.current = false;
          break;
        }
        const remaining = streamTextRef.current.trim();
        if (remaining) {
          const endMsg: ChatMessage = {
            id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            role: 'assistant',
            content: remaining,
            timestamp: Date.now(),
          };
          setMessages((prev) => [...prev, endMsg] as ChatMessage[]);
          onTurnEndRef.current?.(remaining, endMsg.id);
          lastTurnRef.current = { text: remaining, id: endMsg.id };
          streamTextRef.current = '';
          setCurrentStreamText('');
        }
        // The agent has finished ALL its responses -- announce exactly once
        // (chime + TTS auto-play ride this, not per-turn). Carry the final
        // turn's text/id; '' when the whole response produced no text.
        {
          const finalTurn = lastTurnRef.current;
          onAgentEndRef.current?.(finalTurn?.text ?? '', finalTurn?.id ?? '');
          lastTurnRef.current = null;
        }
        // AFTER onAgentEndRef: 'final' mode reads isOwnTurn() in there.
        endOwnTurn();
        settleLiveActivity();
        setIsStreaming(false);
        setIsThinking(false);
        setStatusMessage(null);
        setTurnCount(0);
        break;
      }

      case 'chat_history': {
        // The chat's held prompts are not in its history (never saved): the snapshot
        // names them, so a reloaded or late tab still shows each one queued.
        const held = parseQueuedSnapshot(msg.queued);
        if (msg.messages && Array.isArray(msg.messages)) {
          setMessages(withQueuedBubbles((msg.messages as ChatMessage[]).map(displayHistoryMessage), held, Date.now()) as ChatMessage[]);
        }
        setQueuedIds(held.map((h) => h.messageId));
        if (msg.chatId !== undefined && msg.chatId !== chatIdRef.current) editingIdsRef.current.clear();
        // The agent started a fresh chat (chat_control): say where the old one went.
        // A fork needs nothing -- the "Branched from" banner covers it.
        if (msg.movedFrom?.action === 'new_chat') {
          const title = msg.movedFrom.title;
          setMessages((prev) => [...prev, {
            id: 'sys-fresh-' + Date.now(),
            role: 'system',
            tone: 'muted',
            content: `Fresh chat started. The previous chat${title ? ` "${title}"` : ''} is in the sidebar.`,
            timestamp: Date.now(),
          }] as ChatMessage[]);
        }
        streamTextRef.current = '';
        setCurrentStreamText('');
        // The run in flight's activity so far (null when idle): a reconnect
        // mid-run gets back the tools it already ran. Absent = null.
        setLiveActivity(activitySeed(msg.runActivity));
        // Active backend (server is source of truth). Pi vs Claude Code.
        if (msg.chatBackend !== undefined) {
          setBackendState(msg.chatBackend === 'claude-code' ? 'claude-code' : 'pi');
        }
        // Sync chat model from server (single source of truth). The model field
        // depends on the active backend: chatModel (Pi) vs chatClaudeModel (Claude).
        if (msg.chatModel !== undefined || msg.chatBackend !== undefined) {
          const activeModel = msg.chatBackend === 'claude-code'
            ? (msg.chatClaudeModel ?? null)
            : (msg.chatModel ?? null);
          onServerModelSyncRef.current?.(activeModel);
        }
        // Sync factory config from server
        if (msg.factoryConfig !== undefined) {
          setFactoryConfigState(msg.factoryConfig || null);
        }
        // A DIFFERENT chat means a different lane of work: the old chat's turn
        // state (thinking, status, factory run, subagent rows) is not this one's.
        // chat_status, sent right after, restores whether THIS chat is streaming.
        // Compared against the ref rather than reset outright because a mid-turn
        // reconnect replays chat_history for the SAME chat, and blanking there
        // would hide work that is still running.
        if (msg.chatId !== undefined && msg.chatId !== chatIdRef.current) {
          setSubagentTrace([]);
          setIsStreaming(false);
          setIsThinking(false);
          setStatusMessage(null);
          setTurnCount(0);
          setFactoryPipeline([]);
          setIsFactoryRunning(false);
          lastTurnRef.current = null;
          ignoreLateEndRef.current = false;
          settleStop();
          endOwnTurn();
        }
        // NOW, not at the next render: the old chat's late events can arrive in the
        // same batch, and the chat filter above must already see the new chat.
        if (msg.chatId !== undefined) chatIdRef.current = msg.chatId ?? null;
        // Per WINDOW, so a reload re-opens the chat this window showed instead of
        // the server's default (newest chat of the default backend) -- a reload
        // once swapped the Claude chat on screen for an empty pi chat
        // (2026-10-15). sessionStorage, not localStorage or the shared chat_tabs
        // setting: what one window shows is not a device setting, and a phone
        // must not re-point the desktop.
        if (msg.chatId && !pinnedChatId) sessionStorage.setItem(MAIN_CHAT_ID_STORAGE_KEY, msg.chatId);
        // Active chat metadata (server is source of truth).
        if (msg.chatId !== undefined) setChatId(msg.chatId ?? null);
        if (msg.chatTitle !== undefined) setChatTitle(msg.chatTitle ?? null);
        if (msg.parentChatId !== undefined) setParentChatId(msg.parentChatId ?? null);
        if (msg.parentMessageId !== undefined) setParentMessageId(msg.parentMessageId ?? null);
        if (msg.fastOverride !== undefined) setFastOverrideState(msg.fastOverride ?? null);
        if (msg.fastGlobal !== undefined) setFastGlobal(!!msg.fastGlobal);
        // Rewind completed: fire textarea-repopulation callback with the prompt
        // (ChatPanel also shows its 8-second undo banner).
        if (msg.rewoundPrompt) {
          onRewoundPromptRef.current?.(msg.rewoundPrompt);
        }
        // A harness switch continued the chat this window showed in this new one.
        if (msg.continuedFrom) {
          onContinuedFromRef.current?.(msg.continuedFrom as ContinuedFrom, msg.chatBackend === 'claude-code' ? 'claude-code' : 'pi');
        }
        // newSessionThenSend: the new chat is now the one on screen, so the words go there.
        if (answered?.thenSend != null && !sendPromptRef.current?.(answered.thenSend)) {
          setMessages((prev) => [...prev, {
            id: 'err-' + Date.now(), role: 'system', content: `Message not sent: "${answered.thenSend}"`, timestamp: Date.now(),
          }] as ChatMessage[]);
        }
        break;
      }

      case 'chat_list_updated': {
        // Bump counter so useChatHistory refetches the session list.
        setChatListVersion((v) => v + 1);
        break;
      }

      case 'show_chat': {
        // The General Manager's `fleet show` ("Chief, show me the one that's
        // waiting"): the server sends it ONLY to the tab that started the turn,
        // once that turn ended. Opened like a Ctrl+K pick, so the panel's own row
        // path decides how (routes/realtime/chat.js#requestShow).
        if (typeof msg.key !== 'string' || !msg.key) {
          console.error('[ChatSocket] show_chat without a chat key', msg);
          break;
        }
        openChatInPanel(msg.key);
        break;
      }

      case 'fast_override_updated': {
        if (msg.fastOverride !== undefined) setFastOverrideState(msg.fastOverride ?? null);
        if (msg.fastGlobal !== undefined) setFastGlobal(!!msg.fastGlobal);
        break;
      }

      case 'chat_title_updated': {
        // Defensive: only apply if it targets the currently active chat.
        if (msg.chatId && chatIdRef.current && msg.chatId === chatIdRef.current) {
          setChatTitle(msg.title ?? null);
        }
        break;
      }

      case 'chat_status': {
        setIsStreaming(msg.isStreaming || false);
        if (!msg.isStreaming) { settleStop(); endOwnTurn(); }
        else ignoreLateEndRef.current = false;
        break;
      }

      case 'agent_changed': {
        setMessages((prev) => [...prev, {
          id: 'sys-' + Date.now(),
          role: 'system' as const,
          tone: 'muted' as const,
          content: `Agent switched to ${msg.agent}`,
          timestamp: Date.now(),
        }]);
        break;
      }

      case 'model_changed':
      case 'model_unchanged': {
        const content = msg.type === 'model_changed'
          ? `Model changed to ${msg.provider}/${msg.modelId}`
          : 'Model is already up to date';
        setMessages((prev) => [...prev, {
          id: 'sys-' + Date.now(),
          role: 'system' as const,
          tone: 'muted' as const,
          content,
          timestamp: Date.now(),
        }]);
        break;
      }

      case 'session_stats': {
        break;
      }

      case 'api_error': {
        // An ABORTED run was stopped (CHAT-22): say so quietly. It used to read
        // as a red "[Request aborted] Request was aborted." after the user's own Stop.
        const errMsg: ChatMessage = msg.stopReason === 'aborted'
          ? { id: 'api-err-' + Date.now(), role: 'system', tone: 'muted', content: 'Stopped', timestamp: Date.now() }
          : {
            id: 'api-err-' + Date.now(),
            role: 'system',
            content: `[API error] ${msg.error || 'Unknown error'}`,
            timestamp: Date.now(),
          };
        setMessages((prev) => [...prev, errMsg] as ChatMessage[]);
        setIsStreaming(false);
        settleStop();
        endOwnTurn();
        break;
      }

      case 'error': {
        // The server refused a prompt because the chat it names no longer exists
        // (deleted between the keypress and its arrival): un-show it as sent, and
        // keep its words in the notice. Nothing is re-sent -- there is nowhere to send it.
        if (msg.code === 'chat_missing' && typeof msg.messageId === 'string') {
          const refusedId = msg.messageId;
          const notice = msg.error || 'Message not sent';
          const remembered = sentPromptsRef.current.get(refusedId);
          sentPromptsRef.current.delete(refusedId);
          // The chat now on screen may be another one, with its own turn running.
          const onScreen = msg.chatId === chatIdRef.current;
          if (onScreen) { settleStop(); settleLiveActivity(); endOwnTurn(); }
          setMessages((prev) => {
            const words = remembered ?? prev.find((m) => m.id === refusedId)?.content;
            return [
              ...prev.filter((m) => m.id !== refusedId),
              { id: 'err-' + Date.now(), role: 'system', content: words !== undefined ? `${notice}: "${words}"` : notice, timestamp: Date.now() },
            ] as ChatMessage[];
          });
          if (onScreen) {
            setIsStreaming(false);
            setStatusMessage(null);
          }
          break;
        }
        setErrorCount((n) => n + 1);
        // A failed newSessionThenSend keeps its words visible in the notice.
        const errText = msg.error || 'Unknown error';
        const errMsg: ChatMessage = {
          id: 'err-' + Date.now(),
          role: 'system',
          content: answered?.thenSend != null ? `${errText}; message not sent: "${answered.thenSend}"` : errText,
          timestamp: Date.now(),
        };
        settleStop();
        settleLiveActivity();
        endOwnTurn();
        setMessages((prev) => [...prev, errMsg] as ChatMessage[]);
        setIsStreaming(false);
        // A failed session start (status 'initializing', then the throw) never gets
        // its status 'ready' -- the router sends that only on success -- so the
        // error itself must end the "Preparing..." phase.
        setStatusMessage(null);
        break;
      }

      case 'status': {
        const labels: Record<string, string> = {
          initializing: 'Initializing session...',
          compacting: 'Compacting context...',
          retrying: 'Retrying...',
          compaction_failed: 'Context compaction failed',
          ready: '',
        };
        const label = labels[msg.status] || msg.status;
        setStatusMessage(label || null);
        if (msg.status === 'compaction_failed') {
          setMessages((prev) => [...prev, {
            id: 'compact-err-' + Date.now(),
            role: 'system' as const,
            content: `Context compaction failed: ${(msg as { error?: string }).error || 'Unknown error'}. Consider starting a new session.`,
            timestamp: Date.now(),
          } as ChatMessage]);
        }
        break;
      }

      // Server-side STT messages
      case 'stt_partial': {
        setSttPeek(parsePeekMessage(msg));
        break;
      }

      case 'stt_final': {
        // The clear is ATTRIBUTED, like the partial it clears. An unattributed
        // one (the shared EMPTY_VOICE_PEEK, turnId null) is accepted by every
        // session on this socket, so one microphone finalizing blanked the live
        // captions of the other, mid-sentence.
        setSttPeek(clearedPeekFor(msg.turnId));
        // Published EVEN WHEN THE TEXT IS EMPTY. The final is what ENDS the
        // turn, and the capture session holds the connection's one stream until
        // it lands; dropping the empty one here kept the microphone claimed for
        // the session's whole deferred-final wait, so a wake word spoken
        // just after a silent dictation was refused as "the microphone is busy".
        // The hook delivers to no sink when the text is empty.
        // turnId travels with it: more than one voice session can share this
        // socket, and only the one that opened the turn may consume the result.
        // `reason` rides along UNCHANGED when the server sent one -- it is the
        // only way an empty final can say it was a FAILURE rather than silence,
        // and normalising an absent one to a string would erase that difference.
        setSttResult({
          text: msg.text ?? '', chunkId: msg.chunkId, timestamp: msg.timestamp,
          turnId: msg.turnId, reason: typeof msg.reason === 'string' ? msg.reason : undefined,
        });
        break;
      }

      // End-of-turn (Smart Turn) verdict for the utterance the server has heard
      // so far. The client asked with check_turn; see lib/voiceTurn.ts.
      case 'turn': {
        const verdict = parseTurnMessage(msg);
        if (verdict) setTurnVerdict(verdict);
        break;
      }

      case 'stt_accepted': {
        // A NEW object per message so an effect keyed on it fires even for a
        // repeat ack of the same turn (reconnect re-send).
        setSttAccepted({ turnId: typeof msg.turnId === 'number' ? msg.turnId : null, at: Date.now() });
        break;
      }

      case 'stt_ready': {
        break;
      }

      case 'stt_error': {
        const sttErrMsg: ChatMessage = {
          id: 'stt-err-' + Date.now(),
          role: 'system',
          content: 'STT Error: ' + (msg.message || 'Unknown error'),
          timestamp: Date.now(),
        };
        setMessages((prev) => [...prev, sttErrMsg] as ChatMessage[]);
        // ALSO published with its turn, exactly like stt_accepted (a NEW object
        // per message): the capture session waiting on that turn's final ends
        // the wait on it instead of running out its deadline (2026-10-08).
        setSttError({
          turnId: typeof msg.turnId === 'number' ? msg.turnId : null,
          message: typeof msg.message === 'string' ? msg.message : 'Unknown error',
          at: Date.now(),
        });
        break;
      }

      // TTS messages
      case 'tts_ready': {
        if (msg.voices && Array.isArray(msg.voices)) {
          setTtsVoices(msg.voices);
        }
        break;
      }

      case 'tts_started': {
        window.dispatchEvent(new CustomEvent('tts_started', { detail: { ...msg, __ttsSource: CHAT_TTS_SOURCE } }));
        break;
      }

      case 'tts_audio_header': {
        // Phase B.1: JSON header is immediately followed by a raw binary
        // PCM16 frame on the same socket. Stash the header so the binary
        // handler can pair them and dispatch a single tts_audio event with
        // an ArrayBuffer payload (no base64 decode on the main thread).
        if (pendingTtsHeaderRef.current) {
          console.warn('[ChatSocket] tts_audio_header overwrote pending header (previous binary frame never arrived)');
        }
        pendingTtsHeaderRef.current = msg;
        setTtsPlaying(true);
        break;
      }

      case 'tts_done': {
        window.dispatchEvent(new CustomEvent('tts_done', { detail: { ...msg, __ttsSource: CHAT_TTS_SOURCE } }));
        break;
      }

      // Live mode, browser backend: one sentence for the device to speak.
      // Republished like tts_* so useChatTts (which filters by source) speaks it.
      case 'speech_piece': {
        window.dispatchEvent(new CustomEvent('speech_piece', { detail: { ...msg, __ttsSource: CHAT_TTS_SOURCE } }));
        break;
      }

      // A live stream's queue drained with the run still going (tool call in
      // progress). Republished so useSpeechOutput stops counting this surface
      // as talking until the next piece -- see chat-tts-handlers.js.
      case 'tts_idle': {
        window.dispatchEvent(new CustomEvent('tts_idle', { detail: { ...msg, __ttsSource: CHAT_TTS_SOURCE } }));
        break;
      }

      case 'tts_error': {
        setTtsPlaying(false);
        // Republished like tts_started / tts_done. It is an END of speech, and the
        // listener that treats it as one (useSpeechOutput, which the wake gate
        // reads) never fired because this case dispatched nothing -- so one failed
        // answer left the app believing it was still talking.
        window.dispatchEvent(new CustomEvent('tts_error', { detail: { ...msg, __ttsSource: CHAT_TTS_SOURCE } }));
        const ttsErrMsg: ChatMessage = {
          id: 'tts-err-' + Date.now(),
          role: 'system',
          content: 'TTS Error: ' + (msg.message || 'Unknown error'),
          timestamp: Date.now(),
        };
        setMessages((prev) => [...prev, ttsErrMsg] as ChatMessage[]);
        break;
      }

      // --- Factory pipeline messages ---
      case 'factory_pipeline_start': {
        setIsFactoryRunning(true);
        setFactoryPipeline([]);
        break;
      }

      case 'factory_stage_start': {
        setFactoryPipeline((prev) => [
          ...prev,
          { stage: msg.stage as string, status: 'running' },
        ]);
        break;
      }

      case 'factory_stage_complete': {
        setFactoryPipeline((prev) =>
          prev.map((s) =>
            s.stage === msg.stage ? { ...s, status: 'done', detail: msg.detail || '' } : s
          ),
        );
        break;
      }

      case 'factory_stage_error': {
        setFactoryPipeline((prev) =>
          prev.map((s) =>
            s.stage === msg.stage ? { ...s, status: 'failed', detail: msg.error || '' } : s
          ),
        );
        break;
      }

      case 'factory_context_injected': {
        // Informational -- pipeline stages already track individual stage progress
        break;
      }

      case 'factory_pipeline_complete': {
        setIsFactoryRunning(false);
        break;
      }

      case 'factory_pipeline_skipped': {
        setIsFactoryRunning(false);
        setFactoryPipeline((prev) =>
          prev.map((s) => s.status === 'running' ? { ...s, status: 'skipped' } : s),
        );
        break;
      }

      case 'factory_evaluation_result': {
        const evalContent = msg.passed
          ? '[Factory Evaluation: PASSED]'
          : `[Factory Evaluation: FAILED] ${msg.feedback || ''}`;
        setMessages((prev) => [...prev, {
          id: 'sys-eval-' + Date.now(),
          role: 'system' as const,
          content: evalContent,
          timestamp: Date.now(),
        }]);
        break;
      }

      case 'factory_config_updated': {
        setFactoryConfigState(msg.config || null);
        break;
      }

      case 'factory_config': {
        // Response to get_factory_config request
        setFactoryConfigState(msg.sessionOverrides || null);
        break;
      }

      // --- Subagent trace (chat lane) ---
      // Appended raw and derived at render. `subtask_activity` is the chatty one
      // (one per step and one per tool call), which is why the panel shows step
      // N/max rather than a row per event.
      case 'subtask_spawn':
      case 'subtask_activity':
      case 'subtask_complete':
      case 'subtask_error': {
        setSubagentTrace((prev) => [...prev, msg as unknown as TraceEvent]);
        break;
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settleStop, endOwnTurn]);

  // Phase B.1: pair tts_audio_header JSON with its binary PCM16 frame.
  // The server guarantees order: header -> binary -> header -> binary ...
  const pendingTtsHeaderRef = useRef<Record<string, unknown> | null>(null);

  const handleBinary = useCallback((buffer: ArrayBuffer) => {
    const header = pendingTtsHeaderRef.current;
    if (!header) {
      // Unexpected stray binary frame -- drop it silently rather than crashing.
      return;
    }
    pendingTtsHeaderRef.current = null;
    window.dispatchEvent(new CustomEvent('tts_audio', {
      detail: { ...header, audioBuffer: buffer, __ttsSource: CHAT_TTS_SOURCE },
    }));
  }, []);

  // Whether a person watches the shown chat (setWatching), read at each connect.
  const watchingRef = useRef(false);

  // Clear any stale header on (re)connect so a leftover header from a dropped
  // connection cannot pair with the first binary frame of the new socket.
  // A switch the old socket never answered is over: the new socket names the chat
  // still on screen (chatPath), and words waiting to follow it are shown, not lost.
  const handleOpen = useCallback((ws: WebSocket) => {
    pendingTtsHeaderRef.current = null;
    // A new socket starts unwatched on the server; say so again if a person is.
    if (watchingRef.current) ws.send(JSON.stringify({ type: 'watch', watching: true }));
    const dropped = switchRef.current;
    switchRef.current = null;
    if (dropped?.thenSend != null) {
      const words = dropped.thenSend;
      setMessages((prev) => [...prev, {
        id: 'err-' + Date.now(), role: 'system', content: `Connection dropped, message not sent: "${words}"`, timestamp: Date.now(),
      }] as ChatMessage[]);
    }
  }, []);

  // The device this origin declared, on the URL. It is the ONLY routing signal
  // the server's marker tap accepts -- guessing would attribute one room's
  // conversation to a different room's recording -- and a socket without it
  // simply contributes no markers. Declaring the device reconnects this socket
  // once, which is the point: it happens on the first Rec tap, and the
  // capture that tap just started is the one that needs marking.
  const captureDeviceId = useCaptureDeviceId();

  // THE TAB NAMES ITS CHAT ON CONNECT (2026-10-18): a reconnect is shown the chat in
  // memory, a reload the one this window last showed (sessionStorage), and the
  // server's default only when there is neither. Read at each connect, so a chat
  // switch does not reconnect; a new device id does (a new function).
  const chatPath = useCallback(() => {
    const params = new URLSearchParams();
    if (pinnedChatId) {
      params.set('chat', pinnedChatId);
      return `/ws/chat?${params.toString()}`;
    }
    if (captureDeviceId) params.set('device', captureDeviceId);
    const chat = chatIdRef.current ?? sessionStorage.getItem(MAIN_CHAT_ID_STORAGE_KEY);
    if (chat) params.set('chat', chat);
    const query = params.toString();
    return query ? `/ws/chat?${query}` : '/ws/chat';
  }, [captureDeviceId, pinnedChatId]);

  const { isConnected, send, sendBinary, scheduleUpdate, wsRef } = useWebSocketBase({
    path: chatPath,
    onMessage: handleMessage,
    // A phone that changes network keeps a half-open socket that still reads
    // OPEN; silence for 35 s is the only way to learn it is dead.
    heartbeat: { intervalMs: 15000, timeoutMs: 20000 },
    onBinary: handleBinary,
    onOpen: handleOpen,
    label: 'ChatSocket',
  });

  // A DEAD LINK ENDS "THE AGENT IS ANSWERING" (2026-10-08). `isStreaming` is set
  // only by socket messages, so a drop mid-answer -- or a heartbeat death during
  // a server stall -- left it latched true, and the wake agent's reply wait read
  // it as an answer still going: 15:01:24 -> 15:08:01 on 2026-10-08, six minutes
  // forty seconds in 'speaking' after a turn that delivered nothing. The
  // reconnect's chat_status (and agent_history.turnActive) restores the truth.
  useEffect(() => {
    if (!isConnected) {
      setIsStreaming(false);
      settleStop();
    }
  }, [isConnected, settleStop]);

  const scheduleStreamTextUpdate = useCallback(() => {
    scheduleUpdate(() => {
      setCurrentStreamText(streamTextRef.current);
    });
  }, [scheduleUpdate]);

  // Derive agentPhase from current state
  const agentPhase = useMemo<AgentPhase>(() => {
    const stepTools = toolItemsFrom(liveActivity, turnItemStart);
    const hasRunningTools = stepTools.some((t) => t.status === 'running');
    const hasAnyTools = stepTools.length > 0;
    const hasStreamText = currentStreamText.length > 0;

    if (statusMessage) {
      if (statusMessage.toLowerCase().includes('compacting')) return 'compacting';
      if (statusMessage.toLowerCase().includes('retrying')) return 'retrying';
      if (statusMessage.toLowerCase().includes('initializing')) return 'preparing';
    }

    if (!isStreaming && !statusMessage) return 'idle';
    if (hasRunningTools) return 'tool-running';
    if (isThinking) return 'thinking';
    if (hasStreamText) return 'streaming';
    if (hasAnyTools && !hasStreamText) return 'processing-results';
    if (isStreaming && turnCount > 0) return 'continuing';
    if (isStreaming) return 'preparing-response';

    return 'idle';
  }, [isStreaming, isThinking, currentStreamText, liveActivity, turnItemStart, statusMessage, turnCount]);

  // Track phase transitions for elapsed timer
  useEffect(() => {
    if (agentPhase !== prevPhaseRef.current) {
      phaseStartedAtRef.current = Date.now();
      prevPhaseRef.current = agentPhase;
    }
  }, [agentPhase]);

  const sendPrompt = useCallback((text: string, images?: ImageAttachment[], options?: { includeGraph?: boolean; includeInsights?: boolean; phoenix?: boolean; messageId?: string }): boolean => {
    // THE CHAT ON SCREEN, read at the moment of sending (2026-10-15). The server
    // runs the prompt only in this chat and refuses a mismatch, so a message can
    // never land in a chat the person was not looking at. No chat shown yet, or
    // a socket that is not open: refused here, with nothing shown as sent.
    // Also refused while this tab is MOVING to another chat (switchRef): the words
    // would name the chat being left.
    const chatIdNow = chatIdRef.current;
    if (!chatIdNow || switchRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return false;
    // THIS TAB STARTED THIS TURN, said before any frame leaves: the start hook
    // opts the socket in to live speech (tts_auto) so the server's reply speaker
    // is live before the first text_delta. Every sending path -- typed, dictated,
    // wake word, newSessionThenSend -- comes through here.
    beginOwnTurn();
    const userMsg: ChatMessage = {
      // A caller that must name this message later (a voice send's Undo
      // rewinds it) supplies the id; otherwise one is minted here.
      id: options?.messageId ?? 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      role: 'user',
      content: text,
      timestamp: Date.now(),
      imageCount: images?.length,
    };
    setMessages((prev) => [...prev, userMsg] as ChatMessage[]);
    ignoreLateEndRef.current = false;
    const sentPrompts = sentPromptsRef.current;
    sentPrompts.set(userMsg.id, text);
    // Bound the map: an acknowledgement that never comes must not leak forever.
    if (sentPrompts.size > 50) sentPrompts.delete(sentPrompts.keys().next().value as string);
    if (isStreamingRef.current) {
      // A turn is running, so the server will HOLD this one (prompt_queued). Shown
      // queued from the first frame -- drawn after the running reply, never above it
      // (finding P-1) -- and the running turn's activity is left alone. A server that
      // runs it at once after all clears the mark with its user_message_received.
      setQueuedIds((prev) => [...prev, userMsg.id]);
    } else {
      setIsStreaming(true);
      // A new run: a previous run's record (one whose terminal event never came) is not this run's.
      liveActivityRef.current = null;
      setLiveActivityState(null);
      setTurnItemStart(0);
    }

    // The on-screen id rides the prompt so the server persists the message
    // under the SAME id: a just-sent message is then rewindable with no reload
    // (the rewind looks the id up in the chat on disk). As useWorkspaceAgentSocket.
    const payload: Record<string, unknown> = { type: 'prompt', text, messageId: userMsg.id, chatId: chatIdNow };
    if (images && images.length > 0) {
      payload.images = images;
    }
    if (options?.includeGraph) {
      payload.include_graph = true;
    }
    if (options?.includeInsights) {
      payload.include_insights = true;
    }
    if (options?.phoenix) {
      payload.phoenix = true;
    }

    // THE POSITION IS ATTACHED HERE, not by the caller.
    //
    // It used to be attached in ChatPanel, which every TYPED path went through
    // and the wake agent did not -- so spoken turns, the ones most likely to ask
    // "what is near me", silently carried nothing for months. A rule a caller
    // must remember is a rule that gets forgotten; this is the one point every
    // path already passes through.
    //
    // A real READING, not a flag: the server has no GPS. The server checks the
    // setting as well, so switching sharing off stops attachment even for a tab
    // that has not reloaded.
    const source = locationForTurnRef.current;
    if (!source) {
      // No location source wired to this socket. Send now, synchronously, so a
      // socket without one behaves exactly as it did before.
      send(payload);
      shareOwnTurn();
      return true;
    }
    void (async () => {
      const outcome = await source();
      if (outcome.status === 'ok') {
        const { latitude, longitude, accuracy } = outcome.reading;
        payload.location = { latitude, longitude, accuracy };
      }
      // Mark the message either way while sharing is ON. A turn that went
      // without a position must not look identical to one that carried it --
      // that is precisely what hid this for months.
      const note: LocationNote | null =
        outcome.status === 'ok' ? { accuracyM: outcome.reading.accuracy }
          : outcome.status === 'failed' ? { failure: outcome.reason }
            : null;
      if (note) {
        setMessages((prev) => prev.map((m) => (m.id === userMsg.id ? { ...m, location: note } : m)));
      }
      // The socket dropped while the position was read: un-show it as sent and
      // keep the words visible, exactly as a server refusal does.
      if (!send(payload)) {
        setMessages((prev) => [
          ...prev.filter((m) => m.id !== userMsg.id),
          { id: 'err-' + Date.now(), role: 'system', content: `Not connected, message not sent: "${text}"`, timestamp: Date.now() },
        ] as ChatMessage[]);
        setIsStreaming(false);
        endOwnTurn();
        return;
      }
      shareOwnTurn();
    })();
    return true;
  }, [send, wsRef, beginOwnTurn, shareOwnTurn, endOwnTurn]);
  sendPromptRef.current = sendPrompt;

  /**
   * Send a request that MOVES this tab to another chat, tagged with a requestId the
   * server echoes on its answer; sends are held until then (switchRef). A frame
   * the socket did not take starts no hold.
   */
  const requestSwitch = useCallback((frame: Record<string, unknown>, thenSend: string | null = null): boolean => {
    const requestId = 'sw-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    if (!send({ ...frame, requestId })) return false;
    switchRef.current = { requestId, thenSend };
    return true;
  }, [send]);

  /**
   * Fire an UNREQUESTED turn about the screen.
   *
   * Deliberately NOT sendPrompt: there is no user message to add optimistically
   * -- nobody typed anything -- and inventing one would put words in the
   * person's own transcript. `isStreaming` is not set either, because the
   * composer must stay usable while the agent decides whether to speak, and the
   * overwhelmingly likely outcome is that it says nothing at all.
   */
  const sendProactivePrompt = useCallback((images: ImageAttachment[]) => {
    if (!images.length) return;
    send({ type: 'proactive_prompt', images });
  }, [send]);

  // A stop is the end of speaking this turn, whether or not the server confirms.
  const abort = useCallback(() => { endOwnTurn(); stopAbort(send); }, [stopAbort, send, endOwnTurn]);
  // Take a held prompt back. The bubble stays until the server confirms
  // (prompt_dequeued): the prompt may already be starting.
  const cancelQueued = useCallback((messageId: string) => {
    send({ type: 'cancel_queued', chatId: chatIdRef.current, messageId });
  }, [send]);
  const editQueued = useCallback((messageId: string) => {
    editingIdsRef.current.add(messageId);
    send({ type: 'cancel_queued', chatId: chatIdRef.current, messageId });
  }, [send]);
  const newSession = useCallback((backend?: ChatBackendName, opts?: { keepRole?: boolean }) => {
    requestSwitch({ type: 'new_session', ...(backend ? { backend } : {}), ...(opts?.keepRole ? { keepRole: true } : {}) });
  }, [requestSwitch]);
  const newSessionThenSend = useCallback((text: string) => requestSwitch({ type: 'new_session' }, text), [requestSwitch]);
  const setAgent = useCallback((agent: string, opts?: { pin?: boolean; harness?: ChatBackendName }) => send({
    type: 'set_agent', agent, ...(opts?.pin ? { pin: true } : {}), ...(opts?.harness ? { harness: opts.harness } : {}),
  }), [send]);
  const reloadModel = useCallback((modelSpec?: string | null) => send({ type: 'reload_model', modelSpec: modelSpec ?? undefined }), [send]);
  // Switch backend. NOT optimistic: the server answers with chat_history for
  // the chat this tab shows after it -- the same chat converted when it was
  // empty, else a NEW chat continuing it (`continuedFrom`; the server's one
  // harness rule) -- and that is what sets the header. Setting it here showed
  // the new harness over a chat still on the old one.
  const setBackend = useCallback((b: ChatBackendName) => {
    requestSwitch({ type: 'set_backend', backend: b });
  }, [requestSwitch]);

  // --- Chat history mutators: thin wrappers over the WS protocol.
  // Server broadcasts chat_list_updated after every mutation, and
  // chat_history after open/rewind/fork, so local state stays in sync.
  const openChat = useCallback((id: string) => { requestSwitch({ type: 'open_chat', id }); }, [requestSwitch]);
  // Sent only on a change; a closed socket is caught up by handleOpen.
  const setWatching = useCallback((watching: boolean) => {
    if (watchingRef.current === watching) return;
    watchingRef.current = watching;
    send({ type: 'watch', watching });
  }, [send]);
  const rewindToMessage = useCallback((messageId: string) => send({ type: 'rewind_to_message', messageId }), [send]);
  const undoRewind = useCallback(() => send({ type: 'undo_rewind' }), [send]);
  const forkFromMessage = useCallback((messageId: string) => { requestSwitch({ type: 'fork_from_message', messageId }); }, [requestSwitch]);
  const renameChat = useCallback((id: string, title: string) => send({ type: 'rename_chat', id, title }), [send]);
  const pinChat = useCallback((id: string, pinned: boolean) => send({ type: 'pin_chat', id, pinned }), [send]);
  const archiveChat = useCallback((id: string, archived: boolean) => send({ type: 'archive_chat', id, archived }), [send]);
  const deleteChat = useCallback((id: string) => send({ type: 'delete_chat', id }), [send]);
  const listChats = useCallback(() => send({ type: 'list_chats' }), [send]);
  // Per-chat Fast override: true|false force on/off, null inherit global.
  const setFastOverride = useCallback(
    (value: boolean | null) => send({ type: 'set_fast_override', value }),
    [send],
  );
  const sendTtsBufferStatus = useCallback((status: { ttsSessionId: string; bufferedMs: number; state: 'low' | 'ok' | 'high' }) => {
    send({ type: 'tts_buffer_status', ...status });
  }, [send]);

  // Server-side STT + TTS methods (shared with useLiveAssistSocket)
  const { startStt, stopStt, checkTurn, startTts, stopTts, speakMessage, setTtsAuto } = useMediaCallbacks({
    send, setTtsPlaying,
  });

  // One per connection, created once and never replaced: it is the thing that
  // stops the composer microphone and the wake agent both opening a turn on the
  // single server-side stream.
  const captureClaimRef = useRef<CaptureClaim | null>(null);
  if (!captureClaimRef.current) captureClaimRef.current = createCaptureClaim();

  // Factory pipeline methods
  const setFactoryConfig = useCallback((config: ChatFactoryConfig | null) => {
    send({ type: 'set_factory_config', config });
  }, [send]);
  const skipFactory = useCallback(() => send({ type: 'skip_factory' }), [send]);

  return {
    sendProactivePrompt,
    messages,
    isConnected,
    errorCount,
    isStreaming,
    isThinking,
    currentStreamText,
    liveActivity,
    statusMessage,
    agentPhase,
    phaseStartedAt: phaseStartedAtRef.current,
    chatId,
    chatTitle,
    parentChatId,
    parentMessageId,
    fastOverride,
    fastGlobal,
    setFastOverride,
    chatListVersion,
    sendPrompt,
    abort,
    isStopping,
    queuedIds,
    cancelQueued,
    editQueued,
    newSession,
    newSessionThenSend,
    setAgent,
    reloadModel,
    backend,
    setBackend,
    setWatching,
    openChat,
    rewindToMessage,
    undoRewind,
    forkFromMessage,
    renameChat,
    pinChat,
    archiveChat,
    deleteChat,
    listChats,
    onRewoundPromptRef,
    onContinuedFromRef,
    onRestoreDraftRef,
    startStt,
    stopStt,
    sendAudioBinary: sendBinary,
    sttPeek,
    sttResult,
    turnVerdict,
    sttAccepted,
    sttError,
    checkTurn,
    captureClaim: captureClaimRef.current,
    startTts,
    stopTts,
    speakMessage,
    setTtsAuto,
    ownTurn,
    isOwnTurn,
    onOwnTurnStartRef,
    sendTtsBufferStatus,
    ttsPlaying,
    ttsVoices,
    onTurnEndRef,
    onAgentEndRef,
    onServerModelSyncRef,
    factoryConfig,
    factoryPipeline,
    subagentTrace,
    isFactoryRunning,
    setFactoryConfig,
    skipFactory,
  };
}
