import { useCallback } from 'react';
import { PanelRight, PanelBottom, ChevronsDownUp } from 'lucide-react';
import type { VoiceSocket } from '../../hooks/useVoiceSession';
import { ProjectTerminalsView } from '../terminals/ProjectTerminals';
import type { ProjectTerminalsApi } from '../terminals/useProjectTerminals';
import IdePanelStrip from './IdePanelStrip';
import type { PanelPos } from './ide-layout';

interface IdeTerminalPanelProps {
  /** Lifted to IdePage so the sidebar, rail and status bar share the same terminals. */
  terminals: ProjectTerminalsApi;
  isVisible: boolean;
  /** Voice transport for dictation; passed to the ACTIVE terminal only. */
  serverStt?: VoiceSocket;
  /** Which side of the editor the panel is on; drives the collapsed strip. */
  pos?: PanelPos;
  /** Collapsed to its strip: the terminals stay mounted but hidden. */
  collapsed?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
  onTogglePos?: () => void;
}

/**
 * The IDE's terminal panel: the shared project-terminals view in the IDE
 * palette, plus the panel chrome only the IDE has -- move, collapse (Ctrl+J)
 * and the collapsed strip.
 */
export default function IdeTerminalPanel({
  terminals, isVisible, serverStt,
  pos = 'bottom', collapsed = false, onExpand, onCollapse, onTogglePos,
}: IdeTerminalPanelProps) {
  const { dispatch } = terminals;
  const selectFromStrip = useCallback((id: string) => {
    dispatch({ type: 'setActive', id });
    onExpand?.();
  }, [dispatch, onExpand]);

  const iconBtn = 'w-6 h-6 inline-flex items-center justify-center rounded text-[var(--ide-text-dim)] hover:text-[var(--ide-text)] hover:bg-[var(--ide-row-hover)] transition-colors active:opacity-70';

  // ONE structure in both states. Collapsing only hides the chrome, so the
  // terminal groups keep their place in the tree and are never remounted --
  // a remount would reattach every shell and replay its scrollback. Collapsed,
  // the view is hidden (not laid out at 28px), so no resize reaches a PTY.
  return (
    <div
      className="flex flex-col h-full min-h-0"
      style={{
        background: 'var(--ide-editor-bg)',
        [pos === 'right' ? 'borderLeft' : 'borderTop']: '1px solid var(--ide-border)',
      }}
    >
      {collapsed && (
        <IdePanelStrip
          pos={pos}
          rows={terminals.ordered}
          onSelect={selectFromStrip}
          onExpand={() => onExpand?.()}
        />
      )}

      <div className="flex-1 flex flex-col min-h-0" style={{ display: collapsed ? 'none' : 'flex' }}>
        <ProjectTerminalsView
          terminals={terminals}
          isVisible={isVisible && !collapsed}
          serverStt={serverStt}
          variant="ide"
          headerExtra={(
            <>
              {onTogglePos && (
                <button
                  onClick={onTogglePos}
                  className={iconBtn}
                  title={pos === 'right' ? 'Move panel to the bottom' : 'Move panel to the right'}
                  aria-label={pos === 'right' ? 'Move panel to the bottom' : 'Move panel to the right'}
                >
                  {pos === 'right'
                    ? <PanelBottom className="w-3.5 h-3.5" />
                    : <PanelRight className="w-3.5 h-3.5" />}
                </button>
              )}
              {onCollapse && (
                <button onClick={onCollapse} className={iconBtn} title="Collapse panel (Ctrl+J)" aria-label="Collapse panel">
                  <ChevronsDownUp className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}
        />
      </div>
    </div>
  );
}
