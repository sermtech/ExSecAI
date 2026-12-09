import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Play, Square, X } from 'lucide-react';

import { usePreviewJob, useStartPreview, useStopPreview } from '../../hooks/useAutomations';
import type { AutomationRunSummary, PreviewJob } from '../../lib/types';
import { INPUT, PRIMARY_BUTTON, QUIET_BUTTON, TOUCH_ICON } from './shared';
import { StatusWord } from './StatusWord';
import { TouchCheckbox } from '../ui/TouchCheckbox';

/**
 * "Run up to here" (one node) / "Preview" (the whole automation) -- the ONE
 * way to start a preview from the canvas. Reads are REAL (the automation's own
 * Gmail, Calendar, ...); every write is CAPTURED, so nothing is sent or
 * created. `llm: true` additionally makes real, billed model calls.
 *
 * Shared by two call sites -- `NodeView`'s header (`until` = the node id) and
 * the page toolbar (no `until`) -- both automations only, since a workflow has
 * no preview-job route.
 *
 * `usePreviewJob` is automation-scoped, not run-scoped: the server tracks one
 * job per automation, so a job already running (started here, elsewhere, or
 * by another tab) is the SAME thing this panel shows, and the form is hidden
 * in favour of its progress rather than risking the 409 round trip.
 *
 * The popover is PORTALLED to `document.body` and positioned `fixed` under the
 * button: rendered in place it was clipped by any `overflow-auto` ancestor (the
 * Runs tab's rows showed a sliver of it).
 */
const PANEL_W = 320;

export default function PreviewForm({ automationName, until, label, runs, defaultRunId, onSettled, agentsOption = false, autoOpen = false }: {
  automationName: string;
  /** Run only this node and its upstream. Absent runs the whole graph. */
  until?: string;
  label: string;
  runs: AutomationRunSummary[] | undefined;
  /** Preselected in "Reuse the event from" -- the run currently shown on the canvas. */
  defaultRunId: string | null;
  /** Called once, when a job THIS panel started reaches done or failed. */
  onSettled: (runId: string) => void;
  /**
   * Offer "run agent steps for real". Only the node view of an AGENT step passes
   * it: an agent is a full session that costs money and, at `full` access, acts
   * outside this app with none of a write's capture. OFF by default every time
   * the panel opens, so the previous run's choice is never inherited.
   */
  agentsOption?: boolean;
  /** Mount with the popover already open and prefilled exactly as clicking the button would (canvas hover bar > Run up to here). */
  autoOpen?: boolean;
}) {
  const [open, setOpen] = useState(autoOpen);
  const [account, setAccount] = useState(() => (autoOpen ? runs?.find((r) => r.source === 'live')?.account ?? '' : ''));
  const [payloadRunId, setPayloadRunId] = useState(() => (autoOpen ? defaultRunId ?? 'none' : 'none'));
  const [llm, setLlm] = useState(false);
  const [agents, setAgents] = useState(false);

  const start = useStartPreview();
  const job = usePreviewJob(automationName, open);

  // Only a job THIS instance started is worth watching for completion -- an
  // old finished job already sitting in the cache must not fire `onSettled`
  // the moment the panel happens to open.
  // State, not a ref: `settledRunId` below is read during render.
  const [watchedRunId, setWatchedRunId] = useState<string | null>(null);
  const notified = useRef<string | null>(null);

  // The finished job THIS panel started, or null. Once it settles the run is the
  // selected one, and the popover -- which hangs under the toolbar -- would sit on
  // the inspector's Open / Save buttons, so it is hidden (derived, not a setState
  // in an effect) until the button is pressed again, which shows the job's status.
  const settledRunId = job.data && job.data.runId === watchedRunId
    && (job.data.state === 'done' || job.data.state === 'failed' || job.data.state === 'stopped') ? job.data.runId : null;
  const [reopenedFor, setReopenedFor] = useState<string | null>(null);
  const visible = open && !(settledRunId !== null && reopenedFor !== settledRunId);

  // Fixed position under the button, right-aligned to it and kept inside the viewport.
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const place = useCallback(() => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(8, Math.min(r.right - PANEL_W, window.innerWidth - PANEL_W - 8));
    const top = r.bottom + 4;
    setPos({ left, top, maxHeight: Math.max(160, window.innerHeight - top - 8) });
  }, []);
  // Measured when the button mounts already open (autoOpen) and again on every open (openPanel); this effect only keeps it in place.
  const anchor = useCallback((el: HTMLButtonElement | null) => {
    buttonRef.current = el;
    if (el && autoOpen) place();
  }, [autoOpen, place]);
  useEffect(() => {
    if (!visible) return;
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [visible, place]);

  useEffect(() => {
    if (settledRunId === null || notified.current === settledRunId) return;
    notified.current = settledRunId;
    onSettled(settledRunId);
  }, [settledRunId, onSettled]);

  function openPanel() {
    const newestLive = runs?.find((r) => r.source === 'live');
    setAccount(newestLive?.account ?? '');
    setPayloadRunId(defaultRunId ?? 'none');
    setLlm(false);
    setAgents(false);
    start.reset();
    setReopenedFor(settledRunId);
    place();
    setOpen(true);
  }

  function submit() {
    setWatchedRunId(null);
    start.mutate(
      {
        name: automationName,
        ...(until ? { until } : {}),
        ...(account.trim() ? { account: account.trim() } : {}),
        ...(payloadRunId !== 'none' ? { payloadRunId } : {}),
        llm,
        ...(agentsOption && agents ? { agents: true } : {}),
      },
      {
        onSuccess: (res) => {
          setWatchedRunId(res.runId);
          void job.refetch();
        },
      },
    );
  }

  const running = job.data?.state === 'running';
  const error = start.error instanceof Error ? start.error.message : null;

  return (
    <div className="relative">
      <button
        ref={anchor}
        type="button"
        onClick={() => (visible ? setOpen(false) : openPanel())}
        title="Run this against real reads; every write is captured, nothing is sent or created"
        className={QUIET_BUTTON}
      >
        <Play className="h-3 w-3" /> {label}
      </button>

      {visible && pos && createPortal(
        <div
          role="dialog"
          aria-label={label}
          style={{ position: 'fixed', left: pos.left, top: pos.top, width: PANEL_W, maxHeight: pos.maxHeight, zIndex: 60 }}
          className="overflow-y-auto rounded-md border border-line bg-bg p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-mini font-semibold text-fg">{label}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="close"
              className={`rounded-md p-0.5 text-fg-muted hover:text-fg ${TOUCH_ICON}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p className="mb-3 flex items-start gap-1.5 rounded-md border border-warn/30 bg-warn/10 p-2 text-micro leading-snug text-warn">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            Reads are REAL (e.g. your Gmail). Every write is captured -- nothing is sent or created.
          </p>

          {running ? (
            <JobStatus job={job.data as PreviewJob} automationName={automationName} />
          ) : (
            <div className="space-y-2">
              <label className="block text-mini text-fg-muted">
                Account
                <input
                  className={`${INPUT} mt-0.5`}
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  placeholder="name@example.com"
                />
              </label>

              <label className="block text-mini text-fg-muted">
                Reuse the event from
                <select
                  aria-label="reuse the event from"
                  className={`${INPUT} mt-0.5`}
                  value={payloadRunId}
                  onChange={(e) => setPayloadRunId(e.target.value)}
                >
                  <option value="none">no event</option>
                  {runs?.map((r) => (
                    <option key={r.runId} value={r.runId}>
                      {r.source === 'preview' ? 'PREVIEW' : 'LIVE'} {(r.startedAt ?? r.updatedAt).replace('T', ' ').slice(0, 16)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-mini text-fg-2">
                <TouchCheckbox checked={llm} onChange={setLlm} />
                Real model calls (costs money)
              </label>

              {agentsOption && (
                <label className="flex items-start gap-1.5 text-mini text-fg-2">
                  <TouchCheckbox checked={agents} onChange={setAgents} />
                  <span>
                    Run this agent for real (costs money; a full-access agent acts outside the app, and that is NOT captured)
                  </span>
                </label>
              )}

              {error && (
                <p className="rounded-md border border-err/30 bg-err/10 p-2 text-micro text-err">
                  {error}
                </p>
              )}

              <button
                type="button"
                onClick={submit}
                disabled={start.isPending}
                className={`${PRIMARY_BUTTON} w-full justify-center`}
              >
                {start.isPending ? 'Starting...' : 'Start'}
              </button>

              {/* Only the job THIS panel started: an earlier job's result sitting in the cache is not this form's. */}
              {job.data && job.data.state !== 'running' && job.data.runId === watchedRunId && (
                <JobStatus job={job.data} automationName={automationName} />
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * Stop the running preview of one automation. Shared by the progress panel and
 * the follow banner, so there is one button and one route call. Only a PREVIEW can
 * be stopped from here: a live run belongs to the scheduler.
 */
export function StopPreviewButton({ automationName }: { automationName: string }) {
  const stop = useStopPreview();
  return (
    <button
      type="button"
      onClick={() => stop.mutate({ name: automationName })}
      disabled={stop.isPending}
      title="Kill the running preview. Nothing it captured is sent; the run is kept as recorded so far."
      className="inline-flex items-center gap-1 rounded-md border border-err/40 px-2 py-0.5 text-mini text-err hover:bg-err/10 disabled:opacity-40"
    >
      <Square className="h-3 w-3" /> {stop.isPending ? 'Stopping...' : 'Stop'}
    </button>
  );
}

function JobStatus({ job, automationName }: { job: PreviewJob; automationName: string }) {
  const log = (job.logTail ?? '').trim();
  return (
    <div className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-mini">
        {/* The build area's one vocabulary (`status-word.ts`): a finished job reads "Complete". */}
        <StatusWord status={job.state} />
        <span className="font-mono text-micro text-fg-muted">{job.runId}</span>
      </p>
      {job.state === 'running' && <StopPreviewButton automationName={automationName} />}
      {log && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-bg p-2 text-micro text-fg-2">
          {log}
        </pre>
      )}
    </div>
  );
}
