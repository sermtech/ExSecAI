import { useContext, useEffect, useState } from 'react';

import { useResolvePreview } from '../../hooks/useResolvePreview';
import type { ResolveAnswer, ResolveErrorKind, ResolveRef } from '../../lib/api/automations.around';
import { useReferenceHighlight } from '../../lib/reference-highlight';
import type { AutomationRun } from '../../lib/types';
import { ResolveScopeContext, type ResolveScope } from './resolve-scope';

/** Longer values are cut to this many characters until "show" is pressed. */
const SHORT = 160;

const LINE = 'mt-0.5 min-w-0 max-w-full [overflow-wrap:anywhere] text-micro leading-snug text-fg-muted';
const TOGGLE = 'ml-1 underline hover:text-fg';

/** The resolver's message already names the reference, the failing segment and the keys that exist; this only says whose fault it is. */
const ERROR_LEAD: Record<ResolveErrorKind, string> = {
  template: 'Your text has a mistake',
  'no-data': 'No data in this run',
  unavailable: 'Not recorded in this run',
};

function requestFailure(message: string, status: number | null): string {
  if (status === 422) return 'This run recorded no values (it predates value recording), so nothing can be shown.';
  if (status === 404) return 'That run or node was not found. Pick another run.';
  return `Could not check this text: ${message}`;
}

function Value({ rendered }: { rendered: string }) {
  const [full, setFull] = useState(false);
  const long = rendered.length > SHORT;
  return (
    <>
      <span className="whitespace-pre-wrap break-words font-mono text-fg-2">
        {long && !full ? `${rendered.slice(0, SHORT)}...` : rendered}
      </span>
      {long && (
        <button type="button" className={TOGGLE} onClick={() => setFull((f) => !f)}>
          {full ? 'hide' : `show all ${rendered.length}`}
        </button>
      )}
    </>
  );
}

/**
 * One reference the text names. Hover or focus lights its source node on the
 * canvas (`lib/reference-highlight.ts`); leave, blur or unmount puts it out, so a
 * chip that disappears while hovered cannot leave the canvas dimmed.
 */
function RefChip({ refItem }: { refItem: ResolveRef & { from: string } }) {
  const { highlight, clear } = useReferenceHighlight();
  useEffect(() => clear, [clear]);
  return (
    <button
      type="button"
      aria-label={`highlight ${refItem.from} on the canvas: ${refItem.expr}`}
      className="rounded border border-line px-1 font-mono hover:border-line-strong hover:text-fg"
      onMouseEnter={() => highlight([refItem.from])}
      onMouseLeave={clear}
      onFocus={() => highlight([refItem.from])}
      onBlur={clear}
    >
      {refItem.expr}
    </button>
  );
}

function RefList({ refs }: { refs: ResolveRef[] }) {
  const sourced = refs.filter((r): r is ResolveRef & { from: string } => r.from !== null);
  if (sourced.length === 0) return null;
  return (
    <span className="ml-1 inline-flex flex-wrap items-center gap-1" data-testid="resolves-refs">
      uses: {sourced.map((r) => <RefChip key={r.expr} refItem={r} />)}
    </span>
  );
}

function Answer({ answer, startedAt }: { answer: ResolveAnswer; startedAt: string | null }) {
  const from = answer.source === 'preview' ? 'from preview' : `from live run${startedAt ? ` ${startedAt}` : ''}`;
  const badge = <span className="ml-1 rounded border border-line px-1">{from}</span>;
  if (!answer.ok) {
    return (
      <span className="text-warn">
        {ERROR_LEAD[answer.error.kind]}: {answer.error.message}{badge}
        <RefList refs={answer.refs} />
      </span>
    );
  }
  return (
    <>
      resolves to: <Value rendered={answer.rendered} />
      {answer.approximate && (
        <span className="ml-1 text-warn" title={answer.cut}>
          approximate{answer.cut ? ` (${answer.cut})` : ''}
        </span>
      )}
      {badge}
      <RefList refs={answer.refs} />
    </>
  );
}

function ResolvedLine({ text, scope, run }: { text: string; scope: ResolveScope; run: AutomationRun }) {
  const state = useResolvePreview(
    scope.automation,
    { runId: run.runId, nodeId: scope.nodeId, text, graph: scope.graph },
    true,
  );
  const startedAt = run.record.startedAt;
  if (state.phase === 'idle') return null;
  if (state.phase === 'failed') return <p className={LINE} role="status">{requestFailure(state.message, state.status)}</p>;
  const answer = state.phase === 'done' ? state.answer : state.previous;
  return (
    <p className={`${LINE}${state.phase === 'loading' ? ' opacity-60' : ''}`} role="status" aria-live="polite" data-testid="resolves-to">
      {answer ? <Answer answer={answer} startedAt={startedAt} /> : 'checking...'}
    </p>
  );
}

/**
 * The muted "resolves to" line under a template box, for the run the page has
 * selected. Shows nothing for text with no `{{ }}` (it resolves to itself), never
 * blocks typing or Save, and asks the server -- the client has no second resolver.
 */
export default function ResolvedPreview({ text }: { text: string }) {
  const scope = useContext(ResolveScopeContext);
  if (!scope || !text.includes('{{')) return null;
  if (!scope.run) return <p className={LINE} data-testid="resolves-to">Pick a run to see values here.</p>;
  if (scope.run.outputs === null) {
    return <p className={LINE} data-testid="resolves-to">This run recorded no values (it predates value recording), so nothing can be shown.</p>;
  }
  return <ResolvedLine text={text} scope={scope} run={scope.run} />;
}
