import { useState } from 'react';
import MarkdownView from '../markdown/MarkdownView';
import {
  ChevronDown, ChevronRight, Lock, LockOpen, Sparkles, Trash2, Square, Pencil,
  RefreshCw, AlertTriangle, FileAudio,
} from 'lucide-react';
import { useCaptureNotes, useCaptureCommands } from '../../hooks/useCaptures';
import { useConfirm } from '../../contexts/confirm-context-value';
import {
  formatDuration, describeLag, audioStatus, describeAudio, elapsedMs,
  resolveDeviceName,
} from '../../lib/capture-view';
import type { CaptureGroup } from '../../lib/capture-view';
import type { CaptureSummary, CaptureDevice } from '../../lib/types/capture';
import CaptureTranscript from './CaptureTranscript';
import CaptureAudio from './CaptureAudio';
import { captureTitle, shortWhen } from './capture-title';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Field';
import { Icon } from '../ui/Icon';

/**
 * One capture inside a card: notes first, then the evidence.
 *
 * NOTES ARE THE POINT. The whole feature exists so a day of talking becomes
 * something readable, and the raw transcript and the audio are what you open
 * when you doubt a line of it -- so they sit below, collapsed, in that order.
 */
function CaptureBody({
  row, retentionDays, now,
}: {
  row: CaptureSummary;
  retentionDays: number;
  now: number;
}) {
  const { data: notes } = useCaptureNotes(row.id);
  const { organize, patch, remove, stop, retranscribe, transcribeNow } = useCaptureCommands();
  const confirm = useConfirm();
  const [confirmScratch, setConfirmScratch] = useState(false);
  const audio = audioStatus(row, retentionDays, now);

  // Organizing may not run past transcription, or the notes would silently omit
  // one side of a conversation. Nothing to organize is a normal state, not an
  // error, so the button says why it is disabled.
  const behindCeiling = row.organizeCeilingMs - row.organizedThroughMs;

  return (
    <div className="pt-3">
      {/*
        A blank transcript has two very different causes and they must not look
        the same: a quiet room, or an engine that refused every window. The
        second one used to be silent -- a whole recording read as "nothing was
        said" while the audio sat intact on disk (2026-07-30). It is stated
        here, with the way back next to it.
      */}
      {row.failedWindows > 0 && (
        <p className="flex items-start gap-1.5 text-cap text-warn mb-2">
          <Icon icon={AlertTriangle} size="xs" className="mt-0.5" />
          <span>
            {row.failedWindows} window{row.failedWindows === 1 ? '' : 's'} could not be
            transcribed, so parts of this recording are missing from the transcript.
            The audio is still here -- re-transcribe once the engine is working.
          </span>
        </p>
      )}
      {notes?.text?.trim()
        ? (
          <MarkdownView>{notes.text}</MarkdownView>
        )
        : (
          <p className="text-body text-fg-2">
            {row.transcribedThroughMs === 0
              // The old copy said only that a tick exists, which reads as "wait
              // and hope" -- and the tick is five minutes by default, which is a
              // long time to stare at that sentence. Say how much is waiting,
              // and put the button that skips the wait right beside it.
              ? `Nothing transcribed yet -- ${formatDuration(row.durationMs)} of audio is waiting. `
                + 'This happens on a background pass, or press Transcribe now.'
              : 'Not organized yet. Organize turns the transcript into notes.'}
          </p>
        )}

      {notes && notes.archives.length > 0 && (
        <p className="text-cap text-fg-muted mt-2">
          Earlier passes archived: <span className="font-mono">{notes.archives.join(', ')}</span>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 mt-3">
        {/*
          FIRST, and deliberately: organizing cannot outrun transcription, so on
          a capture with a lag this is the only button that does anything.
        */}
        {row.lagMs > 0 && (
          <Button size="sm" variant="secondary" icon={FileAudio}
            onClick={() => transcribeNow.mutate(row.id)}
            disabled={transcribeNow.isPending}
            title={`Transcribe the ${formatDuration(row.lagMs)} not yet covered, instead of `
              + 'waiting for the background pass'}
          >
            {transcribeNow.isPending ? 'Transcribing...' : 'Transcribe now'}
          </Button>
        )}

        <Button size="sm" variant="secondary" icon={Sparkles}
          onClick={() => organize.mutate({ id: row.id })}
          disabled={organize.isPending || behindCeiling <= 0}
          title={behindCeiling > 0
            ? `Organize the ${formatDuration(behindCeiling)} that has been transcribed but not organized`
            : 'Already organized as far as transcription has reached'}
        >
          {organize.isPending ? 'Organizing...' : 'Organize'}
        </Button>

        <Button size="sm" variant="secondary" icon={row.keep ? Lock : LockOpen}
          onClick={() => patch.mutate({ id: row.id, patch: { keep: !row.keep } })}
          title={row.keep
            ? 'Audio is kept forever -- click to let it expire on the normal schedule'
            : 'Keep this audio past its expiry'}
        >
          {row.keep ? 'Kept' : 'Keep audio'}
        </Button>

        {row.live && (
          <Button size="sm" variant="secondary" icon={Square}
            onClick={() => stop.mutate(row.id)}
          >
            Stop
          </Button>
        )}

        {notes?.text
          ? (
            <Button size="sm" variant="ghost"
              onClick={() => {
                if (!confirmScratch) { setConfirmScratch(true); return; }
                setConfirmScratch(false);
                organize.mutate({ id: row.id, fromScratch: true });
              }}
              onBlur={() => setConfirmScratch(false)}
            >
              {/* The existing notes are ARCHIVED, not destroyed -- but the button
                  still asks, because a user cannot see notes-1.md from here. */}
              {confirmScratch ? 'Archive and rebuild?' : 'Re-organize from scratch'}
            </Button>
          )
          : null}

        {(row.failedWindows > 0 || row.transcribedThroughMs > 0) && (
          <Button size="sm" variant="secondary" icon={RefreshCw}
            onClick={() => retranscribe.mutate(row.id)}
            disabled={retranscribe.isPending}
            title="Clear the transcript and read the audio again. Notes are untouched."
          >
            Re-transcribe
          </Button>
        )}

        {/* Neutral at rest; the red lives in the confirm that names what goes. */}
        <Button size="sm" variant="ghost" icon={Trash2} className="ml-auto"
          onClick={async () => {
            const ok = await confirm({
              title: 'Delete this capture?',
              message: `${captureTitle(row)} -- its audio, transcript and notes go with it.`,
              confirmLabel: 'Delete',
            });
            if (ok) remove.mutate(row.id);
          }}
        >
          Delete
        </Button>
      </div>

      <div className="mt-3">
        <p className="text-cap text-fg-2 mb-1"><span className="font-semibold text-fg">Audio</span> · {describeAudio(audio)}</p>
        <CaptureAudio captureId={row.id} audio={audio} />
      </div>

      <CaptureTranscript captureId={row.id} lanes={row.lanes} />
    </div>
  );
}

/**
 * One card in the inbox.
 *
 * Captures sharing a `groupId` collapse into one card because the user declared
 * them to be one event -- a Zoom recorded from the desk and the phone is one
 * meeting with two microphones. Their lifecycles, transcripts and retention stay
 * INDEPENDENT (only the view couples), so each member keeps its own body.
 */
export default function CaptureCard({
  group, devices, retentionDays, now, asRow = false,
}: {
  group: CaptureGroup;
  devices: CaptureDevice[] | undefined;
  retentionDays: number;
  now: number;
  /** A row inside the page's hairline list (no border of its own) rather than a card. */
  asRow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const { patch } = useCaptureCommands();
  const head = group.captures[0];
  const lag = describeLag(group);
  // DEDUPED, like CaptureGroup.deviceNames. A group can hold two captures from
  // one device (the same phone recording the same event twice), and mapping the
  // members straight to chips renders that device twice with a duplicate React
  // key. The chips answer "which devices heard this", not "how many captures".
  const names = [...new Set(group.captures.map(c => resolveDeviceName(c, devices)))];

  const elapsed = elapsedMs(group, now);

  return (
    <div className={asRow ? 'px-3 py-2' : 'rounded-xl border border-line bg-surface p-3'}>
      <div className="flex items-start gap-2">
        <button
          onClick={() => setOpen(v => !v)}
          aria-expanded={open}
          className="active:opacity-70 flex-1 min-w-0 flex items-start gap-2 text-left coarse:min-h-11"
        >
          {open
            ? <Icon icon={ChevronDown} size="sm" className="mt-0.5 text-fg-2" />
            : <Icon icon={ChevronRight} size="sm" className="mt-0.5 text-fg-2" />}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 flex-wrap">
              {/* One live signal per view: the header's Rec lamp pulses; this dot
                  is still, and the word says it so state is never colour alone. */}
              {group.live && (
                <span className="inline-flex items-center gap-1.5 text-cap font-medium text-err shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-err" aria-hidden="true" />
                  Recording
                </span>
              )}
              <span className="text-body font-semibold text-fg truncate" title={captureTitle(head)}>{captureTitle(head)}</span>
            </span>
            <span className="block text-cap text-fg-muted mt-0.5">
              {names.join(' + ')}
              {/* An untitled capture is already named by its start time. */}
              {head.title?.trim() && <>{' · '}{shortWhen(group.startedAtMs)}</>}
              {' · '}<span className="font-mono tabular-nums">{formatDuration(elapsed)}</span>
              {group.lanes.length > 1 && ` · ${group.lanes.join(' + ')}`}
              {lag && <span className="text-warn">{' · '}{lag}</span>}
              {group.interrupted && (
                <span className="text-warn">{' · '}interrupted</span>
              )}
              {!group.hasNotes && !group.live && ' · not organized'}
            </span>
          </span>
        </button>

        <IconButton
          icon={Pencil}
          size="sm"
          label="Rename this capture"
          pressed={editing}
          onClick={() => setEditing(v => !v)}
          className="shrink-0"
        />
      </div>

      {editing && (
        <form
          className="flex gap-2 mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get('title');
            patch.mutate({ id: head.id, patch: { title: String(value ?? '') } });
            setEditing(false);
          }}
        >
          <Input
            name="title"
            defaultValue={head.title ?? ''}
            aria-label="Capture title"
            placeholder="Zoom review"
            className="flex-1 min-w-0"
          />
          <Button type="submit" variant="secondary" className="shrink-0">
            Save
          </Button>
        </form>
      )}

      {open && group.captures.map(row => (
        <div key={row.id} className={group.captures.length > 1 ? 'border-t border-line mt-3' : ''}>
          {group.captures.length > 1 && (
            <p className="text-cap font-semibold text-fg pt-3">
              {resolveDeviceName(row, devices)}
            </p>
          )}
          <CaptureBody row={row} retentionDays={retentionDays} now={now} />
        </div>
      ))}
    </div>
  );
}
