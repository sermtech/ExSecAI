import { useState, useEffect, useRef } from 'react';
import { Square, Pause, Play, Edit2, Check, X, MicOff, Mic, Settings, SlidersHorizontal } from 'lucide-react';
import { formatDurationClock } from '../../lib/format';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Field';
import type { LiveAssistConfig } from '../../lib/types';

interface StatusBarProps {
  config: LiveAssistConfig;
  sessionLabel: string;
  startTime: number;
  audioLevel: number;
  isListening: boolean;
  isPaused: boolean;
  isMuted: boolean;
  onPause: () => void;
  onUnpause: () => void;
  onStop: () => void;
  onMute: () => void;
  onUnmute: () => void;
  onLabelChange?: (label: string) => void;
  onEditConfig?: () => void;
  onVoiceSettings?: () => void;
}

function getListeningStatus(isPaused: boolean, isMuted: boolean, isListening: boolean): string {
  if (isPaused) return 'Paused';
  if (isMuted) return 'Muted';
  if (isListening) return 'Listening';
  return 'Idle';
}

export default function StatusBar({
  config,
  sessionLabel,
  startTime,
  audioLevel,
  isListening,
  isPaused,
  isMuted,
  onPause,
  onUnpause,
  onStop,
  onMute,
  onUnmute,
  onLabelChange,
  onEditConfig,
  onVoiceSettings,
}: StatusBarProps) {
  const [elapsed, setElapsed] = useState(0);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isEditingLabel, setIsEditingLabel] = useState(false);
  const [editLabelValue, setEditLabelValue] = useState(sessionLabel);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pausedAtRef = useRef<number | null>(null);
  const totalPausedRef = useRef(0);

  // Timer: tracks elapsed active (non-paused) time.
  // The cleanup function clears the previous interval on every re-run,
  // so we only need to set up the new state in each branch.
  useEffect(() => {
    if (isPaused) {
      pausedAtRef.current = Date.now();
      return () => {
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = null;
      };
    }

    // Unpausing: accumulate the paused duration before restarting
    if (pausedAtRef.current) {
      totalPausedRef.current += Date.now() - pausedAtRef.current;
      pausedAtRef.current = null;
    }

    timerRef.current = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startTime - totalPausedRef.current) / 1000));
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [startTime, isPaused]);

  const handleConfirmStop = () => {
    setShowConfirm(false);
    onStop();
  };

  const handleLabelSave = () => {
    const trimmed = editLabelValue.trim();
    if (trimmed && trimmed !== sessionLabel && onLabelChange) {
      onLabelChange(trimmed);
    }
    setIsEditingLabel(false);
  };

  const handleLabelCancel = () => {
    setEditLabelValue(sessionLabel);
    setIsEditingLabel(false);
  };

  const audioActive = isListening && audioLevel > 0.02 && !isPaused && !isMuted;
  const status = getListeningStatus(isPaused, isMuted, isListening);
  // The word carries the state; the dot repeats it in the status colour and is
  // the page's ONE live signal: it pulses only while sound is actually arriving.
  const statusTone = isPaused ? 'text-warn' : status === 'Listening' ? 'text-ok' : 'text-fg-muted';
  const showAgent = !!config.agentName && config.agentName !== 'custom' && config.agentName !== sessionLabel;

  return (
    <div className="rounded-lg border border-line bg-surface px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2 min-w-0">
      {/* Left: state, label, agent, timer */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
        <span className={`inline-flex items-center gap-1.5 shrink-0 text-cap font-medium ${statusTone}`}>
          <span
            aria-hidden="true"
            className={`w-2 h-2 rounded-full bg-current flex-shrink-0 ${audioActive ? 'pulse-dot' : ''}`}
          />
          {status}
        </span>
        {isEditingLabel ? (
          <div className="flex items-center gap-1 min-w-0">
            <Input
              type="text"
              aria-label="Session label"
              value={editLabelValue}
              onChange={(e) => setEditLabelValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleLabelSave();
                if (e.key === 'Escape') handleLabelCancel();
              }}
              className="w-32 min-w-0"
              autoFocus
            />
            <IconButton icon={Check} label="Save label" size="sm" onClick={handleLabelSave} />
            <IconButton icon={X} label="Cancel label edit" size="sm" onClick={handleLabelCancel} />
          </div>
        ) : (
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-body font-semibold text-fg truncate" title={sessionLabel}>
              {sessionLabel}
            </span>
            {showAgent && (
              <span className="hidden sm:inline text-cap text-fg-muted font-mono truncate">
                <span aria-hidden="true">· </span>{config.agentName}
              </span>
            )}
            {/* Always drawn: it was opacity-0 until hover from sm up, which a
                tablet's finger never sends. */}
            {onLabelChange && (
              <IconButton
                icon={Edit2}
                label="Edit label"
                size="sm"
                onClick={() => { setEditLabelValue(sessionLabel); setIsEditingLabel(true); }}
              />
            )}
          </div>
        )}
        <span className="text-body font-mono tabular-nums text-fg shrink-0">
          {formatDurationClock(elapsed)}
        </span>
        <span className="hidden md:inline text-cap text-fg-muted whitespace-nowrap">
          {config.skills.length > 0 && <>{config.skills.length} skills · </>}
          {config.sessionMode}
        </span>
        {isPaused && onEditConfig && (
          <Button size="sm" icon={Settings} onClick={onEditConfig} title="Edit agent & skills">
            Config
          </Button>
        )}
      </div>

      {/* Right: mute, pause, voice settings, stop -- all neutral */}
      <div className="flex items-center gap-1 sm:gap-2 shrink-0">
        {!isPaused && (
          isMuted ? (
            <IconButton icon={MicOff} label="Unmute microphone" pressed onClick={onUnmute} />
          ) : (
            <IconButton icon={Mic} label="Mute microphone" onClick={onMute} />
          )
        )}
        {isPaused ? (
          <IconButton icon={Play} label="Resume" onClick={onUnpause} />
        ) : (
          <IconButton icon={Pause} label="Pause" onClick={onPause} />
        )}
        {onVoiceSettings && (
          <IconButton icon={SlidersHorizontal} label="Voice & transcription settings" onClick={onVoiceSettings} />
        )}
        {showConfirm ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-fg-2">Stop?</span>
            <Button variant="danger" size="sm" onClick={handleConfirmStop}>
              Yes
            </Button>
            <Button size="sm" onClick={() => setShowConfirm(false)}>
              No
            </Button>
          </div>
        ) : (
          <Button size="sm" icon={Square} onClick={() => setShowConfirm(true)} title="Stop" aria-label="Stop" className="coarse:min-w-11">
            <span className="hidden sm:inline">Stop</span>
          </Button>
        )}
      </div>
    </div>
  );
}
