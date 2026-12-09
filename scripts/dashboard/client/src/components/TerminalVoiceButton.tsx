import { useCallback } from 'react';
import VoiceInput from './VoiceInput';
import type { VoiceSocket } from '../hooks/useVoiceSession';
import { toTerminalInput } from '../lib/terminal-dictation';

/**
 * The microphone for a terminal pane.
 *
 * It is the SAME `VoiceInput` the chat composer and the workspace agent lane
 * use -- same gestures, same capture session, same voice settings -- differing
 * only in where a finished transcript goes and, therefore, in what its labels
 * are allowed to promise.
 *
 * ONE rule holds the whole surface together: BOTH sinks are wired to the same
 * insert. Everywhere else in the app `onAutoSend` means "send this as a turn",
 * and it fires from two places the user does not think of as configuration --
 * releasing a hold-to-talk press, and the `auto-send` default mode. In a shell,
 * "send" would mean "run", so the distinction is collapsed here rather than
 * respected. That is why a misheard command cannot execute itself: not because
 * the UI declines to press Enter, but because no path through this component
 * has a carriage return to press it with (see toTerminalInput).
 */

/** Separates one dictated phrase from the next. Continuous dictation finalizes
 *  on every pause, so without this "git" then "status" arrives as "gitstatus".
 *  A trailing space at a shell prompt is harmless. */
const PHRASE_SEPARATOR = ' ';

export interface TerminalVoiceButtonProps {
  /** The surface's voice transport -- the chat socket or the workspace agent
   *  socket, whichever one already exists behind this terminal. */
  serverStt: VoiceSocket;
  /** Type this at the shell prompt. Never called with an empty phrase. */
  onInsert: (text: string) => void;
  disabled?: boolean;
}

export default function TerminalVoiceButton({
  serverStt, onInsert, disabled,
}: TerminalVoiceButtonProps) {
  const insert = useCallback((raw: string) => {
    const text = toTerminalInput(raw);
    if (!text) return;      // a silent turn types nothing
    onInsert(text + PHRASE_SEPARATOR);
  }, [onInsert]);

  return (
    <VoiceInput
      serverStt={serverStt}
      onTextUpdate={insert}
      onAutoSend={insert}
      disabled={disabled}
      neverSends
      // The Voice settings panel is owned by a surface; the terminal has none.
      // It stays reachable from the chat composer's gear and the Settings page.
      hideSttGear
    />
  );
}
