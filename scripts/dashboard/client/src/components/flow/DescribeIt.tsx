import { useState } from 'react';
import { AlertTriangle, Loader2, Sparkles, X } from 'lucide-react';

import ModelPicker from '../ModelPicker';
import { useDraftAutomation } from '../../hooks/useAutomations';
import { useModels } from '../../hooks/useModels';
import { draftErrorText } from '../../lib/automation-draft';
import type { AutomationDraft } from '../../lib/api/automations.around';
import DraftReview from './DraftReview';
import { INPUT, PRIMARY_BUTTON, QUIET_BUTTON } from './shared';

/**
 * "Describe it" (toolbar): say what the automation should do and let a model
 * DRAFT its graph. One billed model call, so the cost is stated BEFORE the
 * button is pressed and measured after. The answer is only a candidate: the page
 * loads it into the canvas's unsaved draft, and this component never saves.
 *
 * A split, editable automation only -- the page decides whether to render it.
 */
export default function DescribeIt({ name, unsavedEdits, onDrafted }: {
  name: string;
  /** The canvas holds unsaved edits, which a loaded draft replaces (the page asks first). */
  unsavedEdits: boolean;
  onDrafted: (draft: AutomationDraft) => void;
}) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const [lastCost, setLastCost] = useState<number | null>(null);
  // The last draft, kept for its review (permissions and start suggestion). It counts as SAVED
  // once the canvas has held it as unsaved edits and then stopped: `unsavedEdits` is the page's
  // own "the draft is not on disk" flag, so this needs no second source of truth.
  const [reviewed, setReviewed] = useState<AutomationDraft | null>(null);
  const [sawUnsaved, setSawUnsaved] = useState(false);
  const [draftSeq, setDraftSeq] = useState(0);
  if (reviewed && unsavedEdits && !sawUnsaved) setSawUnsaved(true);
  const saved = reviewed !== null && sawUnsaved && !unsavedEdits;
  const draft = useDraftAutomation();
  const { models } = useModels();

  function submit() {
    const text = description.trim();
    if (text === '' || draft.isPending) return;
    draft.mutate(
      { name, description: text, ...(model ? { model } : {}) },
      {
        onSuccess: (result) => {
          setLastCost(result.costUsd);
          setReviewed(result.graph ? result : null);
          setSawUnsaved(false);
          setDraftSeq((n) => n + 1);
          // The draft is now on the canvas; the panel would sit over the
          // inspector and Save. The page banner carries the cost.
          setOpen(false);
          onDrafted(result);
        },
      },
    );
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        title="Describe the automation in words and let a model draft the graph"
        className={QUIET_BUTTON}
      >
        {draft.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} Describe it
      </button>

      {open && (
        <div className="absolute right-0 top-full z-dropdown mt-1 w-96 rounded-md border border-line bg-bg p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-mini font-semibold text-fg">Describe it</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="close"
              className="rounded-md p-0.5 text-fg-muted hover:text-fg"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p className="mb-2 flex items-start gap-1.5 rounded-md border border-warn/30 bg-warn/10 p-2 text-micro leading-snug text-warn">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            <span>
              Calls a model; costs money. The result is a DRAFT on the canvas: nothing is saved, armed or approved until you Save and approve it.
              {unsavedEdits && ' It replaces your unsaved canvas edits (you will be asked first).'}
            </span>
          </p>

          <div className="space-y-2">
            <textarea
              aria-label="describe the automation"
              className={`${INPUT} min-h-[96px] resize-y`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={draft.isPending}
              placeholder="Every 5 minutes check my Gmail; if a message is important per rules/important.md, draft a reply and tell me on Telegram."
            />
            <ModelPicker
              value={model}
              onChange={setModel}
              models={models}
              placeholder="Default model"
              compact
              fullWidth
              disabled={draft.isPending}
            />

            {draft.isPending && (
              <p className="text-micro text-fg-muted">Asking the model. This can take a minute; the canvas is unchanged until it answers.</p>
            )}
            {draft.error && !draft.isPending && (
              <p role="alert" className="rounded-md border border-err/30 bg-err/10 p-2 text-micro text-err">
                {draftErrorText(draft.error)}
              </p>
            )}
            {lastCost !== null && !draft.isPending && (
              <p className="text-micro text-fg-muted">Cost of the last draft: ${lastCost.toFixed(4)}</p>
            )}

            {reviewed && !draft.isPending && <DraftReview key={draftSeq} name={name} draft={reviewed} saved={saved} />}

            <button
              type="button"
              onClick={submit}
              disabled={draft.isPending || description.trim() === ''}
              className={`${PRIMARY_BUTTON} w-full justify-center`}
            >
              {draft.isPending ? 'Drafting...' : 'Draft'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
