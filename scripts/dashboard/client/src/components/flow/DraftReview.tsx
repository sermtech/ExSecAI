import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';

import { useSaveArming } from '../../hooks/useAutomations';
import type { AutomationDraft, DraftWhen } from '../../lib/api/automations.around';
import { BUTTON, INPUT } from './shared';

/** The slug of the arming task this component creates: `TASKS/Automations/<name>__from-draft.md`. */
const DRAFT_TRIGGER_SLUG = 'from-draft';

/** The arming-task fields a suggestion becomes. `Status: Paused` always; `Approved Plan` is never sent. */
function whenToFields(when: DraftWhen, account: string): Record<string, string> | null {
  if (when.kind === 'schedule') return { Status: 'Paused', Schedule: when.schedule };
  if (when.kind === 'email') {
    return {
      Status: 'Paused',
      Trigger: 'email',
      'Trigger Account': account.trim(),
      'Trigger Match': when.match,
      'Trigger Poll': when.poll,
    };
  }
  return null;
}

function whenSentence(when: DraftWhen): string {
  if (when.kind === 'schedule') return `on a schedule: ${when.schedule}`;
  if (when.kind === 'email') return `when new mail matches "${when.match}" (checked every ${when.poll})`;
  return 'by hand only (no trigger)';
}

/**
 * What a model's draft would DO and how it suggests starting it. Shown before
 * Save so the owner reads the permissions of the candidate, not only its shape.
 *
 * The trigger button creates a PAUSED arming task through the existing
 * `PUT /:name/arming` and needs the draft SAVED first: the task names the saved
 * automation, whose plan the draft has not changed yet. It never arms and never
 * approves; both stay the owner's steps in the When and Plan panels.
 */
export default function DraftReview({ name, draft, saved }: {
  name: string;
  draft: AutomationDraft;
  /** The draft graph is on disk (Save has run). */
  saved: boolean;
}) {
  const save = useSaveArming();
  const [account, setAccount] = useState('');
  const [added, setAdded] = useState(false);
  const uses = draft.effectiveUses ?? null;
  const when = draft.when ?? null;
  const fields = when ? whenToFields(when, account) : null;
  const needsAccount = when?.kind === 'email';
  const canAdd = saved && fields !== null && (!needsAccount || account.trim() !== '') && !save.isPending && !added;

  function add() {
    if (!when || !fields || !canAdd) return;
    save.mutate({ name, slug: DRAFT_TRIGGER_SLUG, fields }, { onSuccess: () => setAdded(true) });
  }

  return (
    <div className="space-y-2 text-micro text-fg-2" aria-label="draft review">
      <div>
        <p className="mb-0.5 flex items-center gap-1 font-semibold text-fg">
          <ShieldCheck className="h-3 w-3" /> What this draft may do
        </p>
        {uses === null ? (
          <p>Not available: the draft has problems, so its permissions could not be worked out.</p>
        ) : uses.length === 0 ? (
          <p>No outward actions (it reads and writes nothing outside itself).</p>
        ) : (
          <ul className="list-disc pl-4 font-mono">
            {uses.map((u) => <li key={u}>{u}</li>)}
          </ul>
        )}
      </div>

      {draft.whenProblem && <p className="text-warn">{draft.whenProblem}</p>}

      {when && (
        <div>
          <p className="mb-0.5 font-semibold text-fg">Suggested start</p>
          <p>{whenSentence(when)}</p>
          {fields !== null && (
            <div className="mt-1 space-y-1">
              {needsAccount && (
                <input
                  aria-label="Gmail account for the trigger"
                  className={INPUT}
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  placeholder="Gmail account to watch (you@gmail.com)"
                  disabled={added}
                />
              )}
              <button type="button" onClick={add} disabled={!canAdd} className={BUTTON}>
                {added ? 'Trigger added (paused)' : 'Add this trigger (paused)'}
              </button>
              {!saved && <p>Save the draft first: the trigger refers to the saved automation.</p>}
              {added && <p>Added as a paused task. Approve the plan and switch it on in the When and Plan tabs.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
