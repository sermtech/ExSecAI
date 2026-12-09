import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, CircleDashed, CircleSlash, ListChecks, Loader2, type LucideIcon } from 'lucide-react';
import { TOUCH_HIT } from '../touch';
import MarkdownView from '../../markdown/MarkdownView';
import { useSSESnapshot } from '../../../hooks/useSSESnapshot';
import { useInvokeCapability } from '../../../hooks/useCapabilityCards';
import { capabilityJobTopic } from '../../../lib/stream-topics';
import { formatDurationSec } from '../../../lib/format';
import type { CardRef } from '../../../lib/agent-activity-types';
import type { JobControl, JobSnapshot, JobStatus } from '../../../lib/types';
import CapabilityCard from './CapabilityCard';

// Status is an icon + a word in a status colour (calm redesign), never a
// coloured pill. A running job's icon spins: it is the one live thing on it.
const STATUS_STYLE: Record<JobStatus, { label: string; tone: string; icon: LucideIcon }> = {
  submitted: { label: 'Submitted', tone: 'text-info', icon: CircleDashed },
  working: { label: 'Working', tone: 'text-info', icon: Loader2 },
  input_required: { label: 'Needs input', tone: 'text-warn', icon: AlertCircle },
  completed: { label: 'Completed', tone: 'text-ok', icon: CheckCircle2 },
  failed: { label: 'Failed', tone: 'text-err', icon: AlertCircle },
  canceled: { label: 'Canceled', tone: 'text-fg-muted', icon: CircleSlash },
};

const CARD = 'mt-3 rounded-lg border border-line-strong bg-surface-2 px-3.5 py-3 text-body';

const TERMINAL: readonly JobStatus[] = ['completed', 'failed', 'canceled'];

/** Seconds from start to end, or to now while the job runs (ticking once a second). */
function Elapsed({ startedAt, endedAt }: { startedAt?: string; endedAt?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt || endedAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt, endedAt]);
  if (!startedAt) return null;
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return (
    <span className="font-mono text-mini tabular-nums" data-testid="job-elapsed">
      {formatDurationSec(Math.max(0, Math.floor((end - start) / 1000)))}
    </span>
  );
}

/** Newest at the bottom, capped in height, kept scrolled to the newest line. */
function Feed({ feed }: { feed: JobSnapshot['feed'] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [feed]);
  if (feed.length === 0) return null;
  return (
    <div ref={ref} data-testid="job-feed" className="mt-1.5 max-h-48 overflow-y-auto space-y-1 text-cap">
      {feed.map((entry, i) => (
        <div key={`${entry.ts ?? ''}-${i}`} className="whitespace-pre-wrap break-words text-fg-2">
          {entry.who && <span className="font-medium text-fg">{entry.who}: </span>}
          {entry.text}
        </div>
      ))}
    </div>
  );
}

/**
 * The live card of a running capability job
 * (docs/plans/2026-09-28-chat-capabilities.md 6.6-6.7). Its data is the ONE hub
 * topic `capability-job:<capability>/<jobId>` on the app's shared stream
 * connection -- never an EventSource of its own. A control invokes the
 * capability's action with `{ id: jobId }`; a `spend` control is never run
 * here: the server answers it with a confirm card, which renders below.
 */
export default function JobCard({ capability, jobId, title }: {
  capability: string;
  jobId: string;
  title: string;
}) {
  const { data: snapshot } = useSSESnapshot<JobSnapshot>(capabilityJobTopic(capability, jobId));
  const invoke = useInvokeCapability();
  const [followUp, setFollowUp] = useState<CardRef | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const runControl = (control: JobControl) => {
    setNote(null);
    invoke.mutate({ capability, action: control.action, params: { id: jobId } }, {
      onSuccess: (res) => {
        // A confirm card (a spend control) must be tapped before anything runs;
        // a job card for this same job adds nothing to the one already shown.
        if (res.card && res.card.kind !== 'job') setFollowUp(res.card);
        setNote(res.text);
      },
    });
  };

  if (!snapshot) {
    return (
      <div className={CARD} data-testid="job-card">
        <div className="font-medium text-fg">{title}</div>
        <div className="flex items-center gap-1.5 text-cap text-fg-muted">
          <Loader2 className="w-3 h-3 animate-spin" /> Waiting for the job's first update...
        </div>
      </div>
    );
  }

  const status = STATUS_STYLE[snapshot.status];
  const { progress } = snapshot;
  const running = !TERMINAL.includes(snapshot.status);

  return (
    <div className={CARD} data-testid="job-card">
      <div className="flex items-center gap-3">
        <ListChecks className="w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="font-medium text-fg truncate min-w-0">{snapshot.title || title}</span>
        <span data-testid="job-status" className={`ml-auto shrink-0 inline-flex items-center gap-1.5 text-cap font-medium ${status.tone}`}>
          <status.icon className={`w-3.5 h-3.5 ${running && snapshot.status === 'working' ? 'animate-spin' : ''}`} aria-hidden="true" />
          {status.label}
          <Elapsed startedAt={snapshot.startedAt} endedAt={snapshot.endedAt} />
        </span>
        <Link
          to={snapshot.page}
          className={`${TOUCH_HIT} shrink-0 inline-flex items-center justify-center px-2.5 py-1 rounded-md text-cap font-medium text-fg hover:bg-surface`}
        >
          Open
        </Link>
      </div>
      {progress && (
        <div className="mt-1 text-cap text-fg-2" data-testid="job-progress">
          {progress.label ? `${progress.label}: ` : ''}
          {progress.done}{progress.total !== undefined ? ` / ${progress.total}` : ''}
        </div>
      )}
      <Feed feed={snapshot.feed} />
      {snapshot.result && (
        <div className="mt-2 pt-2 border-t border-line" data-testid="job-result">
          <MarkdownView>{snapshot.result.text}</MarkdownView>
        </div>
      )}
      {snapshot.controls.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {snapshot.controls.map((control) => (
            <button
              key={control.action}
              type="button"
              disabled={invoke.isPending}
              onClick={() => runControl(control)}
              className={`${TOUCH_HIT} px-2.5 py-1 rounded-md text-cap border border-line text-fg-2 hover:bg-surface hover:text-fg disabled:opacity-50`}
            >
              {control.label}
            </button>
          ))}
        </div>
      )}
      {invoke.error && (
        <div className="mt-1 text-cap text-err">{invoke.error.message}</div>
      )}
      {note && !invoke.error && <div className="mt-1 text-cap text-fg-muted">{note}</div>}
      {followUp && <CapabilityCard card={followUp} />}
    </div>
  );
}
