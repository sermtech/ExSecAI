import { Plus } from 'lucide-react';
import type { Workspace } from '../../lib/types/workspace';

interface IdeProjectTabsProps {
  workspaces: Workspace[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewProject: () => void;
}

/**
 * The IDE's title-bar strip of PROJECT tabs (one per workspace), mock A's
 * visual organization: color dot + name, active tab lifted onto the editor
 * background with a top accent border. Horizontally scrollable so a phone
 * never overflows the document sideways.
 *
 * On a finger the TABS are 44px (min-h, not a fixed strip height) and the
 * strip grows around them: with 21 projects the list scrolls, and a classic
 * scrollbar took 10px out of a fixed 44px strip, leaving 33px tabs whose top
 * corners sat under the header (touch-target-gate on /ide at 375, 2026-10-22).
 */
export default function IdeProjectTabs({ workspaces, activeId, onSelect, onNewProject }: IdeProjectTabsProps) {
  return (
    <div
      className="shrink-0 flex items-stretch min-w-0 h-[35px] coarse:h-auto"
      style={{ background: 'var(--ide-titlebar-bg)', borderBottom: '1px solid var(--ide-border)' }}
    >
      {/* A finger scrolls the strip by swiping; its classic scrollbar (and the
          white corner square under it) only cost height there (CODE-24). */}
      <div className="flex items-stretch gap-px pt-[5px] coarse:pt-0 pl-2 min-w-0 overflow-x-auto coarse:[scrollbar-width:none]" role="tablist" aria-label="Projects">
        {workspaces.map(ws => {
          const active = ws.id === activeId;
          return (
            <button
              key={ws.id}
              role="tab"
              aria-selected={active}
              onClick={() => onSelect(ws.id)}
              className="active:opacity-70 relative before:absolute before:content-[''] before:-inset-px flex items-center gap-2 px-3 coarse:min-h-11 rounded-t-md text-cap shrink-0 min-w-0 max-w-[220px] transition-colors"
              style={active ? {
                background: 'var(--ide-editor-bg)',
                color: 'var(--ide-text)',
                border: '1px solid var(--ide-border)',
                borderBottom: 'none',
                boxShadow: 'inset 0 2px 0 var(--ide-accent)',
              } : {
                background: 'var(--ide-titlebar-tab-bg)',
                color: 'var(--ide-text-dim)',
                border: '1px solid transparent',
                borderBottom: 'none',
              }}
              title={ws.directory}
            >
              <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: ws.color }} />
              <span className="truncate">{ws.name}</span>
            </button>
          );
        })}
        <button
          onClick={onNewProject}
          className="active:opacity-70 relative before:absolute before:content-[''] before:-inset-px self-center w-[26px] h-[26px] coarse:w-11 coarse:h-11 ml-1 rounded flex items-center justify-center shrink-0 text-[var(--ide-text-dim)] hover:text-[var(--ide-text)] hover:bg-[var(--ide-row-hover)] transition-colors"
          title="New project (open a folder as a workspace)"
          aria-label="New project"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
