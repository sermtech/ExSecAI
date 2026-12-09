import { useState, useCallback, useRef, useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { pluralize } from '../lib/plural';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Edit2, Check, X, RotateCcw, Download, Trash2, Plus, Monitor, MonitorUp, Loader2, AlertTriangle } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Icon } from '../components/ui/Icon';
import { Input, Select } from '../components/ui/Field';
import { OverflowMenu } from '../components/ui/OverflowMenu';
import SegmentedControl from '../components/live-assist/SegmentedControl';
import { fetchLiveAssistSession, updateLiveAssistSessionLabel, deleteLiveAssistSession } from '../lib/api';
import { useVoiceSession } from '../hooks/useVoiceSession';
import { useSttSettings } from '../hooks/useSttSettings';
import { useVoiceSessionConfig } from '../hooks/useVoiceSessionConfig';
import { useLiveAssistSocket } from '../hooks/useLiveAssistSocket';
import TranscriptPanel from '../components/live-assist/TranscriptPanel';
import ActionCardsPanel from '../components/live-assist/ActionCardsPanel';
import DetailPanel from '../components/live-assist/DetailPanel';
import SessionSetup from '../components/live-assist/SessionSetup';
import StatusBar from '../components/live-assist/StatusBar';
import PausedConfigEditor from '../components/live-assist/PausedConfigEditor';
import SessionHistory from '../components/live-assist/SessionHistory';
import ResumeDialog from '../components/live-assist/ResumeDialog';
import VoiceSettingsPanel from '../components/VoiceSettingsPanel';
import { useIsMobile } from '../hooks/useIsMobile';
import { usePointerDrag } from '../hooks/usePointerDrag';
import { formatDurationSec } from '../lib/format';
import { useConfirm } from '../contexts/confirm-context-value';
import { useCardStarted } from '../hooks/useCapabilityCards';
import type { LiveAssistConfig, LiveAssistRun, ResumeContextMode } from '../lib/types';

type MobileTab = 'transcript' | 'cards' | 'detail';

const LS_COLUMN_WIDTHS_KEY = 'live-assist-column-widths';
const DEFAULT_WIDTHS = [25, 40, 35];
const MIN_WIDTHS = [200, 250, 200];

function loadColumnWidths(): number[] {
  try {
    const stored = localStorage.getItem(LS_COLUMN_WIDTHS_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed) && parsed.length === 3) return parsed;
    }
  } catch {
    // ignore
  }
  return DEFAULT_WIDTHS;
}

function saveColumnWidths(widths: number[]) {
  try {
    localStorage.setItem(LS_COLUMN_WIDTHS_KEY, JSON.stringify(widths));
  } catch {
    // ignore
  }
}

interface ColumnResizeHandleProps {
  /** Which divider this is: it resizes columns `index` and `index + 1`. */
  index: number;
  columnWidths: number[];
  containerRef: RefObject<HTMLDivElement | null>;
  setColumnWidths: Dispatch<SetStateAction<number[]>>;
}

/**
 * One divider between two columns.
 *
 * This is a component and not a `handleDragStart(index, e)` callback on the
 * page because usePointerDrag is a hook, and a hook cannot be called per-item
 * inside the JSX that renders the dividers. Giving each divider its own
 * component gives each its own hook call at a fixed position in the render,
 * which is the rule, and lets it close over its index instead of being handed
 * one at mousedown time.
 */
function ColumnResizeHandle({ index, columnWidths, containerRef, setColumnWidths }: ColumnResizeHandleProps) {
  // The widths as they stood when the divider was grabbed. Every frame of the
  // drag is measured from these rather than from the live state, so a gesture
  // that gets clamped at a minimum and then reverses returns to exactly where
  // it started instead of accumulating drift.
  const startWidths = useRef<number[]>(columnWidths);

  const drag = usePointerDrag({
    cursor: 'col-resize',
    // A resize should start on the first pixel -- there is no competing gesture
    // on a divider for a slop circle to disambiguate against.
    threshold: 0,
    onStart: (e) => {
      // Keeps the browser from starting a text selection across the panels on
      // either side for the duration of the drag.
      e.preventDefault();
      startWidths.current = [...columnWidths];
    },
    onMove: ({ dx }) => {
      if (!containerRef.current) return;
      const startWidthsNow = startWidths.current;
      const containerWidth = containerRef.current.offsetWidth;
      const deltaPercent = (dx / containerWidth) * 100;

      const newWidths = [...startWidthsNow];
      const leftNew = startWidthsNow[index] + deltaPercent;
      const rightNew = startWidthsNow[index + 1] - deltaPercent;

      // Enforce min widths
      const leftMinPercent = (MIN_WIDTHS[index] / containerWidth) * 100;
      const rightMinPercent = (MIN_WIDTHS[index + 1] / containerWidth) * 100;

      if (leftNew >= leftMinPercent && rightNew >= rightMinPercent) {
        newWidths[index] = leftNew;
        newWidths[index + 1] = rightNew;
        setColumnWidths(newWidths);
      }
    },
    onEnd: () => {
      // Persist on release only, and read the value through the updater so we
      // save what the last accepted move committed rather than a stale copy.
      setColumnWidths((current) => {
        saveColumnWidths(current);
        return current;
      });
    },
  });

  return (
    <div className="w-px bg-line hover:bg-line-strong cursor-col-resize transition-colors flex-shrink-0 relative">
      {/* The visible divider is a 1px hairline, a poor target for a finger,
          so what actually receives the pointer is this transparent strip that
          spills 6px into each neighbour. Hovering it still lights the parent up
          because :hover matches the ancestors of the hovered element. touch-none
          is not optional: without it the browser claims the gesture for
          scrolling and pointermove stops arriving part-way through the drag. */}
      <div {...drag} className="absolute inset-y-0 -left-1.5 -right-1.5 z-sticky cursor-col-resize touch-none" />
    </div>
  );
}

type PageMode = 'setup' | 'active' | 'review' | 'replay';

export default function LiveAssistPage() {
  const [mode, setMode] = useState<PageMode>('setup');
  const [tab, setTab] = useState<'session' | 'history'>('session');
  const [config, setConfig] = useState<LiveAssistConfig | null>(null);
  const [startTime, setStartTime] = useState(0);
  const [sessionLabel, setSessionLabel] = useState('');
  const [replaySessionId, setReplaySessionId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [columnWidths, setColumnWidths] = useState(loadColumnWidths);
  const [hoveredChunkId, setHoveredChunkId] = useState<string | null>(null);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [isEditingReviewLabel, setIsEditingReviewLabel] = useState(false);
  const [editReviewLabelValue, setEditReviewLabelValue] = useState('');
  const [sessionDuration, setSessionDuration] = useState(0);
  const [lastSessionId, setLastSessionId] = useState<string | null>(null);
  const [showRestartDialog, setShowRestartDialog] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isAwaitingTitle, setIsAwaitingTitle] = useState(false);
  const [titleJustUpdated, setTitleJustUpdated] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showConfigEditor, setShowConfigEditor] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('transcript');
  const [dismissedSocketError, setDismissedSocketError] = useState<string | null>(null);
  const [dismissedSttError, setDismissedSttError] = useState<string | null>(null);

  const isMobile = useIsMobile();
  const containerRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const confirm = useConfirm();

  // WebSocket connection
  const socket = useLiveAssistSocket();

  // Opened from a chat capability card (`?agent=<name>&card=<cardId>`,
  // docs/plans/2026-09-28-chat-capabilities.md 6.7): the agent is preselected,
  // and the FIRST session id this page learns is reported to the card exactly
  // once: dropping the `card` param IS the once-only guard, so a later session
  // started on this page is never reported as that card's job. Starting the
  // session -- and any screen share -- stays the user's own tap.
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedAgent = searchParams.get('agent') ?? undefined;
  const cardParam = searchParams.get('card');
  const { mutate: reportCardStarted, error: cardReportError } = useCardStarted();
  useEffect(() => {
    if (!cardParam || !socket.sessionId) return;
    reportCardStarted({ cardId: cardParam, jobId: socket.sessionId });
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('card');
      return next;
    }, { replace: true });
  }, [cardParam, socket.sessionId, reportCardStarted, setSearchParams]);
  const { sendChunk: socketSendChunk, isPaused: socketIsPaused, activeCardId: socketActiveCardId, cards: socketCards, setActiveCardId: socketSetActiveCardId, startStt: socketStartStt, stopStt: socketStopStt, sendAudioBinary: socketSendAudioBinary, sttPeek: socketSttPeek } = socket;

  // Speech-to-text (unified hook with shared settings)
  const [sttSettings] = useSttSettings();
  // The dozen session settings shared with every other microphone in the app.
  // They used to be typed out here from `useVoiceConfig`, half of them through
  // `useSttSettings` instead -- two spellings of the same server config.
  const sessionConfig = useVoiceSessionConfig();
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  // Live Assist's transcripts are delivered SERVER-side: the socket turns each
  // stt_final into a chunk and the server feeds it to the agent (realtime-av's
  // onSttResult hook). So the sink here has nothing to deliver -- the session
  // only owns capture and endpointing.
  const noSink = useCallback(() => {}, []);
  const transcription = useVoiceSession({
    socket: {
      startStt: socketStartStt,
      stopStt: socketStopStt,
      sendAudioBinary: socketSendAudioBinary,
      sttPeek: socketSttPeek,
      // NO sttResult: finals are delivered server-side (above), so the session
      // must not wait for one to settle a stop -- absent says exactly that.
      isConnected: socket.isConnected,
      checkTurn: socket.checkTurn,
      turnVerdict: socket.turnVerdict,
    },
    mode: sttSettings.vadMode === 'push-to-talk' ? 'ptt' : 'direct',
    sink: 'turn',
    ...sessionConfig,
    onDictate: noSink,
    onTurn: noSink,
  });

  // Replay data
  const { data: replaySession } = useQuery({
    queryKey: ['live-assist-session', replaySessionId],
    queryFn: () => (replaySessionId ? fetchLiveAssistSession(replaySessionId) : null),
    enabled: !!replaySessionId,
  });

  // Label update mutation
  const labelMut = useMutation({
    mutationFn: ({ id, label }: { id: string; label: string }) => updateLiveAssistSessionLabel(id, label),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-sessions'] });
    },
  });

  // Delete session mutation
  const deleteMut = useMutation({
    mutationFn: deleteLiveAssistSession,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-sessions'] });
      setShowDeleteConfirm(false);
      setMode('setup');
      setReplaySessionId(null);
      setSelectedRunId(null);
      socket.setActiveCardId(null);
    },
  });

  // Derive current run data for replay
  const replayRuns = replaySession?.runs || [];
  const currentReplayRunId = selectedRunId || replaySession?.currentRunId || (replayRuns.length > 0 ? replayRuns[replayRuns.length - 1].runId : null);
  const currentReplayRun = replayRuns.find((r: LiveAssistRun) => r.runId === currentReplayRunId) || (replayRuns.length > 0 ? replayRuns[replayRuns.length - 1] : null);

  // Get the active card data
  const activeCard = (() => {
    if (mode === 'replay' && currentReplayRun) {
      return currentReplayRun.cards.find((c) => c.cardId === socket.activeCardId) || null;
    }
    return socket.cards.find((c) => c.cardId === socket.activeCardId) || null;
  })();

  // Get the data source based on mode
  const chunks = mode === 'replay' && currentReplayRun ? currentReplayRun.transcript : socket.chunks;
  const cards = mode === 'replay' && currentReplayRun ? currentReplayRun.cards : socket.cards;

  // Persist a label change to local state + server
  const saveLabel = useCallback(
    (label: string, sessionId: string | null) => {
      setSessionLabel(label);
      if (sessionId) {
        labelMut.mutate({ id: sessionId, label });
      }
    },
    [labelMut]
  );

  // Apply AI-suggested title when it arrives after stop
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (mode === 'review' && socket.suggestedTitle && lastSessionId) {
      saveLabel(socket.suggestedTitle, lastSessionId);
      setIsAwaitingTitle(false);
      setTitleJustUpdated(true);
      const timer = setTimeout(() => setTitleJustUpdated(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [socket.suggestedTitle]); // eslint-disable-line react-hooks/exhaustive-deps
  /* eslint-enable react-hooks/set-state-in-effect */

  // Timeout fallback: stop showing "generating title..." if no title arrives.
  // Server allows up to 30s queue drain + 30s title generation, so we use 65s.
  useEffect(() => {
    if (!isAwaitingTitle) return;
    const timer = setTimeout(() => setIsAwaitingTitle(false), 65000);
    return () => clearTimeout(timer);
  }, [isAwaitingTitle]);

  // Update document title during active session
  useEffect(() => {
    if (mode !== 'active') {
      document.title = 'Live Assist - ExSecAI';
      return;
    }
    const updateTitle = () => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      document.title = `Live Assist (${mins}:${secs}) - ExSecAI`;
    };
    updateTitle();
    const timer = setInterval(updateTitle, 1000);
    return () => {
      clearInterval(timer);
      document.title = 'Live Assist - ExSecAI';
    };
  }, [mode, startTime]);

  // beforeunload guard
  useEffect(() => {
    if (mode !== 'active') return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [mode]);

  // Start session
  const handleStart = useCallback(
    async (cfg: LiveAssistConfig) => {
      setConfig(cfg);
      setStartTime(Date.now());
      setMode('active');
      setTab('session');
      setSessionLabel(cfg.sessionLabel || cfg.agentName || 'custom');
      setIsMuted(false);
      socket.startSession(cfg);
      await transcription.start();
    },
    [socket, transcription]
  );

  // Pause/Unpause
  const handlePause = useCallback(() => {
    socket.pauseSession();
    transcription.pause();
  }, [socket, transcription]);

  const handleUnpause = useCallback(async () => {
    socket.unpauseSession();
    // Only restart transcription if not muted (mute is independent of pause)
    if (!isMuted) {
      await transcription.start();
    }
  }, [socket, transcription, isMuted]);

  // Mute/Unmute: only affects transcription, not the AI session
  const handleMute = useCallback(() => {
    setIsMuted(true);
    transcription.stop();
  }, [transcription]);

  const handleUnmute = useCallback(async () => {
    setIsMuted(false);
    // Only restart transcription if session is not paused
    if (!socket.isPaused) {
      await transcription.start();
    }
  }, [transcription, socket.isPaused]);

  // Stop session
  const handleStop = useCallback(() => {
    setLastSessionId(socket.sessionId);
    setSessionDuration(Math.floor((Date.now() - startTime) / 1000));
    setIsMuted(false);
    setIsAwaitingTitle(true);
    setShowDeleteConfirm(false);
    transcription.stop();
    socket.stopSession();
    setMode('review');
  }, [transcription, socket, startTime]);

  // Escape is a single keypress next to the keys used for navigation, so the
  // stop it triggers is the one that needs asking; the Stop button does not.
  const confirmStop = useCallback(async () => {
    if (await confirm({
      title: 'Stop the current session?',
      message: 'Recording ends and the session moves to review.',
      confirmLabel: 'Stop',
    })) {
      handleStop();
    }
  }, [confirm, handleStop]);

  // Resume session
  const handleResume = useCallback(
    async (sessionId: string, contextMode: ResumeContextMode) => {
      // Load session data to get config
      const sessionData = await fetchLiveAssistSession(sessionId);
      if (!sessionData) return;

      setConfig(sessionData.config);
      setStartTime(Date.now());
      setSessionLabel(sessionData.label || sessionData.config.agentName);
      setMode('active');
      setTab('session');
      setReplaySessionId(null);

      // Load prior run data into socket state for display
      const lastRun = sessionData.runs[sessionData.runs.length - 1];
      if (lastRun) {
        socket.setChunks(lastRun.transcript);
        socket.setCards(lastRun.cards);
      }

      socket.resumeSession(sessionId, contextMode);
      await transcription.start();
    },
    [socket, transcription]
  );

  // Open replay
  const handleReplay = useCallback(
    (sessionId: string) => {
      setReplaySessionId(sessionId);
      setSelectedRunId(null);
      setMode('replay');
      setTab('session');
      socket.setActiveCardId(null);
    },
    [socket]
  );

  // Back to setup
  const handleBackToSetup = useCallback(() => {
    setMode('setup');
    setReplaySessionId(null);
    setSelectedRunId(null);
    socket.setActiveCardId(null);
  }, [socket]);

  // Label change (for active session via StatusBar)
  const handleLabelChange = useCallback(
    (label: string) => saveLabel(label, socket.sessionId),
    [saveLabel, socket.sessionId]
  );

  // Confirm the review/replay label edit
  const confirmReviewLabel = useCallback(() => {
    const trimmed = editReviewLabelValue.trim();
    if (trimmed) {
      const targetId = mode === 'replay' ? replaySessionId : lastSessionId;
      saveLabel(trimmed, targetId);
      if (replaySessionId) {
        queryClient.invalidateQueries({ queryKey: ['live-assist-session', replaySessionId] });
      }
    }
    setIsEditingReviewLabel(false);
  }, [editReviewLabelValue, mode, replaySessionId, lastSessionId, saveLabel, queryClient]);

  // Config update while paused
  const handleConfigUpdate = useCallback(
    (updates: { agentName?: string; agentDescription?: string; skills?: string[] }) => {
      socket.updateConfig(updates);
      setConfig((prev) => (prev ? { ...prev, ...updates } : prev));
      setShowConfigEditor(false);
    },
    [socket]
  );

  // Sync server-confirmed config updates back to local state
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (socket.lastConfigUpdate) {
      setConfig((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          agentName: socket.lastConfigUpdate!.agentName,
          agentDescription: socket.lastConfigUpdate!.agentDescription,
          skills: socket.lastConfigUpdate!.skills,
        };
      });
    }
  }, [socket.lastConfigUpdate]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Column resizing lives in ColumnResizeHandle, above.

  // Scroll-to linking
  const scrollToChunk = useCallback((chunkId: string) => {
    if (isMobile) setMobileTab('transcript');
    setTimeout(() => {
      const el = document.querySelector(`[data-chunk-id="${chunkId}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 0);
  }, [isMobile]);

  const scrollToCard = useCallback((cardId: string) => {
    socket.setActiveCardId(cardId);
    if (isMobile) setMobileTab('cards');
    setTimeout(() => {
      const el = document.querySelector(`[data-card-id="${cardId}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 0);
  }, [socket, isMobile]);

  // Mobile: card click switches to detail tab
  const handleCardClick = useCallback((cardId: string) => {
    socket.setActiveCardId(cardId);
    if (isMobile) setMobileTab('detail');
  }, [socket, isMobile]);

  // Send a typed text message as a transcript chunk
  const handleSendText = useCallback(
    (text: string) => {
      const chunkId = `chunk-${Date.now()}`;
      const timestamp = new Date().toISOString();
      socketSendChunk(chunkId, text, timestamp, 'text');
    },
    [socketSendChunk]
  );

  // Keyboard shortcuts (active mode only)
  useEffect(() => {
    if (mode !== 'active') return;

    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === ' ' && !isInput) {
        e.preventDefault();
        if (socketIsPaused) {
          handleUnpause();
        } else {
          handlePause();
        }
      }

      if (e.key === 'Escape') {
        void confirmStop();
      }

      if (e.key === 'ArrowDown' && !isInput) {
        e.preventDefault();
        const currentIdx = socketActiveCardId
          ? socketCards.findIndex((c) => c.cardId === socketActiveCardId)
          : -1;
        if (currentIdx < socketCards.length - 1) {
          socketSetActiveCardId(socketCards[currentIdx + 1].cardId);
        }
      }

      if (e.key === 'ArrowUp' && !isInput) {
        e.preventDefault();
        const currentIdx = socketActiveCardId
          ? socketCards.findIndex((c) => c.cardId === socketActiveCardId)
          : socketCards.length;
        if (currentIdx > 0) {
          socketSetActiveCardId(socketCards[currentIdx - 1].cardId);
        }
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [mode, socketIsPaused, socketActiveCardId, socketCards, socketSetActiveCardId, handlePause, handleUnpause, confirmStop]);

  const isActive = mode === 'active' || mode === 'review' || mode === 'replay';
  const isReadOnly = mode === 'review' || mode === 'replay';

  // Session ID and run ID for CRUD operations
  const activeSessionId = mode === 'replay' ? replaySessionId : socket.sessionId;
  const activeRunId = mode === 'replay' ? currentReplayRunId : null; // Live mode run ID comes from server

  // Streaming content for the detail panel (only during active live sessions)
  const streamingContent = mode === 'active' && socket.activeCardId
    ? socket.streamingCards.get(socket.activeCardId) ?? undefined
    : undefined;

  return (
    <div className="flex flex-col h-full gap-3">
      {/* Header: the page title, then New (read-only modes), the view switch
          and the page's "..." (the screen-share page, D-053). On the setup
          screen it shares the centred card's column, so the title is not
          stranded at the left edge (LIBB-24). */}
      <div className={`flex items-center justify-between flex-wrap gap-2 ${tab === 'session' && mode === 'setup' ? 'max-w-2xl w-full mx-auto' : ''}`}>
        <h1 className="text-heading lg:text-title font-semibold tracking-tight text-fg">Live Assist</h1>
        <div className="flex items-center gap-2">
          {isReadOnly && (
            <Button variant={mode === 'review' ? 'primary' : 'secondary'} size="sm" icon={Plus} onClick={handleBackToSetup}>
              New
            </Button>
          )}
          <SegmentedControl
            label="Live Assist view"
            segments={[
              { key: 'session', label: 'Live session' },
              { key: 'history', label: 'History' },
            ]}
            value={tab}
            onChange={(key) => {
              setTab(key);
              if (key === 'session' && mode === 'replay' && !replaySessionId) setMode('setup');
            }}
          />
          <OverflowMenu
            label="Live Assist"
            panelClassName="w-72"
            actions={[
              {
                label: 'Show me what you are stuck on (share page)',
                icon: MonitorUp,
                onSelect: () => { window.open('/share', '_blank', 'noopener'); },
              },
            ]}
          />
        </div>
      </div>

      {tab === 'history' ? (
        <SessionHistory onReplay={handleReplay} onResume={handleResume} />
      ) : (
        <>
          {/* Setup or Status Bar */}
          {mode === 'setup' && <SessionSetup onStart={handleStart} initialAgent={requestedAgent} />}
          {mode === 'active' && config && (
            <StatusBar
              config={config}
              sessionLabel={sessionLabel}
              startTime={startTime}
              audioLevel={transcription.audioLevel}
              isListening={transcription.isListening}
              isPaused={socket.isPaused}
              isMuted={isMuted}
              onPause={handlePause}
              onUnpause={handleUnpause}
              onStop={handleStop}
              onMute={handleMute}
              onUnmute={handleUnmute}
              onLabelChange={handleLabelChange}
              onEditConfig={() => setShowConfigEditor(true)}
              onVoiceSettings={() => setShowVoiceSettings(true)}
            />
          )}
          {isReadOnly && (
            <div className="rounded-lg border border-line bg-surface px-3 sm:px-4 py-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center flex-wrap gap-x-2 gap-y-1 flex-1 min-w-0">
                  {/* Label display/edit */}
                  {isEditingReviewLabel ? (
                    <div className="flex items-center gap-1 min-w-0">
                      <Input
                        type="text"
                        aria-label="Session label"
                        value={editReviewLabelValue}
                        onChange={(e) => setEditReviewLabelValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') confirmReviewLabel();
                          if (e.key === 'Escape') setIsEditingReviewLabel(false);
                        }}
                        className="w-40 min-w-0"
                        autoFocus
                      />
                      <IconButton icon={Check} label="Save label" size="sm"onClick={confirmReviewLabel} />
                      <IconButton icon={X} label="Cancel label edit" size="sm" onClick={() => setIsEditingReviewLabel(false)} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 min-w-0">
                      <span
                        className={`text-sm font-semibold truncate transition-colors duration-500 ${
                          titleJustUpdated ? 'text-accent' : 'text-fg'
                        }`}
                      >
                        {mode === 'replay' ? (replaySession?.label || 'Untitled') : sessionLabel}
                      </span>
                      {isAwaitingTitle && mode === 'review' && (
                        <span className="text-mini text-fg-muted whitespace-nowrap">
                          generating title...
                        </span>
                      )}
                      {/* Always drawn: it was opacity-0 until hover, which a
                          finger never sends. */}
                      <IconButton
                        icon={Edit2}
                        label="Edit label"
                        size="sm"
                        onClick={() => {
                          const current = mode === 'replay' ? (replaySession?.label || '') : sessionLabel;
                          setEditReviewLabelValue(current);
                          setIsEditingReviewLabel(true);
                        }}
                      />
                    </div>
                  )}
                  <span className="text-xs text-fg-2 flex-shrink-0">
                    {mode === 'review' ? 'Session ended' : 'Replay'}
                    {' -- '}
                    <span className="font-mono tabular-nums">
                      {mode === 'review'
                        ? `${formatDurationSec(sessionDuration)} | ${pluralize(chunks.length, 'chunk')} | ${pluralize(cards.length, 'card')}`
                        : formatDurationSec(currentReplayRun?.stats?.duration || 0)}
                    </span>
                  </span>
                </div>
                <div className="flex items-center flex-wrap gap-2 min-w-0">
                  {/* Run selector for replay mode */}
                  {mode === 'replay' && replayRuns.length > 1 && (
                    <div className="min-w-0 max-w-full">
                    <Select
                      aria-label="Run"
                      value={currentReplayRunId || ''}
                      onChange={(e) => {
                        setSelectedRunId(e.target.value);
                        socket.setActiveCardId(null);
                      }}
                    >
                      {replayRuns.map((run: LiveAssistRun, idx: number) => (
                        <option key={run.runId} value={run.runId}>
                          Run {idx + 1} ({pluralize(run.transcript.length, 'chunk')}, {pluralize(run.cards.length, 'card')})
                        </option>
                      ))}
                    </Select>
                    </div>
                  )}
                  {/* Delete/Discard session */}
                  {showDeleteConfirm ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-fg-2">Delete?</span>
                      <Button
                        variant="danger"
                        size="sm"
                        loading={deleteMut.isPending}
                        onClick={() => {
                          const targetId = mode === 'replay' ? replaySessionId : lastSessionId;
                          if (targetId) deleteMut.mutate(targetId);
                        }}
                      >
                        Yes
                      </Button>
                      <Button size="sm" onClick={() => setShowDeleteConfirm(false)}>
                        No
                      </Button>
                    </div>
                  ) : null}

                  {/* Export session as Markdown */}
                  <Button
                    size="sm"
                    icon={Download}
                    title="Export session as Markdown"
                    onClick={() => {
                      const label = mode === 'replay' ? (replaySession?.label || 'Untitled') : sessionLabel;
                      const dur = mode === 'replay'
                        ? formatDurationSec(currentReplayRun?.stats?.duration || 0)
                        : formatDurationSec(sessionDuration);
                      const date = new Date().toLocaleDateString();
                      const lines = [
                        `# Session: ${label}`,
                        `Date: ${date}  Duration: ${dur}`,
                        '',
                        '## Transcript',
                        ...chunks.map((c) => {
                          const t = new Date(c.timestamp);
                          const hh = String(t.getHours()).padStart(2, '0');
                          const mm = String(t.getMinutes()).padStart(2, '0');
                          const ss = String(t.getSeconds()).padStart(2, '0');
                          return `- [${hh}:${mm}:${ss}] ${c.text}`;
                        }),
                        '',
                        '## Action Cards',
                        ...cards.flatMap((c) => [
                          `### ${c.title}`,
                          c.summary,
                          '',
                          c.fullContent,
                          '',
                        ]),
                      ];
                      const md = lines.join('\n');
                      const blob = new Blob([md], { type: 'text/markdown' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `session-${label.replace(/[^a-z0-9-]/gi, '-')}.md`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                  >
                    Export
                  </Button>
                  {/* Post-session actions (review mode) */}
                  {mode === 'review' && lastSessionId && (
                    <Button size="sm" icon={RotateCcw} onClick={() => setShowRestartDialog(true)}>
                      Restart
                    </Button>
                  )}
                  {/* Delete lives in the bar's "..." (red only inside the menu
                      item and the confirm). */}
                  <OverflowMenu
                    label="this session"
                    size="sm"
                    actions={[{ label: 'Delete session', icon: Trash2, danger: true, onSelect: () => setShowDeleteConfirm(true) }]}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Panel layout */}
          {isActive && isMobile && (
            <div className="flex-1 flex flex-col min-h-0 gap-2">
              {/* Phone: one panel at a time behind segments (DESKTOP-FIRST surface;
                  the note below says so). */}
              <SegmentedControl
                full
                label="Session panel"
                segments={[
                  { key: 'transcript', label: 'Transcript', count: chunks.length },
                  { key: 'cards', label: 'Actions', count: cards.length },
                  { key: 'detail', label: 'Card' },
                ]}
                value={mobileTab}
                onChange={setMobileTab}
              />

              {/* Single active panel */}
              <div className="flex-1 min-h-0 overflow-hidden rounded-lg border border-line bg-surface">
                {mobileTab === 'transcript' && (
                  <TranscriptPanel
                    chunks={chunks}
                    processingChunkIds={socket.processingChunkIds}
                    currentPeek={transcription.currentPeek}
                    hoveredCardId={hoveredCardId}
                    onChunkHover={setHoveredChunkId}
                    onMarkerClick={scrollToCard}
                    highlightedChunkId={hoveredChunkId}
                    sessionId={activeSessionId || undefined}
                    runId={activeRunId || undefined}
                    editable={isReadOnly}
                    onSendText={handleSendText}
                    isLive={mode === 'active'}
                    pinnedChunkIds={socket.pinnedChunkIds}
                    onTogglePin={socket.togglePin}
                  />
                )}
                {mobileTab === 'cards' && (
                  <ActionCardsPanel
                    cards={cards}
                    streamingCards={socket.streamingCards}
                    activeCardId={socket.activeCardId}
                    hoveredChunkId={hoveredChunkId}
                    onCardClick={handleCardClick}
                    onCardHover={setHoveredCardId}
                    onSourceChipClick={scrollToChunk}
                    highlightedCardId={null}
                    sessionId={activeSessionId || undefined}
                    runId={activeRunId || undefined}
                    editable={isReadOnly}
                    isLive={mode === 'active'}
                  />
                )}
                {mobileTab === 'detail' && (
                  <div className="flex flex-col h-full">
                    {/* Card navigation rail - horizontal scroll on mobile */}
                    {cards.length > 0 && (
                      <div className="flex-shrink-0 overflow-x-auto flex gap-2 px-2 py-1.5 border-b border-line">
                        {cards.map((card, idx) => {
                          const isRailActive = socket.activeCardId === card.cardId;
                          return (
                            <button
                              key={card.cardId}
                              data-card-rail={card.cardId}
                              onClick={() => socket.setActiveCardId(card.cardId)}
                              aria-pressed={isRailActive}
                              className={`relative before:absolute before:content-[''] before:-inset-px min-w-11 min-h-11 px-3 py-2 rounded-md font-mono tabular-nums text-cap transition-colors flex-shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                                isRailActive
                                  ? 'bg-[var(--surface-strong)] text-fg font-semibold'
                                  : 'text-fg-2 hover:bg-surface-2 hover:text-fg'
                              }`}
                              title={card.title}
                            >
                              {idx + 1}
                            </button>
                          );
                        })}
                        {Array.from(socket.streamingCards.keys()).map((cardId) => (
                          <div
                            key={cardId}
                            role="img"
                            aria-label="A card is being written"
                            title="A card is being written"
                            className="min-w-11 min-h-11 px-3 py-2 flex items-center justify-center flex-shrink-0"
                          >
                            {/* Static: the status bar's dot is the one live signal. */}
                            <Icon icon={Loader2} size="sm" className="text-fg-muted" />
                          </div>
                        ))}
                      </div>
                    )}
                    {/* Detail content */}
                    <div className="flex-1 min-w-0 overflow-hidden">
                      <DetailPanel
                        card={activeCard}
                        chunks={chunks}
                        sessionId={activeSessionId || undefined}
                        runId={activeRunId || undefined}
                        editable={isReadOnly}
                        streamingContent={streamingContent}
                      />
                    </div>
                  </div>
                )}
              </div>
              <p className="flex items-start gap-2 flex-shrink-0 px-3 py-2 rounded-lg bg-surface-2 text-cap text-fg-2">
                <Icon icon={Monitor} size="sm" className="mt-px text-fg-muted shrink-0" />
                Three columns side by side are better on desktop. Here they are tabs.
              </p>
            </div>
          )}

          {/* Three column layout (desktop) */}
          {isActive && !isMobile && (
            <div
              ref={containerRef}
              className="flex-1 flex min-h-0 rounded-xl border border-line bg-surface overflow-hidden"
            >
              {/* Column 1: Transcript */}
              <div className="h-full overflow-hidden" style={{ width: `${columnWidths[0]}%`, minWidth: MIN_WIDTHS[0] }}>
                <TranscriptPanel
                  chunks={chunks}
                  processingChunkIds={socket.processingChunkIds}
                  currentPeek={transcription.currentPeek}
                  hoveredCardId={hoveredCardId}
                  onChunkHover={setHoveredChunkId}
                  onMarkerClick={scrollToCard}
                  highlightedChunkId={hoveredChunkId}
                  sessionId={activeSessionId || undefined}
                  runId={activeRunId || undefined}
                  editable={isReadOnly}
                  onSendText={handleSendText}
                  isLive={mode === 'active'}
                  pinnedChunkIds={socket.pinnedChunkIds}
                  onTogglePin={socket.togglePin}
                />
              </div>

              {/* Drag handle 1 */}
              <ColumnResizeHandle
                index={0}
                columnWidths={columnWidths}
                containerRef={containerRef}
                setColumnWidths={setColumnWidths}
              />

              {/* Column 2: Action Cards */}
              <div className="h-full overflow-hidden" style={{ width: `${columnWidths[1]}%`, minWidth: MIN_WIDTHS[1] }}>
                <ActionCardsPanel
                  cards={cards}
                  streamingCards={socket.streamingCards}
                  activeCardId={socket.activeCardId}
                  hoveredChunkId={hoveredChunkId}
                  onCardClick={handleCardClick}
                  onCardHover={setHoveredCardId}
                  onSourceChipClick={scrollToChunk}
                  highlightedCardId={null}
                  sessionId={activeSessionId || undefined}
                  runId={activeRunId || undefined}
                  editable={isReadOnly}
                  isLive={mode === 'active'}
                />
              </div>

              {/* Drag handle 2 */}
              <ColumnResizeHandle
                index={1}
                columnWidths={columnWidths}
                containerRef={containerRef}
                setColumnWidths={setColumnWidths}
              />

              {/* Column 3: Detail */}
              <div className="h-full overflow-hidden" style={{ width: `${columnWidths[2]}%`, minWidth: MIN_WIDTHS[2] }}>
                <DetailPanel
                  card={activeCard}
                  chunks={chunks}
                  sessionId={activeSessionId || undefined}
                  runId={activeRunId || undefined}
                  editable={isReadOnly}
                  streamingContent={streamingContent}
                />
              </div>
            </div>
          )}

          {/* Error display - dismissible banners */}
          {cardReportError && (
            <div className="flex items-start gap-2 text-xs text-fg-2 bg-surface border border-line rounded-md px-3 py-2">
              <Icon icon={AlertTriangle} size="sm" label="Warning" className="text-warn shrink-0" />
              <span>The chat card could not be linked to this session: {cardReportError.message}</span>
            </div>
          )}
          {socket.error && dismissedSocketError !== socket.error && (
            <div className="flex items-center justify-between gap-2 text-xs text-fg-2 bg-surface border border-line rounded-md pl-3 pr-1 py-1">
              <span className="flex items-start gap-2">
                <Icon icon={AlertTriangle} size="sm" label="Warning" className="text-warn shrink-0" />
                <span>{socket.error}</span>
              </span>
              <IconButton icon={X} label="Dismiss" size="sm" onClick={() => setDismissedSocketError(socket.error)} />
            </div>
          )}
          {transcription.errorMessage && dismissedSttError !== transcription.errorMessage && (
            <div className="flex items-center justify-between gap-2 text-xs text-fg-2 bg-surface border border-line rounded-md pl-3 pr-1 py-1">
              <div className="flex items-start gap-2">
                <Icon icon={AlertTriangle} size="sm" label="Warning" className="text-warn shrink-0" />
                <div>
                <span>{transcription.errorMessage}</span>
                {transcription.errorMessage.toLowerCase().includes('microphone') && (
                  <span className="block text-mini text-fg-2 mt-0.5">Microphone requires HTTPS. Use the text input instead.</span>
                )}
                </div>
              </div>
              <IconButton icon={X} label="Dismiss" size="sm" onClick={() => setDismissedSttError(transcription.errorMessage)} />
            </div>
          )}
        </>
      )}

      {/* Paused config editor */}
      {showConfigEditor && config && (
        <PausedConfigEditor
          config={config}
          onSave={handleConfigUpdate}
          onClose={() => setShowConfigEditor(false)}
        />
      )}

      {/* The one Voice settings panel: input, wake word and output. Live
          Assist has no kokoro voice catalog of its own, so the Voice select
          shows the saved voice and says where to change it. */}
      <VoiceSettingsPanel
        isOpen={showVoiceSettings}
        onClose={() => setShowVoiceSettings(false)}
      />

      {/* Restart session dialog (shared component) */}
      <ResumeDialog
        isOpen={showRestartDialog}
        onClose={() => setShowRestartDialog(false)}
        onConfirm={(mode) => {
          if (lastSessionId) {
            handleResume(lastSessionId, mode);
            setShowRestartDialog(false);
          }
        }}
        title="Restart session"
        sessionLabel={sessionLabel}
      />
    </div>
  );
}
