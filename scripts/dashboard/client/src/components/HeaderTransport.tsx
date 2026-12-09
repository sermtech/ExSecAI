/**
 * The header's two microphone keys, Phoenix and Rec, in one cassette-deck
 * housing (design: docs/plans/2026-10-19-separate-record-button-spec.md, C1).
 *
 * ONE HOUSING, TWO BUTTONS, NO SHARED GESTURE. Until 2026-10-19 a single chip
 * did both jobs: a tap toggled Phoenix and a 600 ms hold started a capture,
 * which nothing on screen said, which a slow click could trigger, and which a
 * keyboard could not reach at all. The two functions share nothing below this
 * component either -- the capture recorder opens its own microphone and holds
 * no voice claim (components/captures/AGENTS.md) -- so the housing groups them
 * visually and each key is an ordinary button with its own `aria-pressed`.
 *
 * A key that is ON sits pushed IN (2px down, inset shadow) and lit, like a
 * latched tape-deck key, so state is carried by depth, lamp and colour rather
 * than by a tint alone, built from theme tokens so the bevel holds on light
 * palettes too. Icon-first by the owner's choice: the words live in the
 * tooltip and the accessible name.
 *
 * The housing never folds into the header's More menu: a stop control two taps
 * deep is the one nobody finds in a hurry.
 */
import { useState, type ReactNode } from 'react';
import { Mic, MicOff, Circle, Square } from 'lucide-react';

/**
 * What the Phoenix lamp says. `elsewhere` = another device holds the wake
 * lease (the key stays up); `stalled` = on, but the microphone stopped
 * delivering and is being reopened.
 */
export type PhoenixLamp = 'off' | 'elsewhere' | 'armed' | 'capturing' | 'speaking' | 'stalled';

export interface HeaderTransportProps {
  phoenixOn: boolean;
  phoenixLamp: PhoenixLamp;
  phoenixTitle: string;
  onPhoenix: () => void;
  /** THIS device's recorder, not server truth: CaptureRecIndicator reports every device. */
  recording: boolean;
  onRecord: () => Promise<void>;
  /** The voice target chip (shell/VoiceTargetChip), rendered inside the housing after the keys. */
  voiceTarget?: ReactNode;
}

/* Below lg a key is 36x32 of ink with a 46x46 hit area, and the two keys sit
   10px apart so their overlays meet in the gap instead of overlapping (design
   section 10, 2026-10-19; they were 44x24 and 3px apart). The overlay is sized
   from the PADDING box, so each inset is one pixel past the arithmetic. */
const KEY = 'relative flex items-center justify-center gap-1 h-8 w-9 lg:h-6 rounded-[5px] border '
  + "before:absolute before:content-[''] before:-inset-y-[8px] before:-inset-x-[6px] lg:before:hidden "
  + 'transition-[transform,box-shadow,color] duration-75 disabled:opacity-60';
const KEY_UP = 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-muted)] '
  + 'shadow-[0_2px_0_rgba(0,0,0,0.3),0_2px_3px_rgba(0,0,0,0.15)] '
  + 'hover:text-[var(--text-primary)] active:translate-y-px active:shadow-[0_1px_0_rgba(0,0,0,0.3)]';
const KEY_DOWN = 'translate-y-[2px] border-transparent bg-[var(--surface-strong)] '
  + 'shadow-[inset_0_2px_3px_rgba(0,0,0,0.35)]';
const LAMP = 'w-1.5 h-1.5 rounded-full shrink-0';

const PHOENIX_LAMP: Record<PhoenixLamp, string> = {
  off: 'bg-[var(--text-muted)]/30',
  elsewhere: 'border border-[var(--accent-primary)]',
  armed: 'bg-[var(--accent-primary)] shadow-[0_0_5px_var(--accent-primary)]',
  capturing: 'bg-[var(--accent-primary)] shadow-[0_0_5px_var(--accent-primary)] animate-pulse',
  speaking: 'bg-[var(--accent-primary)] shadow-[0_0_5px_var(--accent-primary)]',
  stalled: 'bg-[var(--status-warning)] animate-pulse',
};

export default function HeaderTransport({
  phoenixOn, phoenixLamp, phoenixTitle, onPhoenix, recording, onRecord, voiceTarget,
}: HeaderTransportProps) {
  // getUserMedia and the device picker take real time; a second tap in that
  // window must not start a second capture.
  const [busy, setBusy] = useState(false);
  const record = async () => {
    setBusy(true);
    try { await onRecord(); } finally { setBusy(false); }
  };

  const recTitle = recording
    ? 'Record: stop the recording on this device'
    : 'Record: start a long-form recording on this device';

  return (
    <div
      role="group"
      aria-label="Microphone controls"
      className="flex items-center gap-2.5 lg:gap-[3px] p-[3px] rounded-lg border border-[var(--border-default)] bg-[var(--surface-strong)] shadow-[inset_0_1px_3px_rgba(0,0,0,0.3)] shrink-0"
    >
      <button
        type="button"
        onClick={onPhoenix}
        aria-pressed={phoenixOn}
        aria-label={`Hey Phoenix: ${phoenixTitle}`}
        title={phoenixTitle}
        className={`${KEY} ${phoenixOn ? `${KEY_DOWN} text-[var(--accent-primary)]` : KEY_UP}`}
      >
        {phoenixOn ? <Mic className="w-4 h-4 lg:w-3.5 lg:h-3.5 shrink-0" /> : <MicOff className="w-4 h-4 lg:w-3.5 lg:h-3.5 shrink-0" />}
        <span aria-hidden="true" data-lamp={phoenixLamp} className={`${LAMP} ${PHOENIX_LAMP[phoenixLamp]}`} />
      </button>
      <button
        type="button"
        onClick={() => { void record(); }}
        disabled={busy}
        aria-pressed={recording}
        aria-busy={busy}
        aria-label={recTitle}
        title={recTitle}
        className={`${KEY} ${recording ? `${KEY_DOWN} text-[var(--status-error)]` : KEY_UP}`}
      >
        {recording
          ? <Square className="w-3.5 h-3.5 lg:w-3 lg:h-3 shrink-0 fill-current" />
          : <Circle className="w-3.5 h-3.5 lg:w-3 lg:h-3 shrink-0 fill-current text-[var(--status-error)]/60" />}
        <span
          aria-hidden="true"
          className={`${LAMP} ${recording
            ? 'bg-[var(--status-error)] shadow-[0_0_6px_var(--status-error)] animate-pulse'
            : 'bg-[var(--text-muted)]/30'}`}
        />
      </button>
      {voiceTarget}
    </div>
  );
}
