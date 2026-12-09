import { useCapture } from '../../hooks/useCaptures';
import { captureSegmentAudioUrl } from '../../lib/api/captures';
import { formatTimecode, formatDuration, describeGaps } from '../../lib/capture-view';
import type { AudioStatus } from '../../lib/capture-view';

/**
 * The per-track audio players, and the warnings that go with them.
 *
 * ONE PLAYER PER SEGMENT, not one per track. A capture's audio is deliberately
 * many self-contained files: every discontinuity -- a crash, a sleep, a lost
 * chunk, a server restart -- rolls a new segment rather than appending a suspect
 * byte to the last one, and that is what makes a killed tab leave a decodable
 * file behind. Concatenating them in the browser would need the very thing the
 * design refuses to do on disk.
 *
 * Each closed segment has been remuxed with cues, so the browser can seek it
 * with Range requests. The OPEN one -- the live tail -- has not, so it is
 * labelled rather than silently unseekable.
 */
export default function CaptureAudio({
  captureId, audio,
}: {
  captureId: string;
  audio: AudioStatus;
}) {
  const { data: capture } = useCapture(captureId);
  if (!capture) return null;

  const gaps = describeGaps(capture.tracks);

  if (audio.kind === 'expired') {
    return (
      <p className="text-cap text-fg-muted">
        Audio expired. The transcript and notes are kept.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {gaps.map((g) => (
        <p key={g} className="text-cap text-warn">{g}</p>
      ))}

      {capture.tracks.map((track) => {
        // A segment that never took a byte has no audio to offer, and one whose
        // audio has been swept would give the player a 410.
        const playable = track.segments.filter(s => s.lastSeq >= 0 && !s.audioDeletedAt);
        if (!playable.length) return null;
        return (
          <div key={track.trackId}>
            <p className="text-cap text-fg-2 mb-1">
              {track.lane} lane
              {track.status === 'interrupted' && ' (interrupted)'}
            </p>
            <div className="space-y-1">
              {playable.map((seg, i) => {
                const live = track.status === 'recording' && i === playable.length - 1;
                return (
                  <div key={seg.segId} className="flex items-center gap-2">
                    <span className="shrink-0 font-mono tabular-nums text-mini text-fg-muted w-16">
                      {seg.anchorMs == null ? '--:--' : formatTimecode(seg.anchorMs)}
                    </span>
                    {/* A closed segment is remuxed with cues, so its metadata
                        gives the player a real duration and seeking; with
                        preload=none it read 0:00 / 0:00 (LIBB-30). The open
                        tail has no cues yet, so it loads nothing up front. */}
                    <audio
                      controls
                      preload={live ? 'none' : 'metadata'}
                      className="min-w-0 flex-1 h-8"
                      src={captureSegmentAudioUrl(capture.id, track.trackId, seg.segId)}
                    />
                    {live ? (
                      <span className="shrink-0 text-cap text-fg-2">live</span>
                    ) : seg.durMs > 0 && (
                      <span className="shrink-0 font-mono tabular-nums text-mini text-fg-muted" title="Measured length of this segment">
                        {formatDuration(seg.durMs)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
