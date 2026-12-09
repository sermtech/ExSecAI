import { useRef, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import { useTerminal } from '../hooks/useTerminal';
import { useSurfaceNotice } from '../hooks/useSurfaceNotice';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import MobileAccessoryBar from './MobileAccessoryBar';
import TerminalVoiceButton from './TerminalVoiceButton';
import type { VoiceSocket } from '../hooks/useVoiceSession';

/** A scrollback replay smaller than this reattaches quietly (CODE-27). */
const RESUME_TOAST_MIN_BYTES = 256 * 1024;

interface TerminalViewProps {
  isVisible: boolean;
  /** The server terminal this view attaches to (created over REST before it). */
  terminalId: string;
  /** Live font size in px; the parent can offer zoom controls. */
  fontSize?: number;
  /** Register a clear callback so the parent can clear the scrollback. */
  onClearRef?: (clear: () => void) => void;
  /** Register a send-input callback so the parent can type text at the prompt
   *  (IDE file drops). Raw bytes, never followed by a return. */
  onSendInputRef?: (fn: (data: string) => void) => void;
  /**
   * The surface's voice transport. When present, a microphone is shown and a
   * dictated phrase is TYPED at the shell prompt -- never followed by a return.
   * Absent means no microphone, which is how a caller opts out and how a
   * terminal that is not the focused one stays silent (see ProjectTerminals).
   */
  serverStt?: VoiceSocket;
}

function formatKB(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

export default function TerminalView({ isVisible, terminalId, fontSize, onClearRef, onSendInputRef, serverStt }: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    connectionState,
    resumedInfo,
    clearResumedInfo,
    sendInput,
    clear,
  } = useTerminal(containerRef, isVisible, terminalId, fontSize);
  const showNotice = useSurfaceNotice();
  const isMobile = useIsMobile();
  const keyboardHeight = useKeyboardHeight(isMobile && isVisible);
  const [tapHintDismissed, setTapHintDismissed] = useState(false);

  // On mobile the black terminal gives no hint that it's tappable to raise the
  // keyboard. Show a one-time affordance until the user first taps it (or the
  // native keyboard is already up).
  const showTapHint = isMobile && isVisible && keyboardHeight === 0 && !tapHintDismissed
    && connectionState === 'connected';

  // Register the clear callback with the parent (for a header "clear" control).
  useEffect(() => {
    if (onClearRef) onClearRef(clear);
  }, [onClearRef, clear]);

  // Register the send-input callback with the parent (for IDE file drops).
  useEffect(() => {
    if (onSendInputRef) onSendInputRef(sendInput);
  }, [onSendInputRef, sendInput]);

  // One-shot resumed-session toast, only for a replay big enough to notice the
  // wait. Every reattach replays its scrollback -- on a phone that is every
  // terminal chip switch -- and a toast over the header each time said nothing
  // the screen did not already show (CODE-27).
  useEffect(() => {
    if (!resumedInfo) return;
    if (resumedInfo.bytes >= RESUME_TOAST_MIN_BYTES) {
      showNotice('success', `Resumed session -- replayed ${formatKB(resumedInfo.bytes)} of scrollback`);
    }
    clearResumedInfo();
  }, [resumedInfo, showNotice, clearResumedInfo]);

  // While the terminal is active on mobile, lock the page behind from scrolling
  // so one-finger drags scroll xterm's viewport instead of chaining to the
  // window (mirrors the sidebar scroll-lock in Layout.tsx).
  useEffect(() => {
    if (!(isMobile && isVisible)) return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtml = html.style.overflow;
    const prevBody = body.style.overflow;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    return () => {
      html.style.overflow = prevHtml;
      body.style.overflow = prevBody;
    };
  }, [isMobile, isVisible]);

  return (
    <div
      className="relative flex flex-col h-full"
      style={isMobile ? { paddingBottom: keyboardHeight } : undefined}
    >
      {connectionState === 'connecting' && (
        <div className="text-center text-fg-muted text-cap py-1 border-b border-line shrink-0">
          Connecting to shell...
        </div>
      )}

      {connectionState === 'reconnecting' && (
        <div
          className="flex items-center gap-2 text-cap shrink-0 bg-surface text-warn border-b border-line"
          style={{ padding: '4px 12px' }}
        >
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>
            Reconnecting... the shell keeps running on the server.
          </span>
        </div>
      )}

      {/* xterm mount kept as a direct flex child (self-closing -- xterm owns its
          inner DOM) so the FitAddon always measures a concrete flex height. */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 xterm-container"
        style={{ background: '#0a0a0a' }}
        onPointerDown={() => setTapHintDismissed(true)}
      />

      {/* Tap-to-type hint: absolute against the relative root, floating just
          above the accessory bar. Pointer-transparent so taps reach the term. */}
      {showTapHint && (
        <div
          className="absolute left-1/2 -translate-x-1/2 z-raised pointer-events-none flex items-center gap-2 px-3 py-1.5 rounded-full text-mini bg-surface border border-line-strong text-fg-2"
          style={{ bottom: 96 }}
        >
          <span>Tap to type</span>
          <span className="text-fg-muted">
            {'\u00b7'} use <b className="text-fg font-mono">/</b> or the <b className="text-fg">{'\u2328'}</b> key below
          </span>
        </div>
      )}

      {/* Dictation. Positioned like the tap-to-type hint above -- clear of the
          mobile accessory bar, which owns the bottom edge on a phone. */}
      {serverStt && (
        <div
          className="absolute right-3 z-raised"
          style={{ bottom: isMobile && isVisible ? 96 : 12 }}
        >
          <TerminalVoiceButton
            serverStt={serverStt}
            onInsert={sendInput}
            disabled={connectionState !== 'connected'}
          />
        </div>
      )}

      {isMobile && isVisible && <MobileAccessoryBar onSend={sendInput} />}
    </div>
  );
}
