/**
 * Ambient mode -- the full-screen instrument surface.
 *
 * Design: docs/plans/2026-08-19-ambient-mode-design.md
 * Visual reference: docs/plans/2026-08-19-ambient-mocks/lattice.html
 *
 * AN OVERLAY, NOT A ROUTE, and that is architectural rather than aesthetic.
 * `ChatPanel` is never unmounted in this app (closed means
 * `visibility: hidden`, so its PTY survives), the wake lease and the shared
 * chat socket live in `Layout`, and `useVoiceSession` owns a real microphone.
 * A route change unmounts the current page -- navigating away from a live
 * voice turn to look at a picture of that voice turn would end it.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useVoiceSignal } from '../../hooks/ambient/useVoiceSignal';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { getVoiceSnapshot, isAnyMicStalled } from '../../lib/ambient/voice-bus';
import { MIC_STALLED_NOTICE } from '../../hooks/useVoiceSession';
import { AMBIENT_DARK, AMBIENT_LIGHT, type AmbientState } from '../../lib/ambient/palette';
import {
  AMBIENT_COPY,
  deriveAmbientState,
  glanceText,
  signalIsSubject,
  type AgentPhaseLike,
} from '../../lib/ambient/state';
import { createAmbientRenderer } from '../../lib/ambient/renderer';
import AmbientMicOrb from './AmbientMicOrb';
import { TOUCH_HIT } from '../ui/touch';

/**
 * The link stats are an INSTRUMENT, not part of the surface (CHAT-26, calm
 * fixes 2026-10-27: "2 LINKS / 34 LINK PX" read as debug output to the owner).
 * They draw only with this key set to '1' in the browser's localStorage.
 */
const AMBIENT_STATS_KEY = 'exsecai-ambient-stats';

export interface AmbientOverlayProps {
  onClose: () => void;
  connected: boolean;
  agentPhase: AgentPhaseLike;
  errorMessage?: string | null;
  /** The most recent thing the user said or typed. */
  lastQuestion: string | null;
  /** The answer so far -- the streaming text while it streams. */
  answer: string | null;
}

const MONO = 'font-mono text-fg-muted uppercase';

/**
 * MOUNTED ONLY WHILE OPEN, and there is no `open` prop deliberately.
 *
 * It asks the microphone's worklet for waveform frames for as long as it is
 * mounted, and those cost a postMessage out of the audio thread every ~32 ms.
 * An always-mounted version would make every surface that renders a chat pay
 * that forever, for a canvas nobody is looking at. It is also why there is no
 * `off` state: nothing can ask this component to draw a closed surface, because
 * a closed surface is not mounted. The caller guards.
 */
export default function AmbientOverlay({
  onClose,
  connected,
  agentPhase,
  errorMessage = null,
  lastQuestion,
  answer,
}: AmbientOverlayProps) {
  const fieldRef = useRef<HTMLCanvasElement | null>(null);
  const waveRef = useRef<HTMLCanvasElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const linksRef = useRef<HTMLElement | null>(null);
  const distRef = useRef<HTMLElement | null>(null);

  const voiceSignal = useVoiceSignal();

  const [state, setState] = useState<AmbientState>('idle');
  const [showStats] = useState(() => localStorage.getItem(AMBIENT_STATS_KEY) === '1');
  /** The wake microphone stopped delivering and is being rebuilt. A line beside
   *  the state, not a state: the session is still armed and still the agent's,
   *  and the surface must not read "Armed and quiet" over a deaf microphone
   *  (2026-10-07 21:04:49Z, 11.5 minutes of exactly that). */
  const [micPaused, setMicPaused] = useState(false);

  useFocusTrap(surfaceRef, true);

  // The one body-scroll lock in this app is Layout's, and this is the same
  // shape. Restored on unmount so a crash cannot leave the page frozen.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Everything the loop needs that changes on a React tick, held in a ref so
  // the animation frame reads current values without the effect re-subscribing
  // sixty times a second.
  const inputs = useRef({ connected, agentPhase, errorMessage });
  // Written in an effect, not during render: a ref assignment in the render
  // body is what `react-hooks/refs` refuses, and it is right to -- under
  // concurrent rendering the render can run without committing, which would
  // leave the animation frame reading values the user never saw.
  useEffect(() => {
    inputs.current = { connected, agentPhase, errorMessage };
  }, [connected, agentPhase, errorMessage]);

  useEffect(() => {
    const field = fieldRef.current;
    const wave = waveRef.current;
    if (!field || !wave) return;

    const renderer = createAmbientRenderer(field, wave);
    let raf = 0;
    let last = performance.now();
    let visible = !document.hidden;
    let shown: AmbientState | null = null;
    let shownPaused: boolean | null = null;

    const onVis = () => {
      visible = !document.hidden;
      // `last = now` on BOTH paths, or returning from a background tab
      // delivers a thirty-second dt and every spring in the field explodes.
      last = performance.now();
    };
    document.addEventListener('visibilitychange', onVis);

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible) {
        last = now;
        return;
      }
      const dt = Math.min(60, now - last);
      last = now;

      const i = inputs.current;
      const next = deriveAmbientState({
        connected: i.connected,
        errorMessage: i.errorMessage ?? null,
        voiceState: getVoiceSnapshot().state,
        agentPhase: i.agentPhase,
      });
      if (next !== shown) {
        shown = next;
        setState(next);
      }
      const paused = isAnyMicStalled();
      if (paused !== shownPaused) {
        shownPaused = paused;
        setMicPaused(paused);
      }

      // Pumped EVERY frame, fed silence in the states where the microphone is
      // not the subject, so it never goes stale and entering `listening` does
      // not arrive as a step.
      voiceSignal.pump(dt, signalIsSubject(next));

      const light = document.documentElement.classList.contains('light');
      renderer.frame({
        dt,
        now,
        state: next,
        palette: light ? AMBIENT_LIGHT : AMBIENT_DARK,
        signal: voiceSignal,
      });

      // Written straight to the DOM rather than through state: these change
      // every frame and a re-render per frame to print two numbers would cost
      // more than the whole field.
      if (linksRef.current) linksRef.current.textContent = String(renderer.stats.links);
      if (distRef.current) distRef.current.textContent = String(renderer.stats.dist);

      // SHIP THE INSTRUMENT THAT PROVES THE CLAIM. "The band is a real
      // waveform while the microphone is open" is otherwise unfalsifiable from
      // outside: a triggered trace and a mirrored envelope of the level draw
      // the same silhouette at a glance. This says which one is on screen, so
      // a probe can check it rather than a person squinting at it.
      const surface = surfaceRef.current;
      if (surface) {
        const mode = voiceSignal.signed ? 'wave' : 'envelope';
        if (surface.getAttribute('data-ambient-wave') !== mode) {
          surface.setAttribute('data-ambient-wave', mode);
        }
      }
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis);
      renderer.destroy();
    };
  }, [voiceSignal]);

  const copy = AMBIENT_COPY[state];

  return createPortal(
    <div
      ref={surfaceRef}
      data-ambient-state={state}
      role="dialog"
      aria-modal="true"
      aria-label="Ambient mode"
      className="ambient-surface fixed inset-0 z-[10000] overflow-hidden bg-bg"
    >
      {/* The field is the room behind the surface: fixed, inert, and it must
          never take a pointer event away from the controls above it. */}
      <canvas
        ref={fieldRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      <div className="relative isolate flex h-full flex-col">
        <header className="flex shrink-0 items-center gap-2 px-4 pt-4 sm:px-8">
          <div className="mr-auto flex items-baseline gap-2">
            <b className={`${MONO} text-fg text-cap tracking-[0.3em] font-medium`}>
              ExSecAI
            </b>
            <span className={`${MONO} text-micro tracking-[0.08em]`}>ambient</span>
          </div>
          <button
            onClick={onClose}
            aria-label="Close ambient mode"
            title="Close (Esc)"
            className={`${TOUCH_HIT} transition-press flex min-h-[36px] min-w-[36px] items-center justify-center rounded-full border border-line text-fg-2 duration-100 hover:border-line-strong hover:text-fg active:scale-[0.97]`}
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center sm:px-8">
          <div className="flex items-center gap-2">
            <span
              className="h-2 w-2 rounded-full bg-[var(--ambient-sa)]"
              style={{ boxShadow: '0 0 12px var(--ambient-sa)' }}
            />
            <span className={`${MONO} text-[10.5px] tracking-[0.24em]`}>{copy.kicker}</span>
          </div>

          <h1
            className="m-0 text-[clamp(28px,7vw,60px)] font-medium leading-none tracking-[-0.03em] text-[var(--ambient-sa)]"
            aria-live="polite"
          >
            {copy.headline}
          </h1>

          <p className="ambient-quiet m-0 max-w-[46ch] shrink-0 text-body leading-relaxed text-fg-2 sm:text-[15px]">
            {copy.desc}
          </p>

          {micPaused && (
            <p
              role="status"
              data-ambient-mic="paused"
              className="m-0 font-mono text-[10.5px] uppercase tracking-[0.24em] text-warn"
            >
              {MIC_STALLED_NOTICE}
            </p>
          )}

          <div className="ambient-band">
            <canvas
              ref={waveRef}
              aria-hidden="true"
              className="absolute inset-0 block h-full w-full"
            />
          </div>

          {/* THE LAST TURN IS A GLANCE, AND IT IS CLAMPED.
              An agent reply is unbounded -- measured on a real chat, the full
              text of one answer rendered 1076px tall at 40ch, which overflowed
              the column, pushed the wave band off the top of the viewport, and
              (before `flex: none`) made flex shrink the band to nothing. This
              surface is for watching a turn happen, not for reading it; the
              chat panel underneath is where the whole answer lives. */}
          <div className="flex max-w-[40ch] shrink-0 flex-col gap-2">
            {lastQuestion && (
              <p className="m-0 line-clamp-2 text-[clamp(17px,4vw,24px)] leading-snug tracking-[-0.015em] text-fg">
                &ldquo;{glanceText(lastQuestion)}&rdquo;
              </p>
            )}
            {glanceText(answer) && (
              <p className="ambient-quiet-soft m-0 line-clamp-4 text-body leading-relaxed text-fg-2 sm:text-lead">
                {glanceText(answer)}
              </p>
            )}
          </div>

          {/* THE ONE CONTROL ON THE SURFACE, and it is deliberately the primary
              object rather than a header chip: this is a takeover looked at from
              across a room, and hands-free operation is the whole point of it.
              It owns its own lease wiring -- see AmbientMicOrb's header for why
              that is the sanctioned shape and not a second source of truth. */}
          <AmbientMicOrb />

          {/* The instrument that proves the claim. "Link distance is the volume
              lever" is measurable here rather than asserted in a comment nobody
              re-reads. The task and loop counts that used to sit beside these
              went with the system signal: this surface reports the room, and a
              supervisor census is a different instrument on a different page. */}
          {showStats && (
          <div className="mt-2 flex shrink-0 flex-wrap items-start justify-center gap-x-6 gap-y-2">
            <Stat label="links" refEl={linksRef} />
            <Stat label="link px" refEl={distRef} />
          </div>
          )}
        </main>
      </div>
    </div>,
    document.body,
  );
}

/** Written straight to the DOM through `refEl`, never through state: these
 *  change every frame, and a re-render per frame to print two numbers would
 *  cost more than the whole field. */
function Stat({
  label,
  refEl,
}: {
  label: string;
  refEl: React.RefObject<HTMLElement | null>;
}) {
  return (
    <div className="flex min-w-[68px] flex-col gap-0.5">
      <b
        ref={refEl as React.Ref<HTMLElement>}
        className="font-mono text-[17px] font-medium tabular-nums text-fg"
      >
        0
      </b>
      <span className={`${MONO} text-[9px] tracking-[0.16em]`}>{label}</span>
    </div>
  );
}
