import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

import { ErrorNote, Loading, Note, Warning } from './PanelParts';
import { BUTTON, INPUT, PRIMARY_BUTTON } from './shared';
import { useCreateAutomation, useDraftAutomation } from '../../hooks/useAutomations';
import { useAutomationTemplates } from '../../hooks/useAutomationTemplates';
import { nameProblem, slugFrom } from '../../lib/automation-name';
import { draftErrorText, type NewAutomationOutcome } from '../../lib/automation-draft';

/**
 * Create an automation: a folder with a `graph.json` holding one trigger node.
 *
 * ALWAYS CREATED BLANK, then optionally DRAFTED: a description makes a second
 * call, `POST /:name/draft`, on the automation just created, and the result goes
 * to the page as an unsaved draft (`onCreated`'s second argument) -- this dialog
 * never saves it. If the draft fails the automation still exists, so it is
 * opened anyway with the reason.
 *
 * BLANK OR A TEMPLATE. The choice comes from `GET /api/automations/templates`
 * (never free text, so a typo cannot reach a 422) and goes to `POST /` as `from`.
 * A split template is copied and relabelled with the label typed here; a module
 * template is code whose label is source text, so it keeps its own -- the dialog
 * says so rather than pretending the typed label applies.
 */
export default function NewAutomationDialog({ existing, onClose, onCreated }: {
  existing: readonly string[];
  onClose: () => void;
  onCreated: (name: string, outcome?: NewAutomationOutcome) => void;
}) {
  const [label, setLabel] = useState('');
  const [name, setName] = useState('');
  // The name follows the label until someone types in the name box.
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [from, setFrom] = useState('');
  const templates = useAutomationTemplates();
  const create = useCreateAutomation();
  const draft = useDraftAutomation();

  const shownName = nameTouched ? name : slugFrom(label);
  const problem = nameProblem(shownName, existing);
  const labelProblem = label.trim() === '' ? 'Give it a label to show on the canvas.' : null;
  const busy = create.isPending || draft.isPending;
  const chosen = templates.data?.find((t) => t.name === from);
  const blocked = problem !== null || labelProblem !== null || busy;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (blocked) return;
    const wanted = description.trim();
    create.mutate({ name: shownName, label: label.trim(), ...(from !== '' ? { from } : {}) }, {
      onSuccess: (r) => {
        if (wanted === '') return onCreated(r.name);
        draft.mutate({ name: r.name, description: wanted }, {
          onSuccess: (d) => onCreated(r.name, { draft: d }),
          onError: (err) => onCreated(r.name, { draftError: draftErrorText(err) }),
        });
      },
    });
  }

  // Portalled to <body>: rendered in place, an ancestor's stacking context held the
  // scrim below the desktop sidebar, which stayed bright and clickable (2026-10-20).
  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center bg-scrim p-4">
      <form
        role="dialog"
        aria-label="new automation"
        onSubmit={submit}
        className="w-full max-w-md space-y-3 rounded-lg border border-line bg-bg p-4 shadow-xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-cap font-semibold text-fg">New automation</h2>
          <button type="button" onClick={onClose} aria-label="close" className="rounded-md p-0.5 text-fg-muted hover:text-fg">
            <X className="h-4 w-4" />
          </button>
        </div>

        <label className="block text-mini text-fg-muted">
          Label
          <input
            className={`${INPUT} mt-0.5`}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Inbox triage"
            autoFocus
          />
        </label>

        <label className="block text-mini text-fg-muted">
          Name (folder)
          <input
            className={`${INPUT} mt-0.5`}
            value={shownName}
            onChange={(e) => { setNameTouched(true); setName(e.target.value); }}
            placeholder="inbox-triage"
            spellCheck={false}
          />
        </label>
        {shownName !== '' && problem && <p className="text-micro text-err">{problem}</p>}

        {templates.isLoading && <Loading what="templates" />}
        {templates.error && <ErrorNote error={templates.error} what="Could not list the templates" />}
        {templates.data && (
          <label className="block text-mini text-fg-muted">
            Start from
            <select
              aria-label="start from"
              className={`${INPUT} mt-0.5`}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            >
              <option value="">Blank</option>
              {templates.data.map((t) => <option key={t.name} value={t.name}>{t.label} ({t.name})</option>)}
            </select>
          </label>
        )}
        {chosen?.form === 'split' && (
          <Note>It copies the template's graph, wiring and settings, and takes the label you typed. Approve its plan before it can run.</Note>
        )}
        {chosen?.form === 'module' && (
          <Note>This template is code: it keeps its own label, and its wiring is edited in its source file rather than on the canvas.</Note>
        )}

        <label className="block text-mini text-fg-muted">
          Describe it (optional)
          <textarea
            aria-label="describe the automation"
            className={`${INPUT} mt-0.5 min-h-[72px] resize-y`}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Every 5 minutes check my Gmail; if a message is important, draft a reply and tell me on Telegram."
          />
        </label>
        {from === '' && (
          <Note>
            It starts blank: one trigger node and no permissions. Add nodes on the canvas, then set when it runs and approve its plan.
          </Note>
        )}
        <Warning>
          Calls a model; costs money, but only if you describe it. It drafts the graph onto the canvas as an unsaved draft: nothing is saved, armed or approved until you Save it.
        </Warning>

        {create.error && <ErrorNote error={create.error} />}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BUTTON}>Cancel</button>
          <button type="submit" disabled={blocked} className={PRIMARY_BUTTON}>
            {create.isPending ? 'Creating...' : draft.isPending ? 'Drafting...' : 'Create'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
