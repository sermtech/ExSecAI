import { useState } from 'react';
import { RefreshCw } from 'lucide-react';

import { APPROVAL_WORD } from './approval-word';
import { ErrorNote, Loading, Note, Warning } from './PanelParts';
import { planSummary } from './plan-summary';
import { BUTTON, PRIMARY_BUTTON } from './shared';
import { StatusWord } from './StatusWord';
import { useApprovePlan, useArming, useAutomationPlan } from '../../hooks/useAutomations';
import { approvalState } from '../../lib/arming';
import type { PlanPlaceholder } from '../../lib/types';

/**
 * THE PLAN -- what this automation may do, and who approved which version.
 *
 * The text is the server's own printout of `plan-automation.js` and is shown
 * as it is: reads, WRITES, sends, agents with full access -- full width, never
 * wrapped mid-word (it scrolls sideways instead; BUILD-21). Above it, a one-line
 * count of each verb (`plan-summary.ts`); that only COUNTS the printer's own lines,
 * so it cannot soften or omit one, and the text stays the record.
 *
 * Approval is recorded per ARMING TASK (`Approved Plan: <hash>`), because two
 * tasks pointing at one automation are two decisions. Approving asks first, and
 * the question names the task and repeats the declared actions, since the
 * click is the moment a change to the graph becomes allowed to act.
 */

/** A node the way the canvas names it: its label, with the id in brackets only when they differ. */
const nodeName = (p: PlanPlaceholder) => (p.label === p.node ? p.node : `${p.label} [${p.node}]`);

const shortHash = (h: string) => h.slice(0, 8);

export default function PlanPanel({ name }: { name: string }) {
  const plan = useAutomationPlan(name);
  const arming = useArming(name);
  const approve = useApprovePlan();
  const [confirming, setConfirming] = useState<string | null>(null);

  if (plan.isLoading || arming.isLoading) return <Loading what="the plan" />;
  const error = plan.error ?? arming.error;
  if (error) return <div className="p-3"><ErrorNote error={error} what="Could not read the plan" /></div>;
  if (!plan.data || !arming.data) return null;

  const { text, hash, uses, placeholders } = plan.data;
  const { tasks, planHash } = arming.data;
  // Approving records what the SERVER computes at that moment. If the plan on screen is not the plan the
  // server would record, the click would approve text nobody read.
  const drifted = hash !== planHash;
  const summary = planSummary(text);

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <h3 className="text-cap font-semibold text-fg">Plan</h3>
        <span title={hash} className="rounded-[5px] border border-line px-1.5 py-px font-mono text-micro text-fg-2">{shortHash(hash)}</span>
        <button
          type="button"
          onClick={() => { void plan.refetch(); void arming.refetch(); }}
          aria-label="reload the plan"
          className={`${BUTTON} ml-auto`}
        >
          <RefreshCw className={`h-3 w-3 ${plan.isFetching ? 'animate-spin' : ''}`} />Reload
        </button>
      </div>

      {placeholders.length > 0 && (
        <section aria-label="not ready" className="space-y-1 rounded-lg border border-warn bg-warn/10 p-3">
          <h3 className="text-cap font-semibold text-warn">Not ready: fill these in before arming</h3>
          <p className="text-mini text-fg">
            {placeholders.length === 1 ? 'This setting still holds' : 'These settings still hold'} a CHANGE-ME placeholder.
            You can still approve; a step that guards against its placeholder refuses to run until it is replaced.
          </p>
          <ul className="space-y-0.5 text-mini text-fg">
            {placeholders.map((p) => (
              <li key={`${p.node}:${p.setting}`}>
                <span className="font-semibold">{nodeName(p)}</span>{' '}
                <span className="font-mono">{p.setting}</span> = <span className="font-mono">{JSON.stringify(p.value)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {summary && (
        <p aria-label="plan summary" className="text-cap text-fg-2">
          {summary.nothing && summary.counts.length === 0
            ? 'It does nothing outside this app.'
            : summary.counts.map((c, i) => (
              <span key={c.verb}>
                {i > 0 && ', '}
                <span className={`font-mono tabular-nums ${c.loud ? 'font-semibold text-fg' : ''}`}>{c.count}</span>{' '}
                <span className={c.loud ? 'font-semibold text-fg' : undefined}>{c.label}</span>
              </span>
            ))}
          {!(summary.nothing && summary.counts.length === 0) && ' outside this app. Every line is below.'}
        </p>
      )}

      {/* NO WRAP: the printer aligns columns, and wrapping split them mid-word. */}
      <pre aria-label="plan text" className="overflow-x-auto whitespace-pre rounded-md border border-line bg-surface-2 p-3 font-mono text-mini text-fg">
        {text}
      </pre>

      {drifted && (
        <Warning>
          The plan changed while this page was open (this text is {shortHash(hash)}, the current plan is {shortHash(planHash)}).
          Reload it before approving, so what you approve is what you read.
        </Warning>
      )}

      <h3 className="pt-1 text-cap font-semibold text-fg">Approval</h3>
      {tasks.length === 0 ? (
        <Note>Approval is recorded on a trigger, and none exists yet. Add one in the When tab.</Note>
      ) : (
        tasks.map((t) => {
          const state = approvalState(t.fields['Approved Plan'], planHash);
          const s = APPROVAL_WORD[state];
          return (
            <section key={t.task} aria-label={`approval ${t.task}`} className="rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-mini text-fg" title={t.task}>{t.task}</span>
                <StatusWord status={s.status} label={s.label} title={s.title} />
                {/* SECONDARY: one Approve per task would put several accent fills on one screen
                    (house rule C1). The confirm step below carries the one primary. */}
                {state !== 'approved' && confirming !== t.task && (
                  <button type="button" disabled={drifted} onClick={() => { approve.reset(); setConfirming(t.task); }} className={BUTTON}>
                    Approve
                  </button>
                )}
              </div>

              {state === 'never' && (
                <p className="mt-1 text-micro text-fg-2">
                  Approval has been required since 2026-09-28: a task only runs an automation whose plan it has approved.
                  This one has no approval, which is what a task made before that date looks like. Approve it to let it run again.
                </p>
              )}

              {confirming === t.task && (
                <div role="alertdialog" aria-label={`confirm approval for ${t.task}`} className="mt-3 space-y-2 rounded-md border border-warn/40 bg-warn/5 p-3">
                  <p className="text-mini text-fg">
                    Approve plan <span className="font-mono">{shortHash(hash)}</span> for <span className="font-mono">{t.task}</span>?
                    From then on that task may do everything the plan above lists, including every write and send.
                  </p>
                  <p className="text-micro text-fg-2">
                    Declared actions: {uses.length === 0 ? 'none (it reaches nothing outside the app)' : <span className="font-mono">{uses.join(', ')}</span>}
                  </p>
                  {placeholders.length > 0 && (
                    <p className="text-mini font-semibold text-warn">
                      The plan still holds {placeholders.length} {placeholders.length === 1 ? 'placeholder' : 'placeholders'}:{' '}
                      {placeholders.map((p) => `${nodeName(p)} ${p.setting}`).join('; ')}.
                    </p>
                  )}
                  {approve.error && <ErrorNote error={approve.error} />}
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setConfirming(null)} className={BUTTON}>Cancel</button>
                    <button
                      type="button"
                      disabled={approve.isPending}
                      onClick={() => approve.mutate({ name, task: t.task }, { onSuccess: () => setConfirming(null) })}
                      className={PRIMARY_BUTTON}
                    >
                      {approve.isPending ? 'Approving...' : `Approve for ${t.task}`}
                    </button>
                  </div>
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
