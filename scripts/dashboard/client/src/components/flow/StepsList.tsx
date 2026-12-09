import { useMemo } from 'react';
import { ChevronRight, Monitor } from 'lucide-react';

import { StatusWord } from './StatusWord';
import { stepLevels } from './step-order';
import { typeInfoOf } from '../../lib/flow-graph';
import type { RunOverlay } from '../../lib/run-overlay';
import type { FlowGraph, FlowNode, NodeCatalog, RunNodeStatus } from '../../lib/types';

/**
 * THE PHONE'S FIRST VIEW OF AN AUTOMATION (calm redesign, 2026-10-27): inspect
 * first. Every node of the graph the canvas draws, grouped by depth the way the
 * canvas lays them out (`step-order.ts`), each a 44px row naming its id, its kind
 * and -- only when the selected run recorded it -- how it ended. A tap opens the
 * EXISTING node view (`onOpen`); there is no second inspector. Editing the
 * topology stays on the canvas, one segment away, and the note says so.
 */
/** "Better on desktop": the Steps list's note, repeated over the phone's Canvas (BUILD-13). */
export function DesktopNote({ children, className = 'm-3' }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={`${className} flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-cap text-fg-2`}>
      <Monitor aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-muted" />
      <span>{children}</span>
    </p>
  );
}

export default function StepsList({ graph, overlay, catalog, onOpen, note }: {
  graph: FlowGraph;
  overlay: RunOverlay;
  catalog: NodeCatalog | null;
  onOpen: (nodeId: string) => void;
  note: string;
}) {
  const { levels, aside } = useMemo(() => stepLevels(graph), [graph]);
  const statusOf = (id: string): RunNodeStatus | null => overlay.nodes[id]?.status ?? null;
  const kindOf = (n: FlowNode) => typeInfoOf(n, catalog)?.label ?? n.kind;

  const row = (n: FlowNode, number: number | null) => {
    const status = statusOf(n.id);
    return (
      <li key={n.id}>
        <button
          type="button"
          aria-label={`open step ${n.id}`}
          onClick={() => onOpen(n.id)}
          className="flex w-full items-center gap-3 border-b border-line px-3 py-2 text-left hover:bg-surface-2 min-h-11"
        >
          <span className="w-5 shrink-0 text-right font-mono text-cap tabular-nums text-fg-muted">{number ?? ''}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono text-body text-fg">{n.id}</span>
            <span className="block truncate text-cap text-fg-muted">
              {kindOf(n)}{n.label && n.label !== n.id ? ` - ${n.label}` : ''}
            </span>
          </span>
          {status !== null && <StatusWord status={status} label={status === 'blocked' ? 'Not reached' : undefined} className="shrink-0" />}
          <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-fg-muted" />
        </button>
      </li>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <DesktopNote>{note}</DesktopNote>
      <ul aria-label="steps" className="border-t border-line">
        {levels.flatMap((level, i) => level.map((n, j) => row(n, j === 0 ? i + 1 : null)))}
      </ul>
      {aside.length > 0 && (
        <>
          <h3 className="px-3 pb-1 pt-4 text-cap font-semibold text-fg-2">Attachments and notes</h3>
          <ul aria-label="attachments and notes" className="border-t border-line">
            {aside.map((n) => row(n, null))}
          </ul>
        </>
      )}
    </div>
  );
}
