import { useState } from 'react';
import { AlertTriangle, Pencil, Plus } from 'lucide-react';

import { APPROVAL_WORD, armingWord } from './approval-word';
import { ErrorNote, Loading, Note, Warning } from './PanelParts';
import ScheduleEditor from './ScheduleEditor';
import { StatusWord } from './StatusWord';
import { BUTTON, INPUT, PRIMARY_BUTTON, PROSE_INPUT } from './shared';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { useArming, useAutomationPlan, useSaveArming } from '../../hooks/useAutomations';
import { useGoogleAccounts } from '../../hooks/useGoogleAccounts';
import {
  SLUG_PATTERN, approvalState, defaultSlug, fieldsFromForm, formFromTask, generateToken, hookUrl, newForm, whenProblems,
  type PollUnit, type WhenForm,
} from '../../lib/arming';
import { describeSchedule } from '../../lib/schedule-builder';
import type { ArmingTask, PlanPlaceholder } from '../../lib/types';

/**
 * WHEN IT RUNS -- the tasks that arm one automation.
 *
 * An automation fires from a task (`Type: automation`, `Automation: <name>`), so
 * this panel edits those tasks and nothing else: no second scheduler, no new
 * trigger kind. Contract: `GET/PUT /api/automations/:name/arming`.
 *
 * EDITING DOES NOT APPROVE. The panel says so where the save is, because a person
 * who has just set a schedule reasonably expects it to start. The run is refused
 * until the plan is approved (Plan tab); the badge on each row says which state
 * that task is in.
 */

/** One line for the row: what fires it. */
function summarise(task: ArmingTask): string {
  const r = formFromTask(task);
  if ('unsupported' in r) return 'not editable here';
  const f = r.form;
  if (f.trigger === 'schedule') return f.schedule.kind === 'custom' ? `schedule: ${f.schedule.text}` : describeSchedule(f.schedule);
  if (f.trigger === 'email') return `on mail for ${f.account}, checking every ${f.pollValue}${f.pollUnit}`;
  if (f.trigger === 'webhook') return 'on a webhook call';
  return 'started by hand only';
}

/** "1 CHANGE-ME placeholder" / "2 CHANGE-ME placeholders", with the settings that hold them. */
const holesText = (holes: readonly PlanPlaceholder[]) =>
  `${holes.length} CHANGE-ME ${holes.length === 1 ? 'placeholder' : 'placeholders'}`;
const holeSettings = (holes: readonly PlanPlaceholder[]) => holes.map((h) => h.setting).join(', ');

interface Editing {
  /** The task being edited, or null for a new one. */
  task: ArmingTask | null;
  form: WhenForm;
  slug: string;
}

export default function WhenPanel({ name }: { name: string }) {
  const arming = useArming(name);
  const save = useSaveArming();
  const plan = useAutomationPlan(name);
  const accounts = useGoogleAccounts();
  // Unfinished settings come from the plan (its one finder); a plan that has not loaded says nothing here,
  // and the Plan tab shows its own error.
  const holes = plan.data?.placeholders ?? [];
  const [editing, setEditing] = useState<Editing | null>(null);

  if (arming.isLoading) return <Loading what="its triggers" />;
  if (arming.error) return <div className="p-3"><ErrorNote error={arming.error} what="Could not read its triggers" /></div>;
  const doc = arming.data;
  if (!doc) return null;

  function edit(task: ArmingTask) {
    const r = formFromTask(task);
    if ('form' in r) setEditing({ task, form: r.form, slug: '' });
  }

  return (
    <div className="mx-auto max-w-3xl space-y-3 overflow-auto p-4">
      <Note>
        Saving a trigger does <span className="font-semibold">not</span> approve the plan. A task runs this automation only
        while it is armed <span className="font-semibold">and</span> its plan is approved (Plan tab).
      </Note>

      {doc.tasks.length === 0 && !editing && (
        <Note>Nothing arms this automation yet, so it will not run until you add a trigger below and approve its plan.</Note>
      )}

      {doc.tasks.map((t) => {
        const approval = APPROVAL_WORD[approvalState(t.fields['Approved Plan'], doc.planHash)];
        const status = armingWord(t);
        const r = formFromTask(t);
        const armed = (t.fields.Status ?? '').trim() === 'Pending';
        const isEditing = editing?.task?.task === t.task;
        return (
          <section key={t.task} aria-label={`task ${t.task}`} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-mini text-fg" title={t.task}>{t.task}</span>
              <StatusWord status={status.status} label={status.label} title={status.title} />
              <StatusWord status={approval.status} label={approval.label} title={approval.title} />
              {'form' in r && !isEditing && (
                <button type="button" onClick={() => edit(t)} className={BUTTON} aria-label={`edit ${t.task}`}>
                  <Pencil className="h-3 w-3" />Edit
                </button>
              )}
            </div>
            <p className="mt-1 text-mini text-fg-2">{summarise(t)}</p>
            {armed && holes.length > 0 && (
              <p className="mt-1 text-micro text-warn">
                Armed, but the automation still has {holesText(holes)} ({holeSettings(holes)}). Fill them in on the canvas.
              </p>
            )}
            {'unsupported' in r && <div className="mt-2"><Warning>{r.unsupported}</Warning></div>}
            {isEditing && editing && (
              <TriggerForm
                editing={editing}
                onChange={setEditing}
                onCancel={() => setEditing(null)}
                saving={save.isPending}
                error={save.error}
                holes={holes}
                accounts={accounts}
                existing={doc.tasks}
                onSave={(fields) => save.mutate(
                  { name, task: t.task, fields },
                  { onSuccess: () => setEditing(null) },
                )}
              />
            )}
          </section>
        );
      })}

      {editing && editing.task === null ? (
        <section aria-label="new trigger" className="rounded-lg border border-line-strong p-3">
          <h3 className="mb-2 text-cap font-semibold text-fg">New trigger</h3>
          <TriggerForm
            editing={editing}
            onChange={setEditing}
            onCancel={() => setEditing(null)}
            saving={save.isPending}
            error={save.error}
            holes={holes}
            accounts={accounts}
            existing={doc.tasks}
            onSave={(fields) => save.mutate(
              { name, slug: editing.slug.trim(), fields },
              { onSuccess: () => setEditing(null) },
            )}
          />
        </section>
      ) : (
        <button type="button" onClick={() => { save.reset(); setEditing({ task: null, form: newForm(), slug: defaultSlug('schedule', doc.tasks) }); }} className={BUTTON}>
          <Plus className="h-3 w-3" />Add a trigger
        </button>
      )}
    </div>
  );
}

function TriggerForm({ editing, onChange, onCancel, onSave, saving, error, holes, accounts, existing }: {
  editing: Editing;
  onChange: (next: Editing) => void;
  onCancel: () => void;
  onSave: (fields: Record<string, string | null>) => void;
  saving: boolean;
  error: unknown;
  holes: readonly PlanPlaceholder[];
  accounts: { data: string[] | undefined; error: unknown };
  /** This automation's arming tasks, to keep a proposed name unique. */
  existing: readonly ArmingTask[];
}) {
  const { form, task, slug } = editing;
  const set = (patch: Partial<WhenForm>) => onChange({ ...editing, form: { ...form, ...patch } });

  const slugProblem = task === null && !SLUG_PATTERN.test(slug.trim())
    ? 'Name the trigger: lower-case letters, digits and hyphens, starting with a letter (it becomes part of the task file name).'
    : null;
  const problems = [...(slugProblem ? [slugProblem] : []), ...whenProblems(form)];

  return (
    <form
      className="mt-3 space-y-3 border-t border-line pt-3"
      onSubmit={(e) => { e.preventDefault(); if (problems.length === 0) onSave(fieldsFromForm(form, task?.fields ?? {})); }}
    >
      {task === null && (
        <label className="block text-mini text-fg-muted">
          Trigger name
          <input aria-label="trigger name" className={`${INPUT} mt-0.5`} value={slug} onChange={(e) => onChange({ ...editing, slug: e.target.value })} placeholder="daily" spellCheck={false} />
        </label>
      )}

      <label className="block text-mini text-fg-muted">
        Starts when
        <select
          aria-label="trigger type"
          className={`${PROSE_INPUT} mt-0.5`}
          value={form.trigger}
          onChange={(e) => {
            const trigger = e.target.value as WhenForm['trigger'];
            // A webhook token is a secret nobody should invent by hand: offer a fresh one.
            // A proposed trigger name follows the type until the person has typed their own.
            const followName = task === null && slug === defaultSlug(form.trigger, existing);
            onChange({
              ...editing,
              form: { ...form, trigger, ...(trigger === 'webhook' && form.token === '' ? { token: generateToken() } : {}) },
              ...(followName ? { slug: defaultSlug(trigger, existing) } : {}),
            });
          }}
        >
          <option value="schedule">On a schedule</option>
          <option value="email">When matching mail arrives</option>
          <option value="webhook">When a webhook is called</option>
          <option value="manual">Only when I start it</option>
        </select>
      </label>

      {form.trigger === 'schedule' && <ScheduleEditor value={form.schedule} onChange={(schedule) => set({ schedule })} />}

      {form.trigger === 'email' && (
        <div className="space-y-2">
          <label className="block text-mini text-fg-muted">
            Gmail account to watch
            <input aria-label="gmail account" list="known-google-accounts" className={`${INPUT} mt-0.5`} value={form.account} onChange={(e) => set({ account: e.target.value })} placeholder="name@example.com" />
          </label>
          <label className="block text-mini text-fg-muted">
            Gmail query
            <input aria-label="gmail query" className={`${INPUT} mt-0.5`} value={form.query} onChange={(e) => set({ query: e.target.value })} placeholder="from:(a@x.com OR b@y.com) is:unread" spellCheck={false} />
          </label>
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <label className="block text-mini text-fg-muted">
              Check every
              <input aria-label="poll interval" type="text" inputMode="numeric" className={`${INPUT} mt-0.5`} value={form.pollValue} onChange={(e) => set({ pollValue: e.target.value })} />
            </label>
            <label className="block text-mini text-fg-muted">
              Unit
              <select aria-label="poll unit" className={`${PROSE_INPUT} mt-0.5`} value={form.pollUnit} onChange={(e) => set({ pollUnit: e.target.value as PollUnit })}>
                <option value="s">seconds</option>
                <option value="m">minutes</option>
                <option value="h">hours</option>
              </select>
            </label>
          </div>
          <p className="text-micro text-fg-muted">Between 30 seconds and 1 hour. Gmail has no push here, so this is a poll.</p>
        </div>
      )}

      {form.trigger === 'webhook' && (
        <div className="space-y-2">
          <label className="block text-mini text-fg-muted">
            Token
            <div className="mt-0.5 flex gap-2">
              <input aria-label="webhook token" className={INPUT} value={form.token} onChange={(e) => set({ token: e.target.value })} spellCheck={false} />
              <button type="button" onClick={() => set({ token: generateToken() })} className={BUTTON}>New token</button>
            </div>
          </label>
          {form.token.trim() !== '' && (
            <p className="break-all font-mono text-micro text-fg-2">
              POST {hookUrl(window.location.origin, form.token.trim())}
            </p>
          )}
          <p className="text-micro text-fg-muted">The token is the only secret guarding that address; anyone holding it can start this automation.</p>
        </div>
      )}

      <label className="block text-mini text-fg-muted">
        Google account its steps use (optional)
        <input aria-label="automation account" list="known-google-accounts" className={`${INPUT} mt-0.5`} value={form.automationAccount} onChange={(e) => set({ automationAccount: e.target.value })} placeholder="name@example.com" />
      </label>

      <datalist id="known-google-accounts">
        {(accounts.data ?? []).map((a) => <option key={a} value={a} />)}
      </datalist>
      {accounts.error != null && (
        <p className="text-micro text-warn">
          Could not list your Google accounts ({accounts.error instanceof Error ? accounts.error.message : String(accounts.error)}); type the address instead.
        </p>
      )}

      <label className="flex items-center gap-1.5 text-mini text-fg-2">
        <TouchCheckbox
          aria-label="armed"
          checked={form.status === 'Pending'}
          onChange={(next) => set({ status: next ? 'Pending' : 'Paused' })}
        />
        Armed (Status: Pending). Unchecked, the trigger exists but never fires.
        {form.status !== 'Pending' && form.status !== 'Paused' && <span className="text-fg-muted"> Currently {form.status}.</span>}
      </label>

      {holes.length > 0 && (
        <p role="alert" aria-label="placeholders remain" className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 p-2 text-mini text-warn">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            {holesText(holes)} remain{holes.length === 1 ? 's' : ''} in this automation ({holeSettings(holes)}).
            Arming is allowed, but fill {holes.length === 1 ? 'it' : 'them'} in first.
          </span>
        </p>
      )}

      {problems.length > 0 && (
        <ul role="alert" className="space-y-0.5 text-micro text-err">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      {error != null && <ErrorNote error={error} />}

      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-micro text-fg-muted">Saving does not approve the plan.</span>
        <button type="button" onClick={onCancel} className={BUTTON}>Cancel</button>
        <button type="submit" disabled={problems.length > 0 || saving} className={PRIMARY_BUTTON}>{saving ? 'Saving...' : 'Save trigger'}</button>
      </div>
    </form>
  );
}
