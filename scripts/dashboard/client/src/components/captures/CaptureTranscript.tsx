import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useCaptureTranscript } from '../../hooks/useCaptures';
import { formatTimecode } from '../../lib/capture-view';
import type { CaptureLane } from '../../lib/types/capture';
import { Button } from '../ui/Button';

/**
 * The raw transcript, collapsed by default.
 *
 * Collapsed because the ORGANIZED notes are the point of the feature and the raw
 * rows are the evidence behind them -- a five-hour capture is thousands of lines,
 * and putting them first would bury what the user came for. It is one click away
 * rather than one page away because "what did they actually say" is the question
 * notes provoke.
 *
 * The lane filter is what speaker attribution looks like here: the mic lane is
 * the near side of the room and the system lane is the far side plus whatever
 * the computer played, which is why per-track transcripts buy attribution
 * without a diarization model.
 */
export default function CaptureTranscript({
  captureId, lanes,
}: {
  captureId: string;
  lanes: CaptureLane[];
}) {
  const [open, setOpen] = useState(false);
  const [lane, setLane] = useState<CaptureLane | 'all'>('all');
  const { data: rows, isLoading } = useCaptureTranscript(open ? captureId : null);

  const shown = (rows ?? []).filter(r => lane === 'all' || r.lane === lane);

  // A label is needed as soon as more than one KIND of line is present, and a
  // Phoenix marker is one of those kinds. Without this a marker in a mic-only
  // capture renders as unlabelled speech -- i.e. as something a person in the
  // room said, which is exactly the confusion the marker exists to remove.
  const showLabels = lanes.length > 1 || shown.some(r => r.lane === 'phoenix');

  return (
    <div className="border-t border-line pt-3 mt-3">
      <Button
        size="sm"
        variant="ghost"
        icon={open ? ChevronDown : ChevronRight}
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="-ml-2.5"
      >
        Raw transcript
      </Button>

      {open && (
        <div className="mt-2">
          {lanes.length > 1 && (
            <div role="group" aria-label="Lane" className="inline-flex flex-wrap gap-0.5 p-0.5 mb-2 rounded-lg bg-surface-2">
              {/* A segmented control: the pressed lane is a raised surface AND
                  announced (aria-pressed), so it does not rest on colour alone. */}
              {(['all', ...lanes] as const).map(value => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setLane(value as CaptureLane | 'all')}
                  aria-pressed={lane === value}
                  className={`h-7 coarse:min-h-11 px-2.5 rounded-md text-cap font-medium transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:outline-accent ${
                    lane === value ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg'
                  }`}
                >
                  {value === 'all' ? 'Both lanes' : value}
                </button>
              ))}
            </div>
          )}

          {isLoading && <p className="text-cap text-fg-muted">Loading...</p>}
          {!isLoading && shown.length === 0 && (
            <p className="text-cap text-fg-muted">
              Nothing transcribed yet. Transcription runs on a background tick.
            </p>
          )}
          {shown.length > 0 && (
            <div className="max-h-96 overflow-y-auto divide-y divide-line text-body">
              {shown.map((r, i) => (
                <p key={`${r.trackId}-${r.t0}-${i}`} className={`flex gap-2 py-1.5 ${r.lane === 'phoenix' ? 'bg-surface-2' : ''}`}>
                  <span className="shrink-0 font-mono tabular-nums text-mini text-fg-muted pt-0.5">
                    {formatTimecode(r.t0)}
                  </span>
                  {showLabels && (
                    <span className={`shrink-0 text-mini pt-0.5 w-16 ${
                      r.lane === 'phoenix'
                        ? 'text-accent font-medium'
                        : 'text-fg-muted'
                    }`}>
                      [{r.lane}]
                    </span>
                  )}
                  <span className="min-w-0 text-fg">{r.text}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
