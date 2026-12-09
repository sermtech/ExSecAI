import { useState } from 'react';

import { Button } from '../ui/Button';
import { indexAfter, LESSONS_LAST, type IcmLoaded } from '../../lib/icm-graph';

/**
 * What the edit bar can do to the selected step. The PAGE owns these (`FlowsPage`:
 * one `icm.py edit` / `copy-step` each, then a re-inspect), so the edit bar and a
 * context menu run the same code; the bar only draws buttons and reports a click.
 */
export interface IcmKitActions {
  busy: boolean;
  /** Why the last edit was refused, or null. */
  problem: string | null;
  move: (step: string, to: number) => void;
  gate: (step: string, value: string) => void;
  module: (step: string, value: string) => void;
  remove: (step: string) => void;
  /** A copy of the step AND its flow section, right after it. */
  duplicate: (step: string) => void;
}

/**
 * Structure edits on a KIT's FLOW.md, for the step selected on the canvas:
 * move, gate, optional module, duplicate, remove, and Make a shared piece (which
 * opens `IcmPromoteDialog`; enabled only when the step has a flow section to share).
 * Move earlier/later is the keyboard path for the canvas's drag-to-reorder. Add
 * step opens the canvas node creator (`IcmAddStepMenu`), which the page owns.
 * A run never shows this: its prd.md checklist is frozen.
 */
export default function IcmKitEditBar({ inspect, selected, actions, onAddStep, onPromote }: {
  inspect: IcmLoaded;
  /** The selected step's id, or null. */
  selected: string | null;
  actions: IcmKitActions;
  /** Open the node creator, fed by the ICM library. */
  onAddStep: () => void;
  /** Open the promote dialog for this step. */
  onPromote: (step: string) => void;
}) {
  const [module, setModule] = useState('');
  const { busy } = actions;
  const steps = inspect.steps;
  const index = steps.findIndex((s) => s.id === selected);
  const step = index >= 0 ? steps[index] : null;
  const hasSection = !!step?.flow_section?.trim();

  return (
    <div aria-label="Edit flow" className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-cap text-fg-2">
      {step ? (
        <>
          <span className="font-semibold text-fg">{step.id}</span>
          <Button size="sm" disabled={busy || index === 0} onClick={() => actions.move(step.id, index - 1)}>Move earlier</Button>
          <Button size="sm" disabled={busy || index === steps.length - 1} onClick={() => actions.move(step.id, index + 1)}>Move later</Button>
          <label className="inline-flex items-center gap-1">
            Gate
            <select
              aria-label="Gate"
              disabled={busy}
              value={step.gate ?? 'none'}
              onChange={(e) => actions.gate(step.id, e.target.value)}
              className="rounded border border-line bg-surface px-2 py-1 text-fg"
            >
              <option value="none">none</option>
              <option value="approve">approve</option>
              <option value="edit">edit</option>
            </select>
          </label>
          {step.module ? (
            <Button size="sm" disabled={busy} onClick={() => actions.module(step.id, 'none')}>
              Make required (now optional: {step.module})
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1">
              <input aria-label="Module" placeholder="module slug" value={module} onChange={(e) => setModule(e.target.value)}
                className="w-32 rounded border border-line bg-surface px-2 py-1 text-fg" />
              <Button size="sm" disabled={busy || !module.trim()} onClick={() => actions.module(step.id, module.trim())}>
                Make optional
              </Button>
            </span>
          )}
          <Button size="sm" disabled={busy || indexAfter(inspect, step.id) === null}
            title={indexAfter(inspect, step.id) === null ? LESSONS_LAST : undefined}
            onClick={() => actions.duplicate(step.id)}>Duplicate</Button>
          <Button
            size="sm"
            disabled={busy || !hasSection}
            title={hasSection ? 'Turn this step and its flow section into a shared library piece' : 'This step has no flow section to share'}
            onClick={() => onPromote(step.id)}
          >
            Make a shared piece...
          </Button>
          <Button size="sm" variant="danger" disabled={busy} onClick={() => actions.remove(step.id)}>Delete step</Button>
        </>
      ) : <span>Select a step to move, gate or delete it.</span>}
      <Button size="sm" className="ml-auto" disabled={busy} onClick={onAddStep}>Add step</Button>
      {actions.problem && <p role="alert" className="w-full text-err">{actions.problem}</p>}
    </div>
  );
}
