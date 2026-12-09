import { useCallback, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Eye, RefreshCw } from 'lucide-react';

import { ErrorNote, Loading, Note } from './PanelParts';
import PreviewForm from './PreviewForm';
import { StatusPill } from './RunStatusPill';
import { StatusWord } from './StatusWord';
import { BUTTON } from './shared';
import { useAutomationRun, useAutomationRuns, useRunFiles, useRunFileText } from '../../hooks/useAutomations';
import { runFileUrl } from '../../lib/api/automations.around';
import { executionOrder } from '../../lib/flow-run';
import { classifyRunFile, MAX_INLINE_BYTES } from '../../lib/run-files';
import { runDuration } from '../../lib/run-duration';
import type { AutomationRunSummary, RunFileEntry } from '../../lib/types';

/**
 * RUNS -- the automation's history and what each run produced.
 *
 * Rows come from the runs endpoint (`INDEX.md` for runs in the automation's own
 * folder, newest first). A run recorded in the old task `_output` location is
 * LABELLED legacy rather than hidden: it happened, but its files may not be where
 * a folder run's are, and saying so beats an empty file list that reads as "it
 * produced nothing".
 *
 * A PREVIEW is labelled too -- its reads were real and its writes captured, so it
 * never reads as something the automation did.
 *
 * Each row also acts like an n8n execution: "Show on canvas" makes it the run the
 * canvas overlay and the resolves-to lines read (the page's own selection, passed
 * in as `onShowOnCanvas`), and "Preview again with this event" opens the ordinary
 * preview form with "Reuse the event from" already set to it. Model calls stay OFF
 * there, as everywhere: the form resets them every time it opens.
 */

/**
 * The cost a node's recorded OUTPUT carries (`costUsd`, which an agent step
 * returns), or null. The run record itself holds no cost, so nothing is summed or
 * estimated: a node whose output has no number shows none.
 */
function recordedCost(output: unknown): string | null {
  const v = typeof output === 'object' && output !== null ? (output as Record<string, unknown>)['costUsd'] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(4) : null;
}

const when = (r: AutomationRunSummary) => (r.startedAt ?? r.updatedAt).replace('T', ' ').slice(0, 16);

export default function RunsPanel({ name, onShowOnCanvas }: {
  name: string;
  /** Select this run as the page's canvas run (and go to the canvas). Absent hides the action. */
  onShowOnCanvas?: (runId: string) => void;
}) {
  const runs = useAutomationRuns(name);
  const [openId, setOpenId] = useState<string | null>(null);
  // A preview started from a row lands on the canvas when it settles, like one started from the toolbar.
  const settled = useCallback((runId: string) => onShowOnCanvas?.(runId), [onShowOnCanvas]);

  if (runs.isLoading) return <Loading what="runs" />;
  if (runs.error) return <div className="p-3"><ErrorNote error={runs.error} what="Could not read the runs" /></div>;
  const rows = runs.data ?? [];

  return (
    <div className="mx-auto max-w-4xl space-y-3 overflow-auto p-4">
      <div className="flex items-center gap-2">
        <h3 className="text-cap font-semibold text-fg">Runs</h3>
        <button type="button" onClick={() => void runs.refetch()} aria-label="refresh runs list" className={`${BUTTON} ml-auto`}>
          <RefreshCw className={`h-3 w-3 ${runs.isFetching ? 'animate-spin' : ''}`} />Refresh
        </button>
      </div>

      {rows.length === 0 ? (
        <Note>No run has been recorded yet. Preview it from the canvas, or let a trigger fire it.</Note>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.runId} data-testid={`run-row-${r.runId}`}>
              <button
                type="button"
                onClick={() => setOpenId(openId === r.runId ? null : r.runId)}
                aria-expanded={openId === r.runId}
                aria-label={`run ${r.runId}`}
                className={`relative flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-left text-mini before:absolute before:-inset-px before:content-[''] coarse:min-h-11 ${
                  openId === r.runId ? 'border-line-strong bg-surface-2' : 'border-line hover:bg-surface-2'
                }`}
              >
                {openId === r.runId
                  ? <ChevronDown data-testid="run-chevron" data-open="true" className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
                  : <ChevronRight data-testid="run-chevron" data-open="false" className="h-3.5 w-3.5 shrink-0 text-fg-muted" />}
                <span className={`font-semibold ${r.source === 'preview' ? 'text-warn' : 'text-fg'}`}>
                  {r.source === 'preview' ? 'PREVIEW' : 'LIVE'}
                </span>
                {r.legacy && (
                  <span title="Recorded before the one-folder layout of 2026-09-28, when a run's files lived under the firing task's own _output folder instead of this automation's runs folder" className="rounded-[5px] border border-line px-1.5 py-px text-micro text-fg-muted">
                    legacy
                  </span>
                )}
                <span className="font-mono text-fg-2">{when(r)}</span>
                <StatusWord status={r.status} />
                {runDuration(r.startedAt, r.endedAt) && (
                  <span title="From the run's start to its recorded end" className="font-mono text-fg-muted">{runDuration(r.startedAt, r.endedAt)}</span>
                )}
                {r.task && <span className="font-mono text-fg-muted">{r.task}</span>}
                {r.summary && <span className="min-w-0 flex-1 truncate text-fg-muted">{r.summary}</span>}
              </button>
              <div className="mt-1 flex flex-wrap items-center gap-2 pl-3">
                {onShowOnCanvas && (
                  <button
                    type="button"
                    onClick={() => onShowOnCanvas(r.runId)}
                    aria-label={`show run ${r.runId} on the canvas`}
                    title="Make this the run the canvas and the resolves-to lines show"
                    className={BUTTON}
                  >
                    <Eye className="h-3 w-3" />Show on canvas
                  </button>
                )}
                <PreviewForm
                  automationName={name}
                  label="Preview again with this event"
                  runs={rows}
                  defaultRunId={r.runId}
                  onSettled={settled}
                />
              </div>
              {openId === r.runId && <RunDetail name={name} run={r} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunDetail({ name, run }: { name: string; run: AutomationRunSummary }) {
  const detail = useAutomationRun(name, run.runId);
  const files = useRunFiles(name, run.runId);

  return (
    <div className="mt-1.5 space-y-3 rounded-md border border-line p-3">
      <section>
        <h4 className="mb-1.5 text-cap font-semibold text-fg">Nodes</h4>
        {detail.isLoading ? <Loading what="the run" /> : detail.error ? <ErrorNote error={detail.error} what="Could not read the run" /> : detail.data ? (
          <ul className="space-y-1">
            {/* Top-level keys only: a nested key belongs to a subgraph the canvas draws as one card. */}
            {executionOrder(detail.data).filter(([id]) => !id.includes('/')).map(([id, rec]) => (
              <li key={id} className="flex items-center gap-2 text-mini">
                <StatusPill status={rec.status} />
                <span className="font-mono text-fg">{id}</span>
                {recordedCost(detail.data?.outputs?.nodes[id]?.output) !== null && (
                  <span title="Cost this node's output recorded" className="font-mono text-micro text-fg-2">
                    ${recordedCost(detail.data?.outputs?.nodes[id]?.output)}
                  </span>
                )}
                {rec.completedAt && <span className="font-mono text-micro text-fg-muted">{rec.completedAt.replace('T', ' ').slice(0, 19)}</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section>
        <h4 className="mb-1.5 text-cap font-semibold text-fg">Files</h4>
        {run.legacy && (
          <div className="mb-2"><Note>This run predates the automation's own folder layout, so it may have no listed files even though it wrote some.</Note></div>
        )}
        {files.isLoading ? <Loading what="files" /> : files.error ? <ErrorNote error={files.error} what="Could not list the files" /> : files.data && files.data.length === 0 ? (
          <p className="text-mini text-fg-muted">This run produced no files.</p>
        ) : (
          <ul className="space-y-1.5">
            {files.data?.map((f) => <RunFile key={f.path} name={name} runId={run.runId} file={f} />)}
          </ul>
        )}
      </section>
    </div>
  );
}

function RunFile({ name, runId, file }: { name: string; runId: string; file: RunFileEntry }) {
  const action = classifyRunFile(file.path, file.size);
  const [shown, setShown] = useState(false);
  const url = runFileUrl(name, runId, file.path);

  return (
    <li className="text-mini">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-fg" title={file.path}>{file.path}</span>
        <span className="font-mono text-micro text-fg-muted">{file.size} B</span>
        {action === 'inline' && (
          <button type="button" onClick={() => setShown(!shown)} className={BUTTON} aria-label={`${shown ? 'hide' : 'show'} ${file.path}`}>
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
        {action !== 'inline' && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={BUTTON}
            aria-label={`open ${file.path} in a new tab`}
          >
            <ExternalLink className="h-3 w-3" />{action === 'html' ? 'Open page' : 'Open raw'}
          </a>
        )}
      </div>
      {action === 'too-large' && (
        <p className="mt-1 text-micro text-fg-muted">Larger than {MAX_INLINE_BYTES / 1024} KB, so it is not shown here.</p>
      )}
      {shown && <InlineFile name={name} runId={runId} path={file.path} />}
    </li>
  );
}

function InlineFile({ name, runId, path }: { name: string; runId: string; path: string }) {
  const text = useRunFileText(name, runId, path);
  if (text.isLoading) return <Loading what="the file" />;
  if (text.error) return <div className="mt-1"><ErrorNote error={text.error} what="Could not read the file" /></div>;
  return (
    <pre aria-label={`contents of ${path}`} className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-surface-2 p-2 font-mono text-mini text-fg">
      {text.data}
    </pre>
  );
}
