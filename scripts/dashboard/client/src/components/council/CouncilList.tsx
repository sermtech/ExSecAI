import { Plus } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import type { CouncilSummary } from '../../lib/types';
import { WORKFLOW_LABEL } from './council-meta';
import { StatusWord } from '../flow/StatusWord';

/**
 * The council rail. Below md it is the whole page (`phoneHidden` = a council or
 * a form is open, which then takes the full width instead); from md it is the
 * 264px rail beside the body.
 */
export function CouncilList({ councils, selectedId, onSelect, onNew, phoneHidden = false, asTitle = false }: {
  councils: CouncilSummary[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  phoneHidden?: boolean;
  /**
   * Nothing is open beside the rail, so its heading is the PAGE's h1. Otherwise the
   * open council or form carries the h1 and this stays an h2 (one h1 per page).
   */
  asTitle?: boolean;
}) {
  const Heading = asTitle ? 'h1' : 'h2';
  return (
    <aside className={`${phoneHidden ? 'max-md:hidden' : 'max-md:flex-1'} md:w-[264px] min-w-0 flex-shrink-0 md:border-r border-line flex flex-col bg-surface`}>
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <Heading className="text-body font-semibold text-fg max-md:text-heading">Councils</Heading>
        <IconButton icon={Plus} label="New council" variant="secondary" size="sm" onClick={onNew} />
      </div>
      <div className="flex-1 overflow-y-auto px-2.5 pb-3 flex flex-col gap-0.5">
        {councils.length === 0 && (
          <p className="text-cap text-fg-muted text-center py-8">No councils yet.</p>
        )}
        {councils.map(c => (
          <button key={c.id} onClick={() => onSelect(c.id)}
            className={`text-left rounded-lg px-3 py-2.5 min-h-11 transition-colors active:opacity-70 ${selectedId === c.id ? 'bg-surface-2' : 'hover:bg-[var(--nav-hover-bg)]'}`}>
            <div className="text-body font-medium text-fg truncate mb-0.5" title={c.name}>{c.name}</div>
            <div className="flex items-center gap-2 text-cap text-fg-muted min-w-0">
              <span className="truncate">
                {WORKFLOW_LABEL[c.workflow]} · {c.status === 'running' ? `round ${c.currentRound}/${c.rounds}` : `${c.panelCount} seats`}
              </span>
              {/* Idle is the default; only a status worth noticing gets a word. */}
              {c.status !== 'idle' && <StatusWord status={c.status} className="ml-auto shrink-0" />}
            </div>
          </button>
        ))}
      </div>
    </aside>
  );
}
