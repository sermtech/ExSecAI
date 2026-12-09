import { useId, useState } from 'react';
import { MoreHorizontal, Plus } from 'lucide-react';
import { TerminalRowMenu } from '../chat/nav/NavMenus';
import TerminalStatusDot from './TerminalStatusDot';
import TerminalCloseButton from './TerminalCloseButton';
import { useProjectTerminalRows } from './useProjectTerminalRows';
import { useTerminalRowActions } from './useTerminalRowActions';
import { wsKeyOf } from './project-terminals';
import { TOUCH_HIT } from '../ui/touch';

export interface TerminalRowsSectionProps {
  workspaceId: string;
  /** Show this terminal (the page switches to its Terminal surface). */
  onOpen: (terminalId: string) => void;
}

/**
 * "Terminals" in the project page's history pane: + New terminal, then one row
 * per terminal of THIS project (status dot, name, the close button and the
 * Rename / Color / Close terminal menu the chat panel's rows have). The rows
 * are the page's live list (`useProjectTerminalRows`) and every action is the
 * shared `useTerminalRowActions`, so this list, the chat panel's and the
 * Terminal surface never disagree.
 */
export default function TerminalRowsSection({ workspaceId, onOpen }: TerminalRowsSectionProps) {
  const headingId = useId();
  const rows = useProjectTerminalRows(workspaceId);
  const actions = useTerminalRowActions();
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  // Read live, so a rename or recolour from elsewhere shows in an open menu,
  // and a terminal closed elsewhere takes its menu with it.
  const menuRow = menu ? rows?.find((r) => r.id === menu.id) : undefined;

  const newTerminal = () => {
    actions.create(wsKeyOf(workspaceId)).then((row) => { if (row) onOpen(row.id); });
  };

  return (
    <section aria-labelledby={headingId} className="mb-2">
      <div className="flex items-center justify-between px-2 pt-2 pb-1">
        <h3 id={headingId} className="text-cap font-semibold text-fg-2">
          Terminals
        </h3>
        <button
          type="button"
          onClick={newTerminal}
          aria-label="New terminal"
          title="New terminal in this project"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-mini text-fg-2 hover:text-fg hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <Plus className="w-3 h-3" />New terminal
        </button>
      </div>
      {rows && rows.length === 0 && (
        <div className="px-2 py-1 text-cap text-fg-muted">No terminals</div>
      )}
      {rows?.map((row) => (
        <div
          key={row.id}
          role="button"
          tabIndex={0}
          data-terminal-id={row.id}
          onClick={() => onOpen(row.id)}
          onKeyDown={(e) => {
            // Only the row's own keys: Enter on a nested button must stay that button's.
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(row.id); }
          }}
          className="group relative flex items-center gap-1.5 px-2 py-1.5 rounded text-body cursor-pointer text-fg-2 hover:bg-[var(--nav-hover-bg)] hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          {/* Holds its width even when an unknown status draws no dot. */}
          <span className="grid place-items-center w-2 h-2 shrink-0"><TerminalStatusDot activity={row.activity} /></span>
          <span className="flex-1 min-w-0 truncate">{row.name}</span>
          <TerminalCloseButton name={row.name} onClose={() => { void actions.close(row); }} />
          <button
            type="button"
            aria-label={`More options for ${row.name}`}
            onClick={(e) => { e.stopPropagation(); setMenu({ id: row.id, anchor: e.currentTarget }); }}
            className={`${TOUCH_HIT} grid place-items-center p-0.5 rounded-md text-fg-muted hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
      {menu && menuRow && (
        <TerminalRowMenu
          name={menuRow.name}
          color={menuRow.color}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          onRename={(name) => actions.rename(menuRow.id, name)}
          onSetColor={(color) => actions.setColor(menuRow.id, color)}
          onCloseTerminal={() => { void actions.close(menuRow); }}
        />
      )}
    </section>
  );
}
