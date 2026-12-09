import { useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import { Mic, Loader2, Settings2, AlertCircle } from 'lucide-react';
import { useVoiceSession } from '../hooks/useVoiceSession';
import type { VoiceSocket } from '../hooks/useVoiceSession';
import { useVoiceConfig } from '../hooks/useVoiceConfig';
import { useVoiceSessionConfig } from '../hooks/useVoiceSessionConfig';
import { useAmbientPublisher } from '../hooks/ambient/useAmbientPublisher';
import { TOUCH_HIT } from './ui/touch';
import { registerHeadsetTarget, type HeadsetOutput } from '../lib/headsetTarget';
import type { LivePreview } from '../lib/livePreview';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface VoiceInputProps {
  onTextUpdate: (text: string) => void;
  onAutoSend: (text: string) => void;
  disabled?: boolean;
  /** The surface's voice transport. Absent on a surface with no socket. */
  serverStt?: VoiceSocket;
  hideSttGear?: boolean;
  /**
   * This surface never SENDS a transcript, whatever the configured sink -- the
   * terminal types it at the shell prompt instead. Only the wording changes here;
   * the surface is what actually routes both sinks to the same place. It exists
   * because every label below otherwise promises to send, and on the one surface
   * where "send" would mean "run a command" that promise must not be made.
   */
  neverSends?: boolean;
  /**
   * Open the one Voice settings panel. The panel is owned by the SURFACE, not by
   * this button: the surface is what holds the voice catalog and the live TTS
   * session the panel needs, and it also opens the same panel from its header,
   * so there is exactly one instance per surface instead of one per gear.
   *
   * Optional: a surface with no panel of its own (the terminal) passes nothing,
   * and the gear is not rendered rather than being wired to a dead handler.
   */
  onOpenSettings?: () => void;
  /**
   * Make this microphone the one the headset button toggles
   * (lib/headsetTarget.ts, docs/plans/2026-10-21-headset-button.md). Opt-in: only
   * the main chat composer sets it, so the terminal mic and every other surface
   * never react to the media keys. Not registered while `disabled`, so a press
   * then logs `no_target` instead of silently doing nothing.
   */
  headsetTarget?: boolean;
  /**
   * The composer's own Send, pressed by a `composer_send` headset stop once the
   * dictation has landed. Absent: that output only inserts.
   */
  onHeadsetSend?: () => void;
  /**
   * The words being recognised right now, for the composer to draw in its input
   * box (docs/plans/2026-10-29-composer-live-dictation-preview.md). Null when
   * nothing is live. The mic itself stays icon only. Absent (the terminal): not
   * reported anywhere.
   */
  onLivePreview?: (preview: LivePreview | null) => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const LONG_PRESS_MS = 300;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function VoiceInput({
  onTextUpdate,
  onAutoSend,
  disabled,
  serverStt,
  hideSttGear,
  neverSends,
  onOpenSettings,
  headsetTarget,
  onHeadsetSend,
  onLivePreview,
}: VoiceInputProps) {
  // ONE read of the server voice config. useSttSettings would be a second
  // subscription to the same ['voice'] query, translated field-for-field.
  const voice = useVoiceConfig();
  const input = voice.input;
  // The dozen session settings that are the same on every surface. Shared with
  // Live Assist and the wake agent, so they cannot be given different values.
  const sessionConfig = useVoiceSessionConfig();

  const isRecordingRef = useRef(false);
  const [longPressActive, setLongPressActive] = useState(false);
  // Where a stop that OVERRODE the sink sends the turn it is finalizing: true
  // after a hold release (sends), false after a headset stop (into the
  // composer). Held through the finalize window, so the live preview keeps
  // describing that final, and forgotten when the next session starts. Null:
  // the configured sink.
  const [stopSends, setStopSends] = useState<boolean | null>(null);

  // Long-press refs
  const longPressActiveRef = useRef(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClickRef = useRef(false);

  // Headset send bookkeeping: did anything reach the composer in this session,
  // and did a `composer_send` press ask for the composer to be sent on settle.
  const dictatedRef = useRef(false);
  const sendOnSettleRef = useRef(false);
  const onHeadsetSendRef = useRef(onHeadsetSend);
  useEffect(() => { onHeadsetSendRef.current = onHeadsetSend; }, [onHeadsetSend]);
  const onDictate = useCallback((text: string) => {
    dictatedRef.current = true;
    onTextUpdate(text);
  }, [onTextUpdate]);

  // The two dimensions of the capture session. The stored spellings
  // ('push-to-talk', 'auto-send') are load-bearing -- they are what the server
  // config and every existing browser store already hold.
  const stt = useVoiceSession({
    socket: serverStt ?? null,
    mode: input.vadMode === 'push-to-talk' ? 'ptt' : 'direct',
    sink: input.defaultMode === 'auto-send' ? 'turn' : 'dictate',
    ...sessionConfig,
    // How this microphone names itself to the OTHER capture session on the same
    // socket when it holds the connection's one capture stream.
    label: 'the composer microphone',
    onDictate,
    onTurn: onAutoSend,
  });

  const isRecording = stt.isListening;
  useEffect(() => { isRecordingRef.current = isRecording; }, [isRecording]);

  // Ambient mode READS this microphone and must never open one: a connection
  // has exactly one server-side STT stream, arbitrated first-wins, so a second
  // session opened for a visualiser could take the capture away from the user's
  // actual dictation. The level and the waveform go the same way, through the
  // one hook the wake agent also uses.
  useAmbientPublisher(stt);

  // start() reports its own failures through stt.status/errorMessage, so none of
  // these handlers awaits it. Every start in this component goes through here.
  const startSession = useCallback(() => {
    setStopSends(null);
    void stt.start();
  }, [stt]);

  const toggleRecording = useCallback(() => {
    if (isRecordingRef.current) stt.stop();
    else startSession();
  }, [stt, startSession]);

  // THE HEADSET PRESS. Start is the mic button's start. Stop is ALWAYS into the
  // composer (`sink: 'dictate'`), and `composer_send` then presses the composer's
  // own Send once the session has settled. Why not `stop({ sink: 'turn' })`, the
  // hold-to-talk release: that override covers only the turn being finalized at
  // stop time. Continuous ('direct') dictation cycles a turn on EVERY pause and
  // delivers each one to the configured sink as it finalizes, so by the press
  // the composer already holds the earlier phrases and only the last is pending
  // -- a turn-sink stop would send that last phrase alone and strand the rest.
  // Settling into the composer and sending IT sends exactly what the mic button
  // would have put there. Nothing is sent when nothing was dictated, or when the
  // session ends in an error (the words stay in the composer).
  const headsetPress = useCallback((output: HeadsetOutput) => {
    if (isRecordingRef.current) {
      sendOnSettleRef.current = output === 'composer_send';
      setStopSends(false);
      stt.stop({ sink: 'dictate' });
    } else {
      // A refused capture claim reports itself through status/errorMessage and
      // the error bubble below -- the same surface as a mic click.
      startSession();
    }
  }, [stt, startSession]);
  const headsetPressRef = useRef(headsetPress);
  useEffect(() => { headsetPressRef.current = headsetPress; }, [headsetPress]);

  useEffect(() => {
    if (!headsetTarget || disabled) return;
    return registerHeadsetTarget({
      press: (output) => headsetPressRef.current(output),
      isListening: () => isRecordingRef.current,
    });
  }, [headsetTarget, disabled]);

  // A new session ('loading') forgets the last one's send; the settle from
  // 'listening' to 'idle' sends if asked and something was dictated.
  const prevStatusRef = useRef(stt.status);
  useEffect(() => {
    const was = prevStatusRef.current;
    prevStatusRef.current = stt.status;
    if (stt.status === 'loading') {
      dictatedRef.current = false;
      sendOnSettleRef.current = false;
      return;
    }
    if (was !== 'listening' || stt.status === 'listening') return;
    const send = sendOnSettleRef.current && stt.status === 'idle' && dictatedRef.current;
    sendOnSettleRef.current = false;
    if (send) onHeadsetSendRef.current?.();
  }, [stt.status]);

  const handleMicClick = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    toggleRecording();
  }, [toggleRecording]);

  // --- Long-press pointer handlers ---
  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const handlePointerDown = useCallback(() => {
    if (disabled) return;
    clearLongPressTimer();
    longPressTimerRef.current = setTimeout(() => {
      // Held past the threshold: this is a hold-to-talk press, not a tap.
      longPressActiveRef.current = true;
      setLongPressActive(true);
      suppressClickRef.current = true;
      if (!isRecordingRef.current) startSession();
    }, LONG_PRESS_MS);
  }, [disabled, startSession, clearLongPressTimer]);

  const handlePointerUp = useCallback(() => {
    clearLongPressTimer();

    if (longPressActiveRef.current) {
      // Hold-to-talk release: this gesture SENDS, whatever the configured sink.
      longPressActiveRef.current = false;
      setLongPressActive(false);
      setStopSends(true);
      stt.stop({ sink: 'turn' });
      // suppressClickRef stays true to block the click event that follows pointerup
    }
    // If short tap (< 300ms), timer was cleared and click handler runs normally
  }, [stt, clearLongPressTimer]);

  const handlePointerCancel = useCallback(() => {
    clearLongPressTimer();
    if (longPressActiveRef.current) {
      longPressActiveRef.current = false;
      setLongPressActive(false);
      // Discard: pause instead of stop to avoid triggering onFinal
      stt.pause();
    }
  }, [stt, clearLongPressTimer]);

  // The live partial, only while listening: a session that errored can keep its
  // last partial, and those words are already preserved into the composer.
  const previewText = stt.status === 'listening' ? stt.currentPeek.trim() : '';
  const previewSends = !neverSends
    && (stopSends ?? (longPressActive || input.defaultMode === 'auto-send'));
  const onLivePreviewRef = useRef(onLivePreview);
  useEffect(() => { onLivePreviewRef.current = onLivePreview; }, [onLivePreview]);
  // A LAYOUT effect: the final lands in the composer in the same render that
  // clears the partial, and an update made here is flushed before paint -- a
  // passive effect could let one frame show the final AND its ghost.
  useLayoutEffect(() => {
    onLivePreviewRef.current?.(previewText ? { text: previewText, sends: previewSends } : null);
  }, [previewText, previewSends]);
  useEffect(() => () => onLivePreviewRef.current?.(null), []);

  const isLoading = stt.status === 'loading';
  const hasError = stt.status === 'error';

  // What releasing the hold actually DOES here. On a surface that never sends,
  // the configured default mode is irrelevant -- both sinks insert.
  const releaseVerb = neverSends ? 'insert' : 'send';
  const releaseLabel = `Release to ${releaseVerb}`;

  function getMicTooltip(): string {
    if (longPressActive) return releaseLabel;
    if (hasError) return stt.errorMessage || 'Voice input error';
    if (isLoading) return 'Loading voice model...';
    if (isRecording) {
      return neverSends || input.defaultMode === 'dictation'
        ? 'Recording - click to stop'
        : 'Recording - click to stop & send';
    }
    return `Hold to record, release to ${releaseVerb}`;
  }

  // Calm redesign: a live microphone is the ok colour (the prototype's
  // talking pill), filled only while a hold is in progress; red is left to
  // errors. Colour is never the only signal -- the icon and label change too.
  function getMicButtonStyle(): string {
    if (disabled) return 'text-fg-muted opacity-30 cursor-not-allowed';
    if (hasError) return 'text-err hover:bg-err/10';
    if (longPressActive) return 'text-bg bg-ok border-transparent';
    if (isRecording) return 'text-ok border-ok';
    return 'text-fg-2 hover:text-fg hover:bg-surface-2';
  }

  function getMicIcon(): React.ReactNode {
    const iconClass = 'w-4 h-4';
    if (isLoading) return <Loader2 className={`${iconClass} animate-spin`} />;
    if (hasError) return <AlertCircle className={iconClass} />;
    return <Mic className={iconClass} />;
  }

  // ICON ONLY (owner, 2026-10-27): no words on the button and no bubble above
  // it. The state is the glyph, its colour and the ring; the words are the
  // tooltip and the accessible name. No live partial words are shown HERE: the
  // composer draws them in its input box through `onLivePreview`.
  const micTooltip = getMicTooltip();
  // The end phrase heard (endword mode) turns the ring accent: the cue the live
  // preview bubble used to carry, so the user can keep talking if it was not meant.
  const ringColour = stt.endPhraseHeard ? 'border-accent' : 'border-ok';

  // TOUCH_HIT on both buttons: this serves the chat composer AND the terminal
  // mic, so it owns its 44px touch size rather than each caller lifting it.
  return (
    <div className="relative flex items-center gap-0.5">
      {/* Mic button */}
      <div className="relative">
        <button
          onClick={handleMicClick}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerCancel}
          disabled={disabled}
          className={`${TOUCH_HIT} shrink-0 w-10 h-10 rounded-md flex items-center justify-center transition-all touch-none select-none ${getMicButtonStyle()}`}
          title={micTooltip}
          aria-label={micTooltip}
        >
          {getMicIcon()}
        </button>

        {/* Audio level ring */}
        {isRecording && (
          <div
            className={`absolute inset-0 rounded-md pointer-events-none border-2 ${ringColour}`}
            style={{
              opacity: longPressActive
                ? 0.5 + stt.audioLevel * 0.5
                : 0.3 + stt.audioLevel * 0.7,
              transform: `scale(${longPressActive
                ? 1.1 + stt.audioLevel * 0.2
                : 1 + stt.audioLevel * 0.15})`,
              transition: 'opacity 0.1s ease-out, transform 0.1s ease-out',
            }}
          />
        )}

        {/* Long-press ripple rings */}
        {longPressActive && (
          <>
            <div className={`absolute inset-0 rounded-md pointer-events-none border ${ringColour} mic-pulse-ring`} style={{ animationDelay: '0ms' }} />
            <div className={`absolute inset-0 rounded-md pointer-events-none border ${ringColour} mic-pulse-ring`} style={{ animationDelay: '300ms' }} />
          </>
        )}
      </div>

      {/* Settings gear (hidden on mobile when hideSttGear is set, and absent
          entirely on a surface that owns no Voice settings panel) */}
      {!hideSttGear && onOpenSettings && (
        <button
          onClick={onOpenSettings}
          disabled={disabled || isRecording || isLoading}
          className={`${TOUCH_HIT} shrink-0 w-10 h-10 sm:w-8 sm:h-8 flex items-center justify-center text-fg-muted hover:text-fg-2 transition-colors active:opacity-70 disabled:opacity-30 disabled:cursor-not-allowed`}
          title="Voice settings"
        >
          <Settings2 className="w-3.5 h-3.5" />
        </button>
      )}

    </div>
  );
}
