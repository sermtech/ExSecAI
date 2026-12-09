import { Link } from 'react-router-dom';
import { Circle } from 'lucide-react';
import { useCaptures } from '../../hooks/useCaptures';
import { formatDuration, describeLag, elapsedMs } from '../../lib/capture-view';
import { useNow } from '../../hooks/useNow';

/**
 * The REC indicator, on every surface.
 *
 * It reads SERVER truth off the `captures` topic rather than the local
 * recorder's state, which is the whole point: a capture running on the phone has
 * to be visible on the desktop, and a capture running in another TAB has to be
 * visible in this one. A local-only indicator would show nothing in exactly the
 * cases where a user most needs to know something is recording.
 *
 * There is deliberately no way to hide it (design section 12). A recording
 * indicator with an off switch is not a recording indicator.
 *
 * `level` is the ONE local thing here, and it is optional for that reason: it is
 * this browser's own microphone, so it is absent when the recording belongs to
 * another device. It is worth showing where the recording already is, because a
 * level problem discovered in the transcript is discovered hours too late -- the
 * owner's 84-minute iPhone recording was clipping at 0.0 dB throughout and
 * nothing said so until it was read.
 */
export default function CaptureRecIndicator({ level }: { level?: number | null }) {
  const { data } = useCaptures();
  const now = useNow(1000);
  const live = (data ?? []).filter(c => c.live);
  if (!live.length) return null;

  // Peak, not RMS: what matters is whether it TOUCHED the ceiling, and an
  // average hides exactly that.
  const clipping = level != null && level >= 0.99;

  const names = [...new Set(live.map(c => c.deviceName))].join(' + ');
  // Elapsed is recomputed from the START rather than read off the row, so it
  // ticks between snapshots instead of jumping every time one lands.
  const elapsed = Math.max(...live.map(c => elapsedMs(c, now)));
  const lag = describeLag({ lagMs: Math.max(...live.map(c => c.lagMs)) });
  const duration = formatDuration(elapsed);

  return (
    <Link
      to="/captures"
      title={`Recording on ${names} (${duration})${lag ? ` -- transcription ${lag}` : ''}`
        + (clipping ? ' -- input is CLIPPING, turn the gain down in Voice settings' : '')}
      aria-label={`Recording on ${names}, ${duration}`}
      // 44px on a finger (design Rule H2), keyed to the pointer rather than
      // the width; the square before: layer is the WebKit rounded hit-test fix.
      // Below sm the pill is the DOT ONLY: with the timer it was 74px and grows
      // to h:mm:ss, which pushed the 375px header past its width and slid the
      // Phoenix key's hit layer onto Quick favorites (gate G5, 2026-10-22).
      className="relative before:absolute before:content-[''] before:-inset-px flex items-center justify-center gap-1.5 px-2 py-1 coarse:min-h-11 coarse:min-w-11 rounded-md text-xs font-medium border border-err/40 bg-err/10 text-err shrink-0"
    >
      <Circle className="w-2.5 h-2.5 fill-current animate-pulse" aria-hidden="true" />
      <span className="hidden sm:inline">REC {names}</span>
      <span className="hidden sm:inline tabular-nums">{duration}</span>
      {level != null && (
        <span
          className="hidden sm:flex items-center gap-1"
          role="meter"
          aria-label="Input level"
          aria-valuenow={Math.round(level * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span className="block w-8 h-1.5 rounded-full bg-err/20 overflow-hidden">
            <span
              className={`block h-full rounded-full transition-[width] duration-100 ${
                clipping ? 'bg-err' : 'bg-current opacity-70'}`}
              style={{ width: `${Math.min(100, Math.round(level * 100))}%` }}
            />
          </span>
          {clipping && <span className="font-semibold">CLIP</span>}
        </span>
      )}
    </Link>
  );
}
