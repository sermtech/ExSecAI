import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Monitor } from 'lucide-react';
import type { WorkflowDetail } from '../../lib/types';
import { StatusWord } from '../flow/StatusWord';
import BottomSheet from '../ui/BottomSheet';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { modeLabel } from '../ralph/ralph-ui';
import { phaseRowsFromWorkflow, type BranchRow, type PhaseRow } from './workflow-phases';

/**
 * A workflow's phases and their branches as a read-only list, from workflow.json
 * and the run state (`workflow-phases.ts`). Used by the phone's inspect view
 * (BUILD-04) and as the Timeline's fallback when the run has no live branch
 * loops (BUILD-09). With `onSelectBranch` each branch `canSelect` allows is a button.
 */
export function WorkflowPhaseList({ rows, onSelectBranch, canSelect }: {
  rows: PhaseRow[];
  onSelectBranch?: (branch: BranchRow) => void;
  /** Which branches open; the rest are plain rows (a button must do something). */
  canSelect?: (branch: BranchRow) => boolean;
}) {
  return (
    <ol className="space-y-4">
      {rows.map(phase => (
        <li key={phase.id}>
          <div className="flex items-center gap-2 min-w-0 mb-1.5">
            <h3 className="text-body font-semibold text-fg truncate min-w-0" title={phase.name}>{phase.name}</h3>
            <span className="text-cap text-fg-muted whitespace-nowrap">
              <span className="font-mono tabular-nums">{phase.branches.length}</span> {phase.branches.length === 1 ? 'branch' : 'branches'}
            </span>
            <StatusWord status={phase.status} className="ml-auto shrink-0" />
          </div>
          {phase.branches.length === 0 ? (
            <p className="text-cap text-fg-muted">No branches in this phase.</p>
          ) : (
            <ul className="rounded-lg border border-line bg-surface-2 divide-y divide-line">
              {phase.branches.map(b => {
                const body = (
                  <>
                    <span className="flex-1 min-w-0">
                      <span className="block text-body font-medium text-fg truncate" title={b.name}>{b.name}</span>
                      <span className="block font-mono text-mini text-fg-muted truncate">{b.agent}</span>
                    </span>
                    <StatusWord status={b.status} className="shrink-0" />
                  </>
                );
                return (
                  <li key={b.id}>
                    {onSelectBranch && (canSelect?.(b) ?? true) ? (
                      <button
                        type="button"
                        onClick={() => onSelectBranch(b)}
                        className="flex items-center gap-3 w-full px-3 py-2 min-h-11 text-left hover:bg-[var(--nav-hover-bg)] transition-colors active:opacity-70 focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        {body}
                        <ChevronRight className="w-4 h-4 text-fg-muted shrink-0" aria-hidden="true" />
                      </button>
                    ) : (
                      <div className="flex items-center gap-3 px-3 py-2 min-h-11">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

/** One branch's settings, read-only, in a bottom sheet. */
function BranchSheet({ branch, onClose }: { branch: BranchRow; onClose: () => void }) {
  const navigate = useNavigate();
  const items: [string, string][] = [
    ['Status', ''],
    ['Agent', branch.agent],
    ['Mode', modeLabel(branch.mode)],
    ['Model', branch.model || 'Workflow default'],
    ['Max iterations', String(branch.maxIterations)],
    // Stored in ms; the editor shows minutes (PropertiesPanel).
    ['Timeout', branch.timeout ? `${Math.round(branch.timeout / 60000)} min` : 'None'],
    ['PRD file', branch.prdFile],
    ['Branch id', branch.id],
  ];
  // Portalled: the page root is a container (@container), which would make it
  // the containing block of this fixed sheet.
  return createPortal(
    <BottomSheet label={`Branch ${branch.name}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-title font-semibold text-fg truncate min-w-0" title={branch.name}>{branch.name}</h2>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
        <dl className="grid grid-cols-[minmax(0,120px)_minmax(0,1fr)] gap-x-4 gap-y-2 text-body">
          {items.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-fg-muted">{k}</dt>
              <dd className="min-w-0 break-words text-fg">{k === 'Status' ? <StatusWord status={branch.status} /> : v}</dd>
            </div>
          ))}
        </dl>
        {branch.loopId && (
          <Button variant="secondary" fullWidth onClick={() => navigate(`/ralph-loops/${branch.loopId}`)}>Open its loop</Button>
        )}
      </div>
    </BottomSheet>,
    document.body,
  );
}

/**
 * The phone form of a workflow's editor (BUILD-04): the canvas does not fit a
 * phone, so the phone reads the workflow as a list and a branch opens in a sheet.
 * Editing stays on the desktop editor, and the note says so.
 */
export function WorkflowInspect({ wf }: { wf: WorkflowDetail }) {
  const [open, setOpen] = useState<BranchRow | null>(null);
  const rows = phaseRowsFromWorkflow(wf);
  return (
    <div className="p-4 space-y-4">
      <p className="flex items-start gap-2 text-cap text-fg-muted">
        <Icon icon={Monitor} size="sm" className="mt-px" />
        <span>Read-only on a phone. Editing phases and branches is better on a desktop.</span>
      </p>
      {rows.length === 0
        ? <p className="text-body text-fg-muted">This workflow has no phases yet.</p>
        : <WorkflowPhaseList rows={rows} onSelectBranch={setOpen} />}
      {open && <BranchSheet branch={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
