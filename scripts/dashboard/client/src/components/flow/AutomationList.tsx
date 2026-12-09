import { useState } from 'react';
import { AlertTriangle, ExternalLink, FileCode2, FileJson, GitBranch, Plus, Workflow } from 'lucide-react';
import { Link } from 'react-router-dom';

import { automationWord } from './approval-word';
import NewAutomationDialog from './NewAutomationDialog';
import { StatusWord } from './StatusWord';
import { useArming } from '../../hooks/useAutomations';
import type { NewAutomationOutcome } from '../../lib/automation-draft';
import { pluralize } from '../../lib/plural';
import type { AutomationSummary } from '../../lib/types';
import type { WorkflowSummary } from '../../lib/types';

/**
 * The left rail: every automation, then every workflow.
 *
 * BOTH, in one list, because the owner ruling is that automations and workflows
 * are one thing. They keep separate headings only because what you may DO with
 * each differs today -- a split automation is editable here and a workflow is
 * not -- and hiding that behind one undifferentiated list would be the kind of
 * control that reads as more capable than it is.
 *
 * THIS RAIL IS THE ONLY DOOR ONTO BOTH since `/workflows` left the sidebar, so
 * the Workflows heading carries a link to that page. Creating a workflow,
 * starting one, and editing its brief or steering all live there and nowhere
 * else -- dropping the nav entry without this link would have hidden a working
 * capability behind a missing control.
 */

function FormBadge({ form }: { form: AutomationSummary['form'] }) {
  const map = {
    split: { icon: FileJson, text: 'graph.json', title: 'Wiring is data: editable on the canvas' },
    module: { icon: FileCode2, text: 'module', title: 'Wiring is TypeScript: shown here, edited in your editor' },
    workflow: { icon: Workflow, text: 'workflow', title: 'Compiled from workflow.json' },
    conflict: { icon: AlertTriangle, text: 'conflict', title: 'Two definitions hold this name' },
  }[form];
  const Icon = map.icon;
  return (
    <span
      title={map.title}
      className={`inline-flex shrink-0 items-center gap-1 font-mono text-micro ${form === 'conflict' ? 'text-err' : 'text-fg-muted'}`}
    >
      <Icon className="h-2.5 w-2.5" />{map.text}
    </span>
  );
}

/**
 * WHETHER ANYTHING CAN FIRE IT, on the card (BUILD-14): Armed, Paused, Needs approval
 * or Not armed, from the automation's arming tasks and the current plan hash. Nothing
 * while it loads; a failed read says so instead of showing a guess.
 */
function ArmingStatus({ name }: { name: string }) {
  const arming = useArming(name);
  if (arming.error) {
    return <StatusWord status="failed" label="Status unknown" title={`Could not read its triggers: ${(arming.error as Error).message}`} />;
  }
  if (!arming.data) return null;
  const w = automationWord(arming.data);
  return <StatusWord status={w.status} label={w.label} title={w.title} />;
}

function Row({ selected, onClick, title, badge, meta, problem }: {
  selected: boolean;
  onClick: () => void;
  title: string;
  badge: React.ReactNode;
  meta: React.ReactNode;
  problem: string | null;
}) {
  return (
    <button
      onClick={onClick}
      aria-current={selected ? 'true' : undefined}
      className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
        selected ? 'bg-surface-2' : 'hover:bg-surface-2'
      }`}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-body font-medium text-fg">{title}</span>
        {badge}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-cap text-fg-muted">{meta}</div>
      {problem && (
        <div className="mt-1.5 flex items-start gap-1.5 text-mini leading-snug text-err">
          <AlertTriangle className="mt-px h-3 w-3 shrink-0" />{problem}
        </div>
      )}
    </button>
  );
}

export default function AutomationList({
  automations, workflows, selected, onSelect, unsavedName = null, onDraftedNew, fullWidth = false,
}: {
  automations: AutomationSummary[];
  workflows: WorkflowSummary[];
  selected: { kind: 'automation' | 'workflow'; name: string } | null;
  onSelect: (sel: { kind: 'automation' | 'workflow'; name: string }) => void;
  /**
   * The automation whose canvas holds an unsaved draft. Its card still reports
   * the SAVED file's permissions -- the server is the one definition site for
   * what typed nodes derive, so the client does not recompute it for a draft --
   * and says so, rather than letting "reaches nothing" read as about the canvas.
   */
  unsavedName?: string | null;
  /**
   * The new-automation dialog was given a description: the model's draft (or why
   * it failed) for the automation just created. Called BEFORE `onSelect` so the
   * page holds it by the time the new canvas opens.
   */
  onDraftedNew?: (name: string, outcome: NewAutomationOutcome) => void;
  /** Narrow screens: the list IS the pane, so it fills it instead of being a 290px rail. */
  fullWidth?: boolean;
}) {
  const [creating, setCreating] = useState(false);
  const savedPrefix = (name: string) => (name === unsavedName ? 'saved version: ' : '');
  const savedNote = (name: string) => (name === unsavedName ? 'This is the saved file; the unsaved canvas changes are not counted. ' : '');
  return (
    <div className={`flex h-full flex-col overflow-auto p-2 ${fullWidth ? 'min-w-0 flex-1' : 'w-[290px] shrink-0 border-r border-line'}`}>
      <div className="flex items-center justify-between gap-2 px-2 pb-1.5 pt-1">
        <h3 className="flex items-baseline gap-2 text-body font-semibold text-fg">
          Automations <span className="font-mono text-cap font-normal tabular-nums text-fg-muted">{automations.length}</span>
        </h3>
        <button
          type="button"
          onClick={() => setCreating(true)}
          title="Create an automation: blank (one trigger node, no permissions) or from a template"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 text-cap text-fg-2 hover:bg-surface-2 hover:text-fg fine:min-h-6 coarse:min-h-11 coarse:px-2"
        >
          <Plus className="h-3 w-3" />new
        </button>
      </div>
      {creating && (
        <NewAutomationDialog
          existing={automations.map((a) => a.name)}
          onClose={() => setCreating(false)}
          onCreated={(name, outcome) => {
            setCreating(false);
            if (outcome) onDraftedNew?.(name, outcome);
            onSelect({ kind: 'automation', name });
          }}
        />
      )}
      {automations.length === 0 && (
        <p className="px-2 pb-3 text-mini leading-relaxed text-fg-muted">
          None yet. Create one with <span className="font-semibold">new</span> above; it can start blank or from a template.
        </p>
      )}
      {automations.map((a) => (
        <Row
          key={a.name}
          selected={selected?.kind === 'automation' && selected.name === a.name}
          onClick={() => onSelect({ kind: 'automation', name: a.name })}
          // A module's label is not knowable without building it, so the NAME is
          // shown rather than a guess.
          title={a.label ?? a.name}
          badge={<FormBadge form={a.form} />}
          meta={
            <>
              {a.form !== 'conflict' && <ArmingStatus name={a.name} />}
              {a.nodeCount !== null && <span>{pluralize(a.nodeCount, 'node')}</span>}
              {/*
                NULL IS NOT EMPTY. `effectiveUses: []` means "may do nothing
                outside the app" -- the declaration PLUS what the typed nodes
                derive, which is what the host enforces (the file's `uses` alone
                is empty for a typed-only automation that sends Telegram);
                `null` means nobody has read it yet. Rendering the second
                as the first would tell the reader that an automation which sends
                Telegram messages reaches nothing outside the app.
              */}
              {a.effectiveUses === null
                ? <span title="Not known until the module is opened -- its declaration is inside its code">declares: open to see</span>
                : a.effectiveUses.length === 0
                  ? <span title={`${savedNote(a.name)}Its nodes and declaration name no outward action, and the host refuses anything else`}>{savedPrefix(a.name)}reaches nothing outside</span>
                  : <span title={`${savedNote(a.name)}${a.effectiveUses.join(', ')}`}>{savedPrefix(a.name)}{a.effectiveUses.length} action{a.effectiveUses.length === 1 ? '' : 's'} it may perform</span>}
            </>
          }
          problem={a.problem}
        />
      ))}

      <div className="flex items-center justify-between gap-2 px-2 pb-1.5 pt-4">
        <h3 className="flex items-baseline gap-2 text-body font-semibold text-fg">
          Workflows <span className="font-mono text-cap font-normal tabular-nums text-fg-muted">{workflows.length}</span>
        </h3>
        <Link
          to="/workflows"
          title="Create, start, stop and edit workflows -- this canvas only shows them"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 text-cap text-fg-2 hover:bg-surface-2 hover:text-fg fine:min-h-6 coarse:min-h-11 coarse:px-2"
        >
          Open editor<ExternalLink className="h-3 w-3" />
        </Link>
      </div>
      {workflows.length === 0 && (
        <p className="px-2 text-mini text-fg-muted">None.</p>
      )}
      {workflows.map((w) => (
        <Row
          key={w.folder}
          selected={selected?.kind === 'workflow' && selected.name === w.folder}
          onClick={() => onSelect({ kind: 'workflow', name: w.folder })}
          title={w.name}
          badge={<span className="inline-flex shrink-0 items-center gap-1 font-mono text-micro text-fg-muted">
            <GitBranch className="h-2.5 w-2.5" />workflow
          </span>}
          meta={<span>{pluralize(w.phaseCount, 'phase')}</span>}
          problem={null}
        />
      ))}
    </div>
  );
}
