import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import { PanelLeftOpen } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useWorkspaceAgent } from '../../hooks/useWorkspaceAgent';
import { useAgentRail } from '../../hooks/useAgentRail';
import { useIsCompact } from '../../hooks/useIsMobile';
import { useToast } from '../../hooks/useToast';
import { ApiError } from '../../lib/api/base';
import { createProjectTerminal } from '../../lib/api/terminal';
import { createErrorMessage } from '../terminals/useTerminalRowActions';
import { isTerminalFocusTarget } from '../ide/ide-layout';
import { useWorkspaceFolder } from './workspace-folder-context';
import { useWorkspaceSurface } from './workspace-surface-context';
import { WorkspaceExplorerContext, type WorkspaceExplorerValue } from './workspace-explorer-context';
import AgentFileRail from './AgentLane/AgentFileRail';
import AgentSidePanel from './AgentLane/AgentSidePanel';
import AgentFileEditorModal from './AgentLane/AgentFileEditorModal';
import WorkspaceFilePalette from './AgentLane/WorkspaceFilePalette';

interface WorkspaceExplorerProps {
  workspaceId: string;
  /**
   * The current surface uses the explorer (Agent, Terminal). False on Lessons
   * and Draw: the chrome, the modal, the palette and the shortcuts go away, and
   * the state (open, width, the editor's file) waits for the way back.
   */
  visible: boolean;
  /** The surfaces, laid out between the rail and the Changes panel. */
  children: ReactNode;
}

/**
 * The workspace page's ONE file explorer, shared by the Agent and Terminal
 * surfaces: the left file-tree rail (or its collapsed reopen strip), the right
 * Changes panel, the in-app editor modal and the Ctrl+P file palette, plus
 * Ctrl+B / Ctrl+P. Mounted by WorkspaceMissionPage INSIDE WorkspaceAgentProvider,
 * so the Changes panel's live diff comes from the one workspace-agent socket.
 *
 * Surfaces drive it through `useWorkspaceExplorer()` and never mount any of the
 * four themselves -- that is what keeps the rail, its width and an open editor
 * in place across a surface switch.
 *
 * The selected folder is NOT held here: it lives in WorkspaceFolderContext on
 * the page, because the Lessons dock reads it too. The rail writes it.
 */
export default function WorkspaceExplorer({ workspaceId, visible, children }: WorkspaceExplorerProps) {
  const isMobile = useIsCompact();
  const { changes } = useWorkspaceAgent();
  const { setSelectedDir } = useWorkspaceFolder();
  const { showTerminal } = useWorkspaceSurface();
  const { showToast } = useToast();
  // The desktop rail is persisted (useAgentRail). On a phone the Explorer is a
  // sheet over the page, so it starts CLOSED every time and its state is never
  // saved: a rail left open on the desktop used to come back as a full-screen
  // layer over the header and the tab bar (CODE-04).
  const rail = useAgentRail(true);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const filesOpen = isMobile ? phoneOpen : rail.open;
  const toggleFilesDesktop = rail.toggle;
  const toggleFiles = useCallback(() => {
    if (isMobile) setPhoneOpen((open) => !open);
    else toggleFilesDesktop();
  }, [isMobile, toggleFilesDesktop]);
  const [changesOpen, setChangesOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [editorFile, setEditorFile] = useState<string | null>(null);
  // Bumped on an in-app file save so the Changes panel re-fetches its diff.
  const [changesRefreshNonce, setChangesRefreshNonce] = useState(0);
  // A file opened from the phone sheet opens the editor; the sheet steps aside.
  const openFile = useCallback((path: string) => {
    setEditorFile(path);
    if (isMobile) setPhoneOpen(false);
  }, [isMobile]);

  const changedCount = changes?.files.length ?? 0;

  // "Open terminal here" on a rail folder: create the terminal over REST in that
  // folder (PROJECT-RELATIVE; the server resolves and checks it), then ask the
  // page to show it. The root ('') is a plain project terminal. A refusal is a
  // toast with its reason: a 400 carries the server's own words.
  const openTerminalHere = useCallback((dir: string) => {
    createProjectTerminal(workspaceId, dir ? { subdir: dir } : {})
      .then((row) => showTerminal(row.id))
      .catch((err: unknown) => {
        const reason = err instanceof ApiError && err.status === 400 && typeof err.body?.error === 'string'
          ? `Could not open a terminal in "${dir}": ${err.body.error}`
          : createErrorMessage(err);
        showToast('error', reason);
      });
  }, [workspaceId, showTerminal, showToast]);
  const toggleChanges = useCallback(() => setChangesOpen((open) => !open), []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);

  // Cmd/Ctrl+P opens the fuzzy file palette (Ctrl+K is the app-global command
  // palette -- keeping them distinct avoids both opening at once); Cmd/Ctrl+B
  // toggles the file rail. Neither is taken from a focused terminal: Ctrl+P is
  // shell history and Ctrl+B the tmux prefix (the IDE's rule, one helper).
  const toggleRail = toggleFiles;
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isTerminalFocusTarget(e.target)) return;
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        toggleRail();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible, toggleRail]);

  const value = useMemo<WorkspaceExplorerValue>(() => ({
    filesOpen,
    toggleFiles,
    changesOpen,
    toggleChanges,
    changedCount,
    openPalette,
  }), [filesOpen, toggleFiles, changesOpen, toggleChanges, changedCount, openPalette]);

  return (
    <WorkspaceExplorerContext.Provider value={value}>
      {/* `hidden` rather than unmounted off-surface: the Terminal surface inside
          stays mounted so its views stay attached. */}
      <div className={visible ? 'flex-1 min-w-0 min-h-0 self-stretch flex items-stretch' : 'hidden'}>
        {visible && (filesOpen ? (
          <AgentFileRail
            workspaceId={workspaceId}
            width={rail.width}
            onWidthChange={rail.setWidth}
            onCollapse={toggleFiles}
            onOpenFile={openFile}
            mobile={isMobile}
            onSelectedDirChange={setSelectedDir}
            onOpenTerminalHere={openTerminalHere}
          />
        ) : isMobile ? null : (
          // No strip on a phone: it cost a 44px column of the transcript for
          // good (CODE-11). The Files toggle in the surface header opens the sheet.
          // Collapsed: a thin always-visible reopen rail where the tree used to be,
          // so the file panel is never lost (the Files toggles + Ctrl+B also
          // reopen it). Click anywhere on the strip to show the files again.
          <button
            type="button"
            onClick={toggleFiles}
            title="Show files (Ctrl+B)"
            aria-label="Show files panel"
            className="shrink-0 self-stretch w-9 coarse:w-11 flex flex-col items-center gap-2.5 pt-2.5 border-r border-line bg-bg text-fg-muted hover:text-fg hover:bg-surface-2 transition-colors active:opacity-70"
          >
            <Icon icon={PanelLeftOpen} />
            <span className="text-cap font-medium [writing-mode:vertical-rl] rotate-180">
              Explorer
            </span>
          </button>
        ))}

        {children}

        {/* Right side panel: live Changes (toggled from a surface's header). */}
        {visible && changesOpen && (
          <AgentSidePanel
            workspaceId={workspaceId}
            liveChanges={changes}
            changedCount={changedCount}
            onEditFile={openFile}
            onClose={() => setChangesOpen(false)}
            changesRefreshNonce={changesRefreshNonce}
            mobile={isMobile}
          />
        )}
      </div>

      {/* In-app file editor modal (opened from Changes / Files / the palette). */}
      {visible && editorFile && (
        <AgentFileEditorModal
          workspaceId={workspaceId}
          filePath={editorFile}
          onClose={() => setEditorFile(null)}
          onSaved={() => setChangesRefreshNonce((n) => n + 1)}
        />
      )}

      {/* Cmd/Ctrl+P fuzzy file palette -> opens the chosen file in the editor.
          Mounted only while open so it resets fresh each time. */}
      {visible && paletteOpen && (
        <WorkspaceFilePalette
          workspaceId={workspaceId}
          onClose={() => setPaletteOpen(false)}
          onPick={openFile}
        />
      )}
    </WorkspaceExplorerContext.Provider>
  );
}
