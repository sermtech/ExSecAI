import type { RalphLoop } from '../../lib/types';
import { StatusWord } from '../flow/StatusWord';

/**
 * A goal loop's own tab (calm redesign gap, 2026-10-27). It shows what the loop
 * record already carries -- `goalFile`, `judge`, `stuckThreshold`, `bestScore`,
 * `goalHistory`, `goalDone`, `goalStuck` (server `ralph-loop-service#_enrichGoal`
 * reads them from goal-state.json and the STUCK marker). Nothing is fetched here,
 * so the live-state stream that refreshes the loop record refreshes this too.
 * goal.md itself is edited in the Files tab.
 */
export function GoalTab({ loop }: { loop: RalphLoop }) {
  const history = loop.goalHistory ?? [];
  // The shared status words (BUILD-07): a met goal is Complete like every other
  // success, a goal never run is Not started like every other step.
  const outcome = loop.goalDone ? 'complete' : loop.goalStuck ? 'stuck' : history.length > 0 ? 'idle' : 'pending';

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-line bg-surface-2 p-4">
        <dl className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-x-4 gap-y-2 text-body">
          <dt className="text-fg-muted">Goal file</dt>
          <dd className="min-w-0 truncate font-mono text-cap" title={loop.goalFile || 'goal.md'}>{loop.goalFile || 'goal.md'}</dd>
          <dt className="text-fg-muted">Done when</dt>
          <dd>{loop.judge ? 'An LLM judge agrees the success criteria are met' : 'The agent declares the success criteria met'}</dd>
          <dt className="text-fg-muted">Outcome</dt>
          <dd>
            <StatusWord status={outcome} label={outcome === 'idle' ? 'Not met yet' : undefined} />
          </dd>
          <dt className="text-fg-muted">Best score</dt>
          <dd className="font-mono tabular-nums">{loop.bestScore ?? '--'}</dd>
          <dt className="text-fg-muted">Iterations</dt>
          <dd className="font-mono tabular-nums">{loop.iterationsCompleted ?? history.length} of {loop.maxIterations}</dd>
          <dt className="text-fg-muted">Stuck after</dt>
          <dd><span className="font-mono tabular-nums">{loop.stuckThreshold || 3}</span> iterations without progress</dd>
        </dl>
        <p className="mt-3 text-cap text-fg-muted">The goal and its success criteria live in {loop.goalFile || 'goal.md'}; edit it in the Files tab.</p>
      </div>

      <section aria-label="Goal history" className="rounded-lg border border-line bg-surface-2">
        <h3 className="px-4 pt-3 pb-2 text-body font-semibold text-fg">History</h3>
        {history.length === 0 ? (
          <p className="px-4 pb-4 text-body text-fg-muted">No iterations yet. Each run of the loop adds a row here.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body">
              <thead>
                <tr className="text-left text-cap text-fg-muted border-b border-line">
                  <th className="font-normal px-4 py-2 w-12">#</th>
                  <th className="font-normal px-2 py-2 w-20">Claimed</th>
                  <th className="font-normal px-2 py-2 w-16">Score</th>
                  <th className="font-normal px-2 py-2 w-24">Result</th>
                  <th className="font-normal px-2 py-2">Reason</th>
                </tr>
              </thead>
              <tbody>
                {history.map(h => (
                  <tr key={h.iteration} className="border-b border-line last:border-b-0 align-top">
                    <td className="px-4 py-2 font-mono tabular-nums text-fg-2">{h.iteration}</td>
                    <td className="px-2 py-2 text-fg-2">{h.claimed ? 'Yes' : 'No'}</td>
                    <td className="px-2 py-2 font-mono tabular-nums">{h.score ?? '--'}</td>
                    <td className="px-2 py-2">
                      {h.done
                        ? <StatusWord status="passed" />
                        : <span className="text-cap text-fg-muted">Not passed</span>}
                    </td>
                    <td className="px-2 py-2 text-fg-2 whitespace-pre-wrap break-words">{h.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
