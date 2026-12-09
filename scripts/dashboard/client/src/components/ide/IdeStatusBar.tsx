import { TerminalSquare, PanelLeft, PanelRight, PanelBottom } from 'lucide-react';

interface IdeStatusBarProps {
  workspaceName: string;
  directory: string;
  terminalCount: number;
  activeFilePath: string | null;
  /** Whether the active file has unsaved changes; ignored when no file is open. */
  isDirty: boolean;
  /**
   * Pane toggles. Always visible, and the reason a pane can never be stranded:
   * a collapsed pane's own header is gone, so the way back has to live outside
   * it (here, on its rail, and on Ctrl+B / Ctrl+Alt+B / Ctrl+J).
   */
  panes?: {
    sidebarCollapsed: boolean;
    treeCollapsed: boolean;
    panelCollapsed: boolean;
    onToggleSidebar: () => void;
    onToggleTree: () => void;
    onTogglePanel: () => void;
  };
  /**
   * Reserve the right end (pr-[4.5rem]) for something floating over the bar.
   * It existed for the chat FAB, which the calm redesign removed (2026-10-27);
   * IdePage no longer passes it. Kept so a future floating control can opt in.
   */
  clearChatButton?: boolean;
}

/**
 * The IDE's blue status bar (mock A). Pure presentational: workspace identity
 * on the left, terminal count and active-file state on the right. It makes no
 * claims it cannot back -- the Modified/Saved word comes straight from the
 * open-files state that drives the editor's own save indicator.
 */
export default function IdeStatusBar({ workspaceName, directory, terminalCount, activeFilePath, isDirty, panes, clearChatButton }: IdeStatusBarProps) {
  const toggleBtn = 'px-2 h-full coarse:min-w-11 flex items-center justify-center gap-1 shrink-0 hover:bg-[var(--ide-statusbar-hover)] transition-colors active:opacity-70';
  return (
    <div
      className={`shrink-0 flex items-center gap-0.5 text-cap h-6 coarse:h-11 min-w-0 ${clearChatButton ? 'pr-[4.5rem]' : ''}`}
      style={{ background: 'var(--ide-statusbar-bg)', color: 'var(--ide-statusbar-fg)' }}
    >
      <span className="px-2.5 h-full flex items-center gap-1.5 font-medium shrink-0" style={{ background: 'var(--ide-statusbar-remote)' }}>
        {workspaceName}
      </span>
      <span
        className="px-2 h-full flex items-center truncate min-w-0"
        style={{ fontFamily: 'var(--ide-font-mono)', fontSize: 11 }}
        title={directory}
      >
        {directory}
      </span>
      <span className="flex-1" />
      {panes && (
        <>
          <button
            onClick={panes.onToggleSidebar}
            aria-pressed={!panes.sidebarCollapsed}
            className={toggleBtn}
            title="Toggle sessions (Ctrl+B)"
            aria-label="Toggle sessions pane"
          >
            <PanelLeft className="w-3 h-3" />
            <span className="hidden sm:inline">Sessions</span>
          </button>
          <button
            onClick={panes.onTogglePanel}
            aria-pressed={!panes.panelCollapsed}
            className={toggleBtn}
            title="Toggle terminal panel (Ctrl+J)"
            aria-label="Toggle terminal panel"
          >
            <PanelBottom className="w-3 h-3" />
            <span className="hidden sm:inline">Panel</span>
          </button>
          <button
            onClick={panes.onToggleTree}
            aria-pressed={!panes.treeCollapsed}
            className={toggleBtn}
            title="Toggle explorer (Ctrl+Alt+B)"
            aria-label="Toggle explorer pane"
          >
            <PanelRight className="w-3 h-3" />
            <span className="hidden sm:inline">Explorer</span>
          </button>
        </>
      )}
      <span className="px-2 h-full flex items-center gap-1 shrink-0">
        <TerminalSquare className="w-3 h-3" />
        {terminalCount} {terminalCount === 1 ? 'terminal' : 'terminals'}
      </span>
      {activeFilePath && (
        <>
          <span className="px-2 h-full hidden sm:flex items-center truncate max-w-[40%]" title={activeFilePath}>
            {activeFilePath}
          </span>
          <span className="px-2 h-full flex items-center shrink-0">
            {isDirty ? 'Modified' : 'Saved'}
          </span>
        </>
      )}
    </div>
  );
}
