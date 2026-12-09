import { AlertTriangle, ImageIcon } from 'lucide-react';
import type { SceneSize } from './scene-size';
import { formatBytes, imagesRemaining, SCENE_CAP_BYTES, WARN_RATIO } from './scene-size';

/**
 * The readout this spike was built to produce.
 *
 * Every image Excalidraw holds is a base64 data URL inside scene.files, so the
 * scene grows with the pictures on it and stops being savable at 5 MiB -- both
 * at the server (drawings-store.js:17) and in this page's own localStorage
 * (bisected: 5,242,368 chars for one key). The gauge is therefore the honest
 * centre of the chrome rather than a debug line in a corner: it is the number
 * that decides whether this approach survives contact with a real board.
 */
export default function SceneGauge({ size }: { size: SceneSize }) {
  const pct = Math.min(100, size.fillRatio * 100);
  const fill = size.level === 'over'
    ? 'var(--status-error)'
    : size.level === 'warn' ? 'var(--status-warning)' : 'var(--accent-primary)';
  const remaining = imagesRemaining(size);

  return (
    <div className="min-w-0 w-full sm:w-[22rem]">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-micro uppercase tracking-[0.18em] text-[var(--text-muted)]">Scene payload</span>
        <span
          className="text-cap tabular-nums"
          style={{ fontFamily: 'var(--font-mono-stack)', color: size.level === 'ok' ? 'var(--text-secondary)' : fill }}
        >
          {formatBytes(size.bytes)}
          <span className="text-[var(--text-muted)]"> / {formatBytes(SCENE_CAP_BYTES)}</span>
        </span>
      </div>

      {/* The rail. Ticks sit at the quarters so the eye can read "past half"
          without decoding the number, and the warn threshold is drawn where it
          actually is rather than described in a tooltip. */}
      <div
        className="relative mt-1.5 h-1.5 rounded-full overflow-hidden bg-[var(--bg-tertiary)] border border-[var(--border-default)]"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={SCENE_CAP_BYTES}
        aria-valuenow={Math.round(size.bytes)}
        aria-valuetext={`${formatBytes(size.bytes)} of ${formatBytes(SCENE_CAP_BYTES)}`}
        aria-label="Serialized scene size against the 5 MB cap"
      >
        <div className="board-gauge-fill absolute inset-y-0 left-0" style={{ width: `${pct}%`, backgroundColor: fill }} />
        {[0.25, 0.5, 0.75].map((t) => (
          <span
            key={t}
            aria-hidden="true"
            className="absolute inset-y-0 w-px bg-[var(--bg-primary)] opacity-60"
            style={{ left: `${t * 100}%` }}
          />
        ))}
      </div>

      <div className="mt-1.5 flex items-center gap-2 text-micro text-[var(--text-muted)]">
        <ImageIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">{size.imageCount} image{size.imageCount === 1 ? '' : 's'}</span>
        <span aria-hidden="true">/</span>
        <span className="tabular-nums">{size.elementCount} element{size.elementCount === 1 ? '' : 's'}</span>
        {remaining !== null && size.level !== 'over' && (
          <>
            <span aria-hidden="true">/</span>
            <span className="tabular-nums">room for ~{remaining} more at this size</span>
          </>
        )}
      </div>

      {size.level !== 'ok' && (
        <p
          className="mt-2 flex items-start gap-1.5 text-mini leading-snug"
          style={{ color: fill }}
          role={size.level === 'over' ? 'alert' : undefined}
        >
          <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
          <span>
            {size.level === 'over'
              ? 'Past 5 MB. The server would refuse to save this scene, and localStorage has already stopped accepting it.'
              : `Past ${Math.round(WARN_RATIO * 100)}% of the 5 MB cap. Delete an image before adding another.`}
          </span>
        </p>
      )}
    </div>
  );
}
