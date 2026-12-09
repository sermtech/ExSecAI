import { useState, useEffect, useRef, useCallback, useMemo, useContext } from 'react';
import { ChatNoticeScope } from '../contexts/chat-notice-scope';
import { useWebSocketBase } from './useWebSocketBase';
import { useMediaCallbacks, type TtsAutoSender } from './useMediaCallbacks';
import { parseTurnMessage, parsePeekMessage, EMPTY_VOICE_PEEK, type TurnVerdict, type VoicePeek } from '../lib/voiceTurn';
import { createCaptureClaim, type CaptureClaim } from '../lib/captureClaim';
import type { VoiceSocket } from './useVoiceSession';
import { useSurfaceNotice } from './useSurfaceNotice';
import { useToast } from './useToast';
import type { ImageAttachment } from './useAttachments';
import type { ChatMessage, AgentPhase, ContinuedFrom } from './useChatSocket';
import { reduceActivity, attachActivityToRun, activitySeed, toolItemsFrom } from '../lib/agent-activity';
import type { ActivityRecord } from '../lib/agent-activity-types';
import type { WorkspaceChanges } from '../lib/types/thread';
import { WORKSPACE_AGENT_TTS_SOURCE, type TtsEventSource } from '../lib/tts-event-source';
import { useStopControl } from './useStopControl';
import { useOwnTurn, ownTurnKey } from './useOwnTurn';
import { parseTurnStopped, restoredDraftText, cancelledNoticeText, STOP_UNCONFIRMED_TEXT } from '../lib/turn-stop';
import { parsePromptQueued, parsePromptDequeued, parseQueuedSnapshot, moveToEnd, withQueuedBubbles } from '../lib/prompt-queue';

/**
 * Per-workspace agent socket. Drives the workspace agent over
 * `/ws/workspace-agent?ws=<workspaceId>` and exposes a surface compatible with
 * useChatSocket so the same presentational chat components and voice hooks can
 * be reused by AgentLane.
 *
 * This is a deliberately simplified adaptation of useChatSocket:
 *  - The workspace agent has no factory pipeline and no agent switching, so
 *    those pieces are dropped. It does have rewind/fork, per-chat
 *    rename/pin/archive/delete, backend/model/Fast switching.
 *  - It adds run_as_task (delegate the current prompt as a workspace thread) and
 *    spawnedTasks tracking, plus a context level.
 *  - EVERY socket is BOUND to one chat (`options.chatId`, see the option);
 *    changing chats is changing that option, which opens a new socket.
 *
 * TTS audio handling mirrors useChatSocket exactly: a `tts_audio_header` JSON
 * message is immediately followed by a raw binary PCM16 frame on the same
 * socket; the header is stashed and paired with the next binary frame, then
 * dispatched as a single `tts_audio` window CustomEvent carrying an ArrayBuffer.
 */

/** A coding thread spawned via run_as_task. Loosely typed -- the consumer
 *  renders summary fields and the full shape lives in lib/types/thread.ts. */
export interface SpawnedTask {
  id: string;
  status?: string;
  title?: string;
  [key: string]: unknown;
}

/** A chat entry surfaced by agent_history for the history navigator. */
export interface AgentChatSummary {
  id: string;
  /** null = never titled (the store's default title), named by `preview` instead. */
  title: string | null;
  /** The first user message ('' before one is sent), and user + assistant messages. */
  preview: string;
  messageCount: number;
  updatedAt?: number;
  /** Server-side flags; absent on records written before they existed, which
   *  agent-store defaults on read. */
  pinned?: boolean;
  archived?: boolean;
  [key: string]: unknown;
}

export type ContextLevel = 'none' | 'minimal' | 'standard' | 'full';
export type AgentBackendName = 'pi' | 'claude-code';

interface UseWorkspaceAgentSocketReturn {
  // Chat surface (shared shape with useChatSocket)
  messages: ChatMessage[];
  isConnected: boolean;
  isStreaming: boolean;
  currentStreamText: string;
  /** The run in flight's activity, folded from `activity` wire messages and
   *  seeded by `agent_history.runActivity`; null when no run is in flight. The ONE
   *  source of which tool is running -- agentPhase is derived from it. */
  liveActivity: ActivityRecord | null;
  agentPhase: AgentPhase;
  phaseStartedAt: number;
  chatId: string | null;
  // Changes panel payload, pushed once when a response ends (null until then).
  changes: WorkspaceChanges | null;
  // Per-session accumulated USD cost (Claude only; 0 for Pi which reports none).
  costTotal: number;
  // True while a spin-off worktree is squash-merging into this workspace; the
  // agent queues prompts during this window and fires them when it clears.
  isMerging: boolean;
  /** True once this socket's first `agent_history` snapshot has landed. That
   *  snapshot REPLACES the message list, so a turn sent before it would vanish
   *  from the screen; a send queued from outside the view waits for this. */
  historyLoaded: boolean;
  // Actions
  /**
   * `meta.phoenix` marks a VOICE-ROUTED turn and is what makes the server
   * inject the write-confirmation contract (see the send path below). It is a
   * per-turn flag, not a mode: the same socket carries typed turns that must
   * stay clean.
   */
  sendPrompt: (
    text: string,
    images?: ImageAttachment[],
    opts?: Record<string, unknown>,
    meta?: { phoenix?: boolean; messageId?: string },
  ) => boolean;
  /** First press: a plain stop. A press while `isStopping`: a force stop. */
  abort: () => void;
  /** A stop was sent and the server has not yet confirmed it (`turn_stopped`). */
  isStopping: boolean;
  /** Ids of the user messages the server is HOLDING for this chat, in run order (lib/prompt-queue.ts). */
  queuedIds: string[];
  /** Take a held prompt back (`cancel_queued`); its bubble goes when the server confirms. */
  cancelQueued: (messageId: string) => void;
  /** The same, and its words go back to THIS socket's composer (onRestoreDraftRef). */
  editQueued: (messageId: string) => void;
  reset: () => void;
  /**
   * Start a NEW chat on the given harness. The server answers `chat_created`
   * and this socket stays on its own chat (the caller opens the new one via
   * `onChatCreated`).
   */
  createChat: (backend: AgentBackendName) => void;
  // Rewind: drop this prompt + everything after it IN PLACE and refill the composer;
  // undoRewind puts it back. Fork: a new chat holding this user message's exchange
  // and all before it (answered chat_created).
  rewindToMessage: (messageId: string) => void;
  undoRewind: () => void;
  forkFromMessage: (messageId: string) => void;
  // Fired after a rewind with the prompt to repopulate the composer (and the undo banner).
  onRewoundPromptRef: React.MutableRefObject<((prompt: string) => void) | null>;
  // Fired on `turn_stopped` with the words of prompts that were queued and never
  // reached the agent; the view APPENDS them to the composer (nothing typed is lost).
  onRestoreDraftRef: React.MutableRefObject<((text: string) => void) | null>;
  chats: AgentChatSummary[];
  renameChat: (chatId: string, title: string) => void;
  pinChat: (chatId: string, pinned: boolean) => void;
  archiveChat: (chatId: string, archived: boolean) => void;
  deleteChat: (chatId: string) => void;
  runAsTask: (args: { prompt: string; mode: string }) => void;
  spawnedTasks: SpawnedTask[];
  /**
   * Voice, exposed ONLY as the bundled `VoiceSocket` every microphone takes --
   * the parts (startStt/stopStt/sendAudioBinary/sttPeek/sttResult/checkTurn/
   * turnVerdict) are deliberately not surfaced separately. This connection now
   * carries more than one capture session -- the agent lane's microphone and the
   * terminal's -- and a caller that can assemble its own bundle is a caller that
   * can leave out `captureClaim` and silently stream into the other's
   * server-side turn.
   */
  voiceSocket: VoiceSocket;
  startTts: (config?: { voice?: string; speed?: number; warm?: boolean }) => void;
  stopTts: (ttsSessionId?: string) => void;
  speakMessage: (text: string, messageId: string, ttsSessionId: string, options?: { autoPlay?: boolean }) => void;
  sendTtsBufferStatus: (status: { ttsSessionId: string; bufferedMs: number; state: 'low' | 'ok' | 'high' }) => void;
  ttsPlaying: boolean;
  ttsVoices: string[];
  onTurnEndRef: React.MutableRefObject<((text: string, messageId: string) => void) | null>;
  // Fired ONCE when the agent finishes all its responses (agent_end), carrying
  // the final turn's text/id ('' when the response produced no text).
  onAgentEndRef: React.MutableRefObject<((text: string, messageId: string) => void) | null>;
  /** Opt this socket in or out of server-driven live speech (`tts_auto`). */
  setTtsAuto: TtsAutoSender;
  /** This tab started the turn now running in this chat (hooks/useOwnTurn.ts). */
  ownTurn: boolean;
  /** The same, read at once (inside onTurnEndRef / onAgentEndRef). */
  isOwnTurn: () => boolean;
  /** Runs synchronously when an own turn starts, BEFORE the prompt frame. */
  onOwnTurnStartRef: React.MutableRefObject<(() => void) | null>;
  // Context/model placeholders
  contextLevel: ContextLevel;
  setContextLevel: (level: ContextLevel) => void;
  // Backend picker (Pi <-> Claude Code) + per-backend model.
  backend: AgentBackendName;
  model: string | null;
  /** Per-chat Fast override (null = inherit) plus the app-wide setting, so the
   *  header's tri-state button can name what "Auto" currently resolves to. */
  fastOverride: boolean | null;
  fastGlobal: boolean;
  setFastOverride: (value: boolean | null) => void;
  setBackend: (b: AgentBackendName) => void;
  setModel: (spec: string | null) => void;
}

/** A client message id in the shape the server persists a prompt under
 *  (`msg-<digits>-<base36>`). Exported so a caller can mint the id of a turn
 *  it sends -- a voice send keeps it to offer Undo (2026-10-29). */
export function newMessageId(): string {
  return 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

export interface UseWorkspaceAgentSocketOptions {
  /**
   * The tag on every tts_* window event this socket dispatches. Defaults to the
   * shared workspace tag, which is correct for the mission page's ONE provider
   * socket. A surface that opens its OWN socket while another workspace surface
   * can be alive (the chat window's AgentChatView, beside AgentLane) MUST pass
   * its own tag: the listeners filter by tag, not by socket, so two consumers
   * on one tag would each enqueue the other's PCM and play every answer twice.
   */
  ttsSource?: TtsEventSource;
  /**
   * The chat this socket IS (`&chat=<chatId>`), REQUIRED. Every prompt goes to
   * exactly this chat; the server never picks one (2026-10-15: an unbound
   * socket's server-side "viewed chat" could differ from the chat on screen,
   * and typed messages landed in the other agent). Anything that makes a new
   * chat (createChat, reset, a fork, a backend switch on a used chat) answers
   * `chat_created`; the caller decides where it opens. `null` = no chat chosen
   * yet: NO socket is opened and `sendPrompt` refuses. Changing it opens a new
   * socket and clears the previous chat's transcript and run state at once,
   * so a surface never shows one chat while sending to another.
   */
  chatId: string | null;
  /**
   * A person is watching this chat (its view on screen, page visible). Only a
   * watched chat's answer ends read; omitted = false, which is right for a
   * socket that only carries replies (the voice roster). Re-sent on reconnect.
   */
  watching?: boolean;
  /** A bound socket's `chat_created`: the new chat's id and harness, and the chat it
   *  CONTINUES when a harness switch made it (chat UX plan E), else undefined. */
  onChatCreated?: (chatId: string, backend: AgentBackendName | null, continuedFrom?: ContinuedFrom) => void;
  /** A bound socket's `chat_deleted`: the chat this socket IS was deleted. */
  onChatDeleted?: (chatId: string) => void;
}

export function useWorkspaceAgentSocket(
  workspaceId: string | null,
  options: UseWorkspaceAgentSocketOptions,
): UseWorkspaceAgentSocketReturn {
  const ttsSource = options.ttsSource ?? WORKSPACE_AGENT_TTS_SOURCE;
  const boundChatId = options.chatId;
  // Read at event time, so a caller passing a fresh closure each render is
  // heard without re-creating handleMessage (which would churn the socket).
  const onChatCreatedRef = useRef(options.onChatCreated);
  const onChatDeletedRef = useRef(options.onChatDeleted);
  useEffect(() => {
    onChatCreatedRef.current = options.onChatCreated;
    onChatDeletedRef.current = options.onChatDeleted;
  });
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [currentStreamText, setCurrentStreamText] = useState('');
  const [liveActivity, setLiveActivityState] = useState<ActivityRecord | null>(null);
  // Index into liveActivity.items where the current STEP (model call) began, so
  // the phase reads "tools of this step" exactly as the old per-turn list did.
  const [turnItemStart, setTurnItemStart] = useState(0);
  const [chats, setChats] = useState<AgentChatSummary[]>([]);
  const [changes, setChanges] = useState<WorkspaceChanges | null>(null);
  const [costTotal, setCostTotal] = useState(0);
  const [isMerging, setIsMerging] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [spawnedTasks, setSpawnedTasks] = useState<SpawnedTask[]>([]);
  const [sttPeek, setSttPeek] = useState<VoicePeek>(EMPTY_VOICE_PEEK);
  const [sttResult, setSttResult] = useState<{ text: string; chunkId: string; timestamp: string; turnId?: number | null } | null>(null);
  const [turnVerdict, setTurnVerdict] = useState<TurnVerdict | null>(null);
  const [sttAccepted, setSttAccepted] = useState<{ turnId: number | null; at: number } | null>(null);
  const [sttError, setSttError] = useState<{ turnId: number | null; message: string; at: number } | null>(null);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsVoices, setTtsVoices] = useState<string[]>([]);
  const [contextLevel, setContextLevelState] = useState<ContextLevel>('standard');
  const [backend, setBackendState] = useState<AgentBackendName>('pi');
  const [model, setModelState] = useState<string | null>(null);
  // Per-chat Fast: null follows the app-wide setting, true/false force it.
  const [fastOverride, setFastOverrideState] = useState<boolean | null>(null);
  const [fastGlobal, setFastGlobal] = useState(false);
  // The chat's held prompts, in queue order (prompt_queued / prompt_dequeued / agent_history.queued).
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  // Held prompts this socket asked to EDIT: their words come back to this composer
  // when the server confirms the take-back (another socket's Remove must not fill it).
  const editingIdsRef = useRef<Set<string>>(new Set());
  // Prompts SENT on this socket, until they start or are taken back: a held one that
  // starts later is this tab's own turn again (useOwnTurn), as when it was sent.
  const sentHereRef = useRef<Set<string>>(new Set());
  // Read by sendPrompt: a prompt sent while a turn runs is shown queued at once.
  const isStreamingRef = useRef(false);
  isStreamingRef.current = isStreaming;

  const { showToast } = useToast();
  // A refused send says so on the chat panel's notice line when this socket
  // runs inside the panel, as a toast on the workspace page (useSurfaceNotice).
  const showNotice = useSurfaceNotice();
  const inChatPanel = useContext(ChatNoticeScope);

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
  const onTurnEndRef = useRef<((text: string, messageId: string) => void) | null>(null);
  const onAgentEndRef = useRef<((text: string, messageId: string) => void) | null>(null);
  // The most recent completed turn's text/id, so agent_end can announce the
  // final answer once (the chime, and 'final'-mode auto-play, ride agent_end,
  // not per-turn; 'live' auto-play is spoken by the server, see tts_auto).
  const lastTurnRef = useRef<{ text: string; id: string } | null>(null);
  const onRewoundPromptRef = useRef<((prompt: string) => void) | null>(null);
  const onRestoreDraftRef = useRef<((text: string) => void) | null>(null);
  // Set by turn_stopped, cleared by the next prompt: the stopped run may still
  // deliver one agent_end, which must not chime or auto-play as if it finished.
  const ignoreLateEndRef = useRef(false);
  // User messages this socket shows (sent here, or echoed from another socket
  // of the chat) that no agent_history has carried yet. The server saves a
  // prompt only after building the agent and reading any screen, so a snapshot
  // built in that gap would otherwise wipe the bubble just shown.
  const unconfirmedIdsRef = useRef<Set<string>>(new Set());
  // Whether THIS tab started the turn running in this chat: only such a turn is
  // read aloud here (docs/plans/2026-10-27-tts-per-device-spec.md D1). Keyed by
  // the chat, so a wake turn sent on the voice roster's socket counts on the
  // displayed surface's socket of the same chat too.
  const { ownTurn, isOwnTurn, onOwnTurnStartRef, begin: beginOwnTurn, share: shareOwnTurn, end: endOwnTurn } =
    useOwnTurn(workspaceId ? ownTurnKey(workspaceId, boundChatId) : null);
  const { isStopping, abort: stopAbort, settle: settleStop } = useStopControl(() => {
    endOwnTurn();
    setIsStreaming(false);
    settleLiveActivity();
    setMessages((prev) => [...prev, {
      id: 'stop-unconfirmed-' + Date.now(),
      role: 'system' as const,
      content: STOP_UNCONFIRMED_TEXT,
      timestamp: Date.now(),
    }] as ChatMessage[]);
  });

  // Phase timing refs
  const phaseStartedAtRef = useRef<number>(Date.now());
  const prevPhaseRef = useRef<AgentPhase>('idle');

  // Pre-fetch TTS voices from REST so the voice UI shows them immediately.
  useEffect(() => {
    const BASE = import.meta.env.VITE_API_BASE || '/api';
    fetch(`${BASE}/tts/voices`)
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (data && Array.isArray(data)) {
          const ids = data.map((v: { id?: string }) => v.id || v).filter(Boolean) as string[];
          setTtsVoices((prev) => prev.length > 0 ? prev : ids);
        }
      })
      .catch(() => { /* TTS may not be available */ });
  }, []);

  // Phase B.1: pair tts_audio_header JSON with its binary PCM16 frame.
  // The server guarantees order: header -> binary -> header -> binary ...
  const pendingTtsHeaderRef = useRef<Record<string, unknown> | null>(null);
  // Ask for this chat's history again. A ref because the transport's `send`
  // is created below the message handler that needs it.
  const resubscribeRef = useRef<(() => void) | null>(null);

  const handleMessage = useCallback((raw: Record<string, unknown>) => {
    const msg = raw as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    switch (msg.type) {
      case 'user_message_received': {
        // A prompt on this chat was saved and its turn is starting. Every socket
        // on the chat hears it, the sender included -- which already shows it
        // under the same id. A spoken turn (voice roster socket) or desk chat
        // reaches this view only this way.
        const m = msg.message;
        if (!m || typeof m.id !== 'string') break;
        unconfirmedIdsRef.current.add(m.id);
        sentHereRef.current.delete(m.id);
        // Its turn is STARTING: not queued any more (also a locally-marked one the
        // server ran at once).
        setQueuedIds((prev) => (prev.includes(m.id) ? prev.filter((id) => id !== m.id) : prev));
        // A run starts with it (every prompt sent mid-turn is held, so an echo is
        // always a start): a previous run's record, one whose terminal event never
        // came, is not this run's.
        setLiveActivity(null);
        setMessages((prev) => (prev.some((p) => p.id === m.id) ? prev : [...prev, {
          id: m.id,
          role: 'user' as const,
          content: typeof m.content === 'string' ? m.content : '',
          timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
        }]));
        lastTurnRef.current = null;
        ignoreLateEndRef.current = false;
        setIsStreaming(true);
        break;
      }

      case 'prompt_queued': {
        // HELD by the server (mid-turn, the parallel-chat cap, a merge). The sender
        // already shows the bubble; another socket's prompt gets one here.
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
          // Taken back (here or on another socket): it never ran and was never saved.
          unconfirmedIdsRef.current.delete(dq.messageId);
          sentHereRef.current.delete(dq.messageId);
          setMessages((prev) => prev.filter((m) => m.id !== dq.messageId));
          if (editing && dq.text) onRestoreDraftRef.current?.(dq.text);
        } else if (dq.outcome === 'started') {
          // Its turn starts now: it follows the reply it waited behind.
          setMessages((prev) => moveToEnd(prev, dq.messageId));
          if (sentHereRef.current.has(dq.messageId)) beginOwnTurn();
          lastTurnRef.current = null;
          ignoreLateEndRef.current = false;
          setIsStreaming(true);
        }
        // 'not_held': this socket's cancel came too late; the message has started and stays.
        break;
      }

      case 'text_delta': {
        setIsStreaming(true);
        streamTextRef.current += msg.delta;
        scheduleStreamTextUpdate();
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
        // Prefer the server's authoritative turn text; fall back to the
        // accumulated stream buffer.
        const text = (typeof msg.text === 'string' && msg.text.trim())
          ? msg.text.trim()
          : streamTextRef.current.trim();
        if (text) {
          const turnMsg: ChatMessage = {
            id: newMessageId(),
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
        // NOT the end of the run: the agent loop emits a turn_end after EVERY
        // step (think, tool, think, answer). Clearing isStreaming here showed an
        // idle view -- no indicator, no Stop -- for the rest of a multi-step run.
        // agent_end / error settle it, as the server's turn lock does.
        break;
      }

      case 'turn_stopped': {
        const stopped = parseTurnStopped(msg);
        if (stopped.chatId !== null && stopped.chatId !== boundChatId) break;
        settleStop();
        endOwnTurn();
        // Keep what streamed before the stop, as a finished message but WITHOUT
        // the per-turn / end-of-run announcements (no chime, no TTS auto-play).
        const partial = streamTextRef.current.trim();
        streamTextRef.current = '';
        setCurrentStreamText('');
        lastTurnRef.current = null;
        const restoredIds = new Set(stopped.restored.map((r) => r.messageId).filter((id): id is string => id !== null));
        for (const id of restoredIds) unconfirmedIdsRef.current.delete(id);
        setQueuedIds((prev) => prev.filter((id) => !restoredIds.has(id)));
        setMessages((prev) => {
          const next = prev.filter((m) => !restoredIds.has(m.id));
          if (partial) {
            next.push({ id: newMessageId(), role: 'assistant', content: partial, timestamp: Date.now() });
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
        // The agent finished ALL its responses -- announce exactly once (chime +
        // TTS auto-play ride this, not per-turn). Carry the final turn's text/id;
        // '' when the whole response produced no text.
        const finalTurn = lastTurnRef.current;
        onAgentEndRef.current?.(finalTurn?.text ?? '', finalTurn?.id ?? '');
        lastTurnRef.current = null;
        // AFTER onAgentEndRef: 'final' mode reads isOwnTurn() in there.
        endOwnTurn();
        settleLiveActivity();
        setIsStreaming(false);
        break;
      }

      case 'agent_history': {
        // A bound socket only ever hears about its own chat. A snapshot naming
        // another is a broken server contract: never render it over this chat.
        if (typeof msg.chatId === 'string' && msg.chatId !== boundChatId) {
          console.error(`[WorkspaceAgentSocket] agent_history for chat ${msg.chatId} on a socket bound to ${boundChatId}; dropped`);
          break;
        }
        setHistoryLoaded(true);
        if (Array.isArray(msg.messages)) {
          // Prefer the server's stable message id (so rewind/fork can target a
          // real message); fall back only for legacy events that predate ids.
          // `activity` is the run's saved record (on its last assistant message).
          const fromServer = (msg.messages as Array<{ id?: string; role?: string; content?: unknown; activity?: unknown }>).map((m, i) => {
            const mapped: ChatMessage = {
              id: (typeof m.id === 'string' && m.id) ? m.id : 'hist-' + i + '-' + Date.now(),
              role: (m.role === 'user' || m.role === 'assistant' || m.role === 'system') ? m.role : 'assistant',
              content: typeof m.content === 'string' ? m.content : '',
              timestamp: Date.now(),
            };
            const activity = activitySeed(m.activity);
            if (activity) mapped.activity = activity;
            return mapped;
          });
          // A message the snapshot carries is confirmed; one it does not carry
          // yet stays on screen after it. A rewind is the truth outright: it
          // removed the message on purpose.
          const unconfirmed = unconfirmedIdsRef.current;
          if (msg.rewoundPrompt) unconfirmed.clear();
          for (const m of fromServer) unconfirmed.delete(m.id);
          const keep = new Set(unconfirmed);
          // The chat's held prompts are not in its transcript (never saved): the
          // snapshot names them, so every socket shows each one queued, once.
          const held = parseQueuedSnapshot(msg.queued);
          setMessages((prev) => withQueuedBubbles([...fromServer, ...prev.filter((m) => keep.has(m.id))], held, Date.now()) as ChatMessage[]);
          setQueuedIds(held.map((h) => h.messageId));
        }
        if (Array.isArray(msg.chats)) {
          setChats(msg.chats as AgentChatSummary[]);
        }
        if (typeof msg.backend === 'string') setBackendState(msg.backend as AgentBackendName);
        if (msg.model !== undefined) setModelState(msg.model ?? null);
        // The server is the source of truth for Fast, as it is for backend and
        // model: an optimistic local value would disagree after a reload.
        if (msg.fastOverride !== undefined) {
          setFastOverrideState(msg.fastOverride === true || msg.fastOverride === false ? msg.fastOverride : null);
        }
        if (msg.fastGlobal !== undefined) setFastGlobal(!!msg.fastGlobal);
        // Whether a turn is RUNNING server-side. This snapshot is all a client
        // gets on (re)connect, and the socket closes every time the user leaves
        // the workspace -- so returning mid-turn used to render an idle agent.
        // Authoritative in BOTH directions (a false clears a stale streaming
        // state), but ONLY when the field is present: absence is no information,
        // and treating it as idle would blank a live indicator.
        if (typeof msg.turnActive === 'boolean') {
          setIsStreaming(msg.turnActive);
          if (msg.turnActive) ignoreLateEndRef.current = false;
          else { settleStop(); endOwnTurn(); }
        }
        // What the running turn has streamed so far ('' when idle). The chat
        // panel mounts only its ACTIVE tab, so switching back to a running
        // chat is a fresh socket mid-answer; without this seed the first half
        // of the answer never reached the screen. Absent = '' (the old reset).
        streamTextRef.current = typeof msg.streamText === 'string' ? msg.streamText : '';
        setCurrentStreamText(streamTextRef.current);
        // The same seed for the run's activity so far (null when idle): the
        // tools it already ran come back with the fresh socket. Absent = null.
        setLiveActivity(activitySeed(msg.runActivity));
        // Rewind completed: repopulate the composer with the rewound prompt.
        if (msg.rewoundPrompt) {
          onRewoundPromptRef.current?.(msg.rewoundPrompt);
        }
        break;
      }

      case 'changes': {
        // Changes payload, sent once when a response ends. The working tree is shared across
        // chats, so this is kept across reset/openChat (not cleared).
        setChanges((msg.diff && typeof msg.diff === 'object') ? (msg.diff as WorkspaceChanges) : null);
        break;
      }

      case 'cost': {
        // Running per-session total accumulated server-side (Claude turn cost).
        if (typeof msg.total === 'number') setCostTotal(msg.total);
        break;
      }

      case 'workspace_busy': {
        // A spin-off worktree is squash-merging into this workspace; prompts sent
        // now are queued server-side and fire automatically when it clears.
        setIsMerging(!!msg.merging);
        break;
      }

      case 'chat_created': {
        // BOUND sockets only: a new chat was made from this one. This socket
        // stays on its own chat; the list is applied and the caller decides
        // where the new chat opens (the chat panel: a new tab).
        if (Array.isArray(msg.chats)) setChats(msg.chats as AgentChatSummary[]);
        if (typeof msg.chatId === 'string' && msg.chatId) {
          onChatCreatedRef.current?.(
            msg.chatId,
            typeof msg.backend === 'string' ? (msg.backend as AgentBackendName) : null,
            msg.continuedFrom as ContinuedFrom | undefined,
          );
        }
        break;
      }

      case 'chat_deleted': {
        // BOUND sockets only: the chat this socket IS no longer exists.
        if (Array.isArray(msg.chats)) setChats(msg.chats as AgentChatSummary[]);
        if (typeof msg.chatId === 'string') onChatDeletedRef.current?.(msg.chatId);
        break;
      }

      case 'chat_rewritten': {
        // ANOTHER socket rewound (or un-rewound) this chat -- a voice Undo through
        // the roster host, or a second tab. Re-read the history so the removed
        // messages leave the screen; the requester's own answer carries the
        // rewound prompt, this one does not (2026-10-29).
        resubscribeRef.current?.();
        break;
      }

      case 'task_spawned': {
        if (msg.thread) {
          setSpawnedTasks((prev) => [...prev, msg.thread as SpawnedTask]);
        }
        break;
      }

      case 'memory_skipped': {
        // Memory is optional context: the turn is still running, so this only informs.
        showNotice('warning', msg.message);
        break;
      }

      case 'error': {
        // In the chat panel the conversation shows it (system message below) and
        // the navigator marks the chat errored, so no toast over the chat header.
        // Elsewhere -- the voice roster's background sockets, which render no
        // transcript, and the workspace page -- the toast is the only sign.
        const text = msg.error || 'Unknown error';
        if (!inChatPanel) showToast('error', `Agent error: ${text}`);
        // The run failed: what the server saved is the truth again.
        unconfirmedIdsRef.current.clear();
        settleStop();
        settleLiveActivity();
        endOwnTurn();
        setMessages((prev) => [...prev, {
          id: 'err-' + Date.now(),
          role: 'system' as const,
          content: text,
          timestamp: Date.now(),
        }] as ChatMessage[]);
        setIsStreaming(false);
        break;
      }

      // --- Server-side STT messages (identical to chat) ---
      case 'stt_partial': {
        setSttPeek(parsePeekMessage(msg));
        break;
      }

      case 'stt_final': {
        setSttPeek(EMPTY_VOICE_PEEK);
        // Published even when empty -- the final ENDS the turn, and the capture
        // session stays in 'stopping' (mic button not yet idle, stream still
        // claimed) until one arrives. See the same case in useChatSocket.
        // turnId travels with it: more than one voice session can share this
        // socket, and only the one that opened the turn may consume the result.
        setSttResult({ text: msg.text ?? '', chunkId: msg.chunkId, timestamp: msg.timestamp, turnId: msg.turnId });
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
        showNotice('error', 'STT Error: ' + (msg.message || 'Unknown error'));
        // Published with its turn like stt_accepted, a NEW object per message:
        // the lane's final wait for that turn ends on it (2026-10-08).
        setSttError({
          turnId: typeof msg.turnId === 'number' ? msg.turnId : null,
          message: typeof msg.message === 'string' ? msg.message : 'Unknown error',
          at: Date.now(),
        });
        break;
      }

      // --- TTS messages (identical to chat) ---
      case 'tts_ready': {
        if (msg.voices && Array.isArray(msg.voices)) {
          setTtsVoices(msg.voices);
        }
        break;
      }

      case 'tts_started': {
        window.dispatchEvent(new CustomEvent('tts_started', { detail: { ...msg, __ttsSource: ttsSource } }));
        break;
      }

      case 'tts_audio_header': {
        if (pendingTtsHeaderRef.current) {
          console.warn('[WorkspaceAgentSocket] tts_audio_header overwrote pending header (previous binary frame never arrived)');
        }
        pendingTtsHeaderRef.current = msg;
        setTtsPlaying(true);
        break;
      }

      case 'tts_done': {
        window.dispatchEvent(new CustomEvent('tts_done', { detail: { ...msg, __ttsSource: ttsSource } }));
        break;
      }

      // Live mode, browser backend: one sentence for the device to speak.
      case 'speech_piece': {
        window.dispatchEvent(new CustomEvent('speech_piece', { detail: { ...msg, __ttsSource: ttsSource } }));
        break;
      }

      // A live stream's queue drained mid-run; see useChatSocket's twin.
      case 'tts_idle': {
        window.dispatchEvent(new CustomEvent('tts_idle', { detail: { ...msg, __ttsSource: ttsSource } }));
        break;
      }

      case 'tts_error': {
        setTtsPlaying(false);
        showNotice('error', 'TTS Error: ' + (msg.message || 'Unknown error'));
        break;
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showToast, showNotice, inChatPanel, ttsSource, boundChatId, settleStop, endOwnTurn]);

  const handleBinary = useCallback((buffer: ArrayBuffer) => {
    const header = pendingTtsHeaderRef.current;
    if (!header) {
      // Unexpected stray binary frame -- drop it silently rather than crashing.
      return;
    }
    pendingTtsHeaderRef.current = null;
    window.dispatchEvent(new CustomEvent('tts_audio', {
      detail: { ...header, audioBuffer: buffer, __ttsSource: ttsSource },
    }));
  }, [ttsSource]);

  // Clear any stale header on (re)connect, then subscribe.
  const watching = options.watching === true;
  const watchingRef = useRef(watching);
  const handleOpen = useCallback((ws: WebSocket) => {
    pendingTtsHeaderRef.current = null;
    ws.send(JSON.stringify({ type: 'subscribe' }));
    // A new socket starts unwatched on the server; say so again if a person is.
    if (watchingRef.current) ws.send(JSON.stringify({ type: 'watch', watching: true }));
  }, []);

  // The workspace and the chat are URL query params on the path (not subscribe
  // fields). Encoding them into `path` means useWebSocketBase reconnects when
  // either changes, and a reconnect re-opens the SAME chat.
  const path = workspaceId && boundChatId
    ? `/ws/workspace-agent?ws=${encodeURIComponent(workspaceId)}&chat=${encodeURIComponent(boundChatId)}`
    : '/ws/workspace-agent';

  const { isConnected, send, sendBinary, scheduleUpdate } = useWebSocketBase({
    path,
    enabled: !!workspaceId && !!boundChatId,
    onMessage: handleMessage,
    onBinary: handleBinary,
    onOpen: handleOpen,
    label: 'WorkspaceAgentSocket',
  });

  useEffect(() => {
    resubscribeRef.current = () => { send({ type: 'subscribe' }); };
  }, [send]);

  // Sent only on a change; a closed socket is caught up by handleOpen.
  useEffect(() => {
    if (watchingRef.current === watching) return;
    watchingRef.current = watching;
    send({ type: 'watch', watching });
  }, [watching, send]);

  // A new chat is a new conversation: drop the previous chat's transcript and
  // run state at once, so this surface never shows one chat while its socket
  // (and every prompt) belongs to another. The workspace-level diff stays.
  const prevChatIdRef = useRef(boundChatId);
  useEffect(() => {
    if (prevChatIdRef.current === boundChatId) return;
    prevChatIdRef.current = boundChatId;
    setMessages([]);
    streamTextRef.current = '';
    setCurrentStreamText('');
    liveActivityRef.current = null;
    setLiveActivityState(null);
    setTurnItemStart(0);
    lastTurnRef.current = null;
    ignoreLateEndRef.current = false;
    unconfirmedIdsRef.current.clear();
    editingIdsRef.current.clear();
    sentHereRef.current.clear();
    setQueuedIds([]);
    settleStop();
    setIsStreaming(false);
    setCostTotal(0);
    setModelState(null);
    setFastOverrideState(null);
  }, [boundChatId, settleStop]);

  const scheduleStreamTextUpdate = useCallback(() => {
    scheduleUpdate(() => {
      setCurrentStreamText(streamTextRef.current);
    });
  }, [scheduleUpdate]);

  // Derive agentPhase from current state (simplified -- no thinking/status/turn
  // signals on this socket).
  const agentPhase = useMemo<AgentPhase>(() => {
    const stepTools = toolItemsFrom(liveActivity, turnItemStart);
    const hasRunningTools = stepTools.some((t) => t.status === 'running');
    const hasAnyTools = stepTools.length > 0;
    const hasStreamText = currentStreamText.length > 0;

    if (!isStreaming) return 'idle';
    if (hasRunningTools) return 'tool-running';
    if (hasStreamText) return 'streaming';
    if (hasAnyTools && !hasStreamText) return 'processing-results';
    return 'preparing-response';
  }, [isStreaming, currentStreamText, liveActivity, turnItemStart]);

  // Track phase transitions for elapsed timer.
  useEffect(() => {
    if (agentPhase !== prevPhaseRef.current) {
      phaseStartedAtRef.current = Date.now();
      prevPhaseRef.current = agentPhase;
    }
  }, [agentPhase]);

  const sendPrompt = useCallback((
    text: string,
    images?: ImageAttachment[],
    opts?: Record<string, unknown>,
    meta?: { phoenix?: boolean; messageId?: string },
  ): boolean => {
    const userMsg: ChatMessage = {
      // Caller-supplied when it must name this message later (a voice send's
      // Undo rewinds it, 2026-10-29); minted here otherwise.
      id: meta?.messageId ?? newMessageId(),
      role: 'user',
      content: text,
      timestamp: Date.now(),
      imageCount: images?.length,
    };
    // Send the on-screen message id so the server persists the user_message with
    // the SAME id -- making this just-sent message directly rewindable (no reload).
    const payload: Record<string, unknown> = { type: 'prompt', text, messageId: userMsg.id };
    if (images && images.length > 0) payload.images = images;
    if (opts) payload.opts = opts;
    // A VOICE-ROUTED turn. The server reads exactly this key to inject the
    // write-confirmation contract, so a rostered agent with a working directory
    // proposes rather than executes. It is set ONLY when true: a typed turn must
    // stay indistinguishable from what it was before this feature existed.
    if (meta?.phoenix) payload.phoenix = true;
    // THIS TAB STARTED THIS TURN, said before the frame leaves: the start hook
    // opts the socket in to live speech (tts_auto) so the server's reply speaker
    // is live before the first text_delta. Typed, dictated and roster-routed
    // wake turns all come through here.
    beginOwnTurn();
    // SENT FIRST, SHOWN SECOND. A socket that is still connecting (right after
    // a chat switch, or a phone waking) drops the frame -- WebSocket has no send
    // queue -- and a message shown as sent that never reached the server is a
    // lie. The caller keeps its draft when this returns false.
    if (!send(payload)) {
      endOwnTurn();
      showNotice('error', 'Not connected yet -- message not sent. Try again in a moment.');
      return false;
    }
    shareOwnTurn();

    setMessages((prev) => [...prev, userMsg] as ChatMessage[]);
    const unconfirmed = unconfirmedIdsRef.current;
    unconfirmed.add(userMsg.id);
    // Bound the set: a confirmation that never comes must not leak forever.
    if (unconfirmed.size > 50) unconfirmed.delete(unconfirmed.values().next().value as string);
    const sentHere = sentHereRef.current;
    sentHere.add(userMsg.id);
    if (sentHere.size > 50) sentHere.delete(sentHere.values().next().value as string);
    if (isStreamingRef.current) {
      // A turn is running, so the server HOLDS this one (prompt_queued). Shown queued
      // from the first frame, after the running reply, and the running turn's
      // activity, last text and phase clock are left alone. A server that runs it at
      // once after all clears the mark with its user_message_received.
      setQueuedIds((prev) => [...prev, userMsg.id]);
      return true;
    }
    // A fresh response is starting: drop any final-turn left over from a prior
    // response that ended without agent_end (e.g. an aborted/errored turn).
    lastTurnRef.current = null;
    ignoreLateEndRef.current = false;
    // A new run: a previous run's record (one whose terminal event never came) is not this run's.
    liveActivityRef.current = null;
    setLiveActivityState(null);
    setTurnItemStart(0);
    // Reset the phase clock NOW so the activity/stall timer measures from this
    // turn's start. Without this the first active render reads the stale mount
    // timestamp (the phase-transition effect runs a frame later), flashing a
    // bogus "stalled 430s" on a fresh turn after the page has idled.
    phaseStartedAtRef.current = Date.now();
    setIsStreaming(true);
    return true;
  }, [send, showNotice, beginOwnTurn, shareOwnTurn, endOwnTurn]);

  // A stop is the end of speaking this turn, whether or not the server confirms.
  const abort = useCallback(() => { endOwnTurn(); stopAbort(send); }, [stopAbort, send, endOwnTurn]);
  // Take a held prompt back; the bubble stays until the server confirms (it may be starting).
  const cancelQueued = useCallback((messageId: string) => { send({ type: 'cancel_queued', messageId }); }, [send]);
  const editQueued = useCallback((messageId: string) => {
    editingIdsRef.current.add(messageId);
    send({ type: 'cancel_queued', messageId });
  }, [send]);
  const reset = useCallback(() => send({ type: 'reset' }), [send]);
  const createChat = useCallback((b: AgentBackendName) => send({ type: 'create_chat', backend: b }), [send]);
  // Chat CRUD. The server answers each with a fresh agent_history, so the list
  // the panel shows is always the server's, never an optimistic local edit.
  const setFastOverride = useCallback((value: boolean | null) => {
    setFastOverrideState(value);
    send({ type: 'set_fast_override', fastOverride: value });
  }, [send]);

  const renameChat = useCallback((chatId: string, title: string) => {
    send({ type: 'rename_chat', chatId, title });
  }, [send]);
  const pinChat = useCallback((chatId: string, pinned: boolean) => {
    send({ type: 'set_pinned', chatId, pinned });
  }, [send]);
  const archiveChat = useCallback((chatId: string, archived: boolean) => {
    send({ type: 'set_archived', chatId, archived });
  }, [send]);
  const deleteChat = useCallback((chatId: string) => {
    send({ type: 'delete_chat', chatId });
  }, [send]);

  const runAsTask = useCallback((args: { prompt: string; mode: string }) => {
    send({ type: 'run_as_task', prompt: args.prompt, mode: args.mode });
  }, [send]);
  const rewindToMessage = useCallback((messageId: string) => {
    send({ type: 'rewind_to_message', messageId });
  }, [send]);
  const undoRewind = useCallback(() => {
    send({ type: 'undo_rewind' });
  }, [send]);
  const forkFromMessage = useCallback((messageId: string) => {
    send({ type: 'fork_from_message', messageId });
  }, [send]);

  const setContextLevel = useCallback((level: ContextLevel) => {
    setContextLevelState(level);
    send({ type: 'set_context_level', level });
  }, [send]);

  const setBackend = useCallback((b: AgentBackendName) => {
    // NOT optimistic. An EMPTY chat is rewritten in place and answered with
    // agent_history (which sets backend + model); a chat WITH a conversation
    // stays on its backend and the switch answers chat_created for a NEW chat.
    // Setting the backend here showed the new harness over the old chat --
    // pi and claude-code looked swapped.
    send({ type: 'set_backend', backend: b });
  }, [send]);

  const setModel = useCallback((spec: string | null) => {
    setModelState(spec);
    send({ type: 'set_model', modelSpec: spec });
  }, [send]);

  const sendTtsBufferStatus = useCallback((status: { ttsSessionId: string; bufferedMs: number; state: 'low' | 'ok' | 'high' }) => {
    send({ type: 'tts_buffer_status', ...status });
  }, [send]);

  // Server-side STT + TTS methods (shared with useChatSocket / useLiveAssistSocket).
  const { startStt, stopStt, checkTurn, startTts, stopTts, speakMessage, setTtsAuto } = useMediaCallbacks({
    send, setTtsPlaying, setSttPeek,
  });

  /**
   * The connection's ONE capture stream, arbitrated. This socket used to assert
   * -- by omitting the claim -- that it carried exactly one microphone, which was
   * true while AgentLane was the only one. The terminal surface makes it a second,
   * and two unarbitrated sessions feed the same server-side STT stream: the words
   * of whichever spoke last are what the other's turn finalizes.
   */
  const captureClaimRef = useRef<CaptureClaim | null>(null);
  if (!captureClaimRef.current) captureClaimRef.current = createCaptureClaim();

  const voiceSocket = useMemo<VoiceSocket>(() => ({
    startStt,
    stopStt,
    sendAudioBinary: sendBinary,
    sttPeek,
    sttResult,
    isConnected,
    checkTurn,
    turnVerdict,
    sttAccepted,
    sttError,
    captureClaim: captureClaimRef.current!,
  }), [startStt, stopStt, sendBinary, sttPeek, sttResult, isConnected, checkTurn, turnVerdict, sttAccepted, sttError]);

  return {
    messages,
    isConnected,
    isStreaming,
    currentStreamText,
    liveActivity,
    agentPhase,
    phaseStartedAt: phaseStartedAtRef.current,
    chatId: boundChatId,
    changes,
    costTotal,
    isMerging,
    historyLoaded,
    sendPrompt,
    abort,
    isStopping,
    queuedIds,
    cancelQueued,
    editQueued,
    reset,
    createChat,
    rewindToMessage,
    undoRewind,
    forkFromMessage,
    onRewoundPromptRef,
    onRestoreDraftRef,
    chats,
    renameChat,
    pinChat,
    archiveChat,
    deleteChat,
    runAsTask,
    spawnedTasks,
    voiceSocket,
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
    contextLevel,
    setContextLevel,
    backend,
    model,
    fastOverride,
    fastGlobal,
    setFastOverride,
    setBackend,
    setModel,
  };
}
