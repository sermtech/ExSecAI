import { Link } from 'react-router-dom';
import { summarizeStrip } from '../lib/dashboard-strip';
import type { SystemStatus, TaskSummary } from '../lib/types';
import { greeting, summarySentence, type HomeConnection, type SectionState } from './home/home-model';
import { ConnectionNotice } from './home/ConnectionNotice';

interface Props {
  /** The page's own title in place of the greeting (the bench); absent = greeting, "Home" on a phone. */
  title?: string;
  status: SystemStatus | undefined;
  tasks: TaskSummary[] | undefined;
  /** The sentence's three facts; null until every source behind them has loaded. */
  summary: {
    needs: number;
    /** Tasks + Ralph loops + workspace threads running now. */
    running: number;
    next: { name: string; at: string } | null;
  } | null;
  /** Where the sentence's sources stand: a skeleton while loading, nothing when one failed. */
  summaryState: SectionState;
  connection: HomeConnection;
  now: Date;
}

const SEP = <span className="text-fg-muted" aria-hidden="true"> &middot; </span>;
/**
 * A link inside the running facts line. On a finger the TAP AREA grows with a
 * transparent `::before` that overflows vertically (ui/touch.ts, ui/AGENTS.md
 * G5), not with `min-h-11` on an inline-flex box: that made the line 88px tall
 * on a phone and split "19" from "completed" (calm test HOME-06).
 */
const FACT_LINK =
  "relative hover:text-fg underline-offset-2 hover:underline coarse:before:absolute coarse:before:content-[''] coarse:before:-inset-y-3.5 coarse:before:-inset-x-1";
const BUDGET_SETTINGS = '/settings?section=budget';

/**
 * The top of the bench (calm redesign, 2026-10-27; Home until 2026-10-28): a greeting, ONE sentence --
 * what needs you, what is running, what is next -- and one line of facts:
 * spend today (with the budget and its bar when one is set), sessions, and the
 * completed / failed totals, each a link to that task list.
 *
 * The sentence needs only the task, automation, thread, loop and schedule data,
 * NOT `/api/status`: on a cold load that request finished last, queued behind
 * the per-workspace thread requests, and held back the page's largest paint
 * (calm test CROSS-16). The facts line is what waits for it.
 *
 * The numbers and their words still come from `lib/dashboard-strip.ts`, which
 * keeps its two facts: the totals are ALL TIME (so they say so), and nothing
 * here claims how long a task has been running.
 */
export default function DashboardStrip({ title: pageTitle, status, tasks, summary, summaryState, connection, now }: Props) {
  const title = (
    <>
      <h1 className="hidden lg:block text-display font-semibold text-fg">{pageTitle ?? greeting(now)}</h1>
      <h1 className="lg:hidden text-heading font-semibold text-fg">{pageTitle ?? 'Home'}</h1>
    </>
  );

  // Never answered: say so, and nothing else -- no skeleton that waits forever.
  if (connection.kind === 'down') {
    return (
      <header className="space-y-3">
        {title}
        <ConnectionNotice connection={connection} />
      </header>
    );
  }

  const line = summary && summaryState === 'ready' ? summarySentence({ ...summary, now }) : null;

  return (
    <header className="space-y-1.5" aria-busy={summaryState === 'loading' || !status}>
      {title}
      {line ? (
        <p className="text-lead text-fg-2">
          <strong className="font-semibold text-fg">{line.lead}</strong> {line.rest}
        </p>
      ) : summaryState === 'loading' && (
        <div className="skeleton h-4 w-full max-w-xl rounded" />
      )}
      {status ? <Facts status={status} tasks={tasks} /> : <div className="skeleton h-3 w-2/3 max-w-sm rounded" />}
      <ConnectionNotice connection={connection} />
    </header>
  );
}

function Facts({ status, tasks }: { status: SystemStatus; tasks: TaskSummary[] | undefined }) {
  const s = summarizeStrip(status, tasks ?? []);
  return (
    <>
      <p className="text-cap text-fg-muted">
        <span className={`font-mono tabular-nums ${s.overBudget ? 'text-err' : 'text-fg-2'}`}>
          ${s.spentToday.toFixed(2)}
        </span>
        {s.budgetEnabled
          ? <> of <span className="font-mono tabular-nums">${s.budget.toFixed(2)}</span> spent today</>
          : ' spent today'}
        {SEP}
        <span className="font-mono tabular-nums">{s.sessionCount}</span> {s.sessionCount === 1 ? 'session' : 'sessions'}
        {SEP}
        {s.remainingLabel ?? (
          // A budget that is set but switched off is not "no budget" (calm test
          // CROSS-12): the owner set $5 and turned enforcement off.
          <Link to={BUDGET_SETTINGS} className={FACT_LINK}>
            {s.budget > 0 ? `Budget off ($${s.budget.toFixed(2)} set)` : 'no budget set'}
          </Link>
        )}
        <span className="text-fg-muted max-lg:hidden" aria-hidden="true"> &nbsp;&middot;&nbsp; </span>
        {/* The all-time totals are their own line on a phone: two clean lines. */}
        <span className="max-lg:block">
          <Link to="/tasks?status=Completed" className={FACT_LINK}>
            <span className="font-mono tabular-nums text-fg-2">{s.completed}</span>&nbsp;completed
          </Link>
          {SEP}
          <Link to="/tasks?status=Failed" className={`${FACT_LINK} ${s.hasFailures ? 'text-err' : ''}`}>
            <span className={`font-mono tabular-nums ${s.hasFailures ? 'text-err font-semibold' : 'text-fg-2'}`}>{s.failed}</span>&nbsp;failed
          </Link>
          , all time
        </span>
      </p>
      {s.budgetEnabled && (
        <span
          className="block w-full max-w-sm h-[3px] rounded-full bg-surface-2 overflow-hidden"
          role="meter"
          aria-label="Spent of today's budget"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(s.spentPct)}
        >
          <span
            className="block h-full transition-[width] duration-200"
            style={{ width: `${s.spentPct}%`, background: s.overBudget ? 'var(--status-error)' : 'var(--text-secondary)' }}
          />
        </span>
      )}
    </>
  );
}
