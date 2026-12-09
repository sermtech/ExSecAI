import { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Panel, Group, Separator, useDefaultLayout } from 'react-resizable-panels';
import { Code2, FileText, Monitor, SquareSplitHorizontal, SquareSplitVertical } from 'lucide-react';
import FileTreePanel from '../components/files/FileTreePanel';
import FileViewerPanel from '../components/files/FileViewerPanel';
import type { FileDragPayload } from '../components/files/dragPayload';
import IdeProjectTabs from '../components/ide/IdeProjectTabs';
import IdeSidebar from '../components/ide/IdeSidebar';
import IdeStatusBar from '../components/ide/IdeStatusBar';
import IdeTerminalPanel from '../components/ide/IdeTerminalPanel';
import CreateWorkspaceDialog from '../components/workspace/CreateWorkspaceDialog';
import IdeRail, { type RailItem } from '../components/ide/IdeRail';
import { useProjectTerminals } from '../components/terminals/useProjectTerminals';
import { useInternalFileDrag } from '../components/ide/useInternalFileDrag';
import {
  terminalRailStatus, editorRailStatus, explorerRailStatus,
  COLLAPSED_RAIL_PX, COLLAPSED_STRIP_PX,
} from '../components/ide/ide-layout';
import { useIdeLayout } from '../hooks/useIdeLayout';
import { useIdeEditors } from '../hooks/useIdeEditors';
import SplitGroup from '../components/ide/SplitGroup';
import type { SplitLeaf } from '../lib/split-tree';
import { useWorkspaces } from '../hooks/useWorkspaces';
import { useIsCompact } from '../hooks/useIsMobile';
import { useToast } from '../hooks/useToast';
import { useSharedChatSocket } from '../hooks/useSharedChatSocket';
import { dragScopeRefusal } from '../lib/composer-drop';
import type { VoiceSocket } from '../hooks/useVoiceSession';
import type { Workspace } from '../lib/types/workspace';
import '../components/ide/ide-theme.css';

const LAST_WS_KEY = 'ide.lastWorkspace';

/**
 * /ide -- the VSCode-style workspace IDE (mock A): project tabs strip, left
 * sessions sidebar, center editor over a bottom terminal panel, right file
 * explorer, blue status bar.
 *
 * The page fills its column: Layout gives the /ide route an unpadded,
 * flex-column content wrapper, so this is `flex-1 min-h-0` and does no viewport
 * arithmetic. It used to be `h-[calc(100dvh-6rem)]` with negative margins, which
 * left 24px of dead space above and below (the wrapper's padding-top was never
 * cancelled, and 6rem over-reserved for chrome that costs 72px).
 *
 * Workspace selection lives in the URL (/ide/:id) with a localStorage
 * fallback. React Router does NOT remount this page when only the param
 * changes, so everything per-workspace lives in <IdeWorkspace key={id}> --
 * the keyed remount re-derives useOpenFiles' initializer-based state and
 * reloads the new project's terminals from the server.
 */
export default function IdePage() {
  const { id: paramId } = useParams();
  const navigate = useNavigate();
  const { data: workspaces, isLoading } = useWorkspaces();
  const [showNewProject, setShowNewProject] = useState(false);

  const list = useMemo(() => workspaces ?? [], [workspaces]);

  // Pure derivation each render: valid param > stored last > first workspace.
  const workspaceId = useMemo(() => {
    if (paramId && list.some(w => w.id === paramId)) return paramId;
    let stored: string | null = null;
    try { stored = localStorage.getItem(LAST_WS_KEY); } catch { /* ignore */ }
    if (stored && list.some(w => w.id === stored)) return stored;
    return list[0]?.id ?? null;
  }, [paramId, list]);

  // Write-through so the next bare /ide visit lands on the same project.
  useEffect(() => {
    if (!workspaceId) return;
    try { localStorage.setItem(LAST_WS_KEY, workspaceId); } catch { /* ignore */ }
  }, [workspaceId]);

  const handleCreated = useCallback((ws: Workspace) => {
    navigate(`/ide/${ws.id}`);
  }, [navigate]);

  const workspace = list.find(w => w.id === workspaceId) ?? null;

  return (
    <div className="ide-root flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden">
      <IdeProjectTabs
        workspaces={list}
        activeId={workspaceId}
        onSelect={(id) => navigate(`/ide/${id}`)}
        onNewProject={() => setShowNewProject(true)}
      />

      {isLoading && !workspace && (
        <div className="flex-1 flex items-center justify-center text-body text-[var(--ide-text-dim)]">
          Loading projects...
        </div>
      )}

      {!isLoading && list.length === 0 && (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-6">
          <Code2 className="w-10 h-10 text-[var(--ide-text-faint)]" />
          <p className="text-note text-[var(--ide-text)]">No projects yet</p>
          <p className="text-cap text-[var(--ide-text-dim)]">Open any folder as a project to get an editor, terminals, and a file explorer.</p>
          <button
            onClick={() => setShowNewProject(true)}
            className="mt-1 px-4 py-1.5 text-body rounded transition-transform duration-100 active:scale-[0.97] coarse:min-h-11"
            style={{ background: 'var(--ide-accent)', color: 'var(--ide-statusbar-fg)' }}
          >
            Create your first project
          </button>
        </div>
      )}

      {workspace && <IdeWorkspace key={workspace.id} workspace={workspace} />}

      {/* The app's one create flow (CODE-33): the IDE had its own dark dialog
          that made the same workspace with fewer fields. */}
      {showNewProject && (
        <CreateWorkspaceDialog onClose={() => setShowNewProject(false)} onCreated={handleCreated} />
      )}
    </div>
  );
}

// --- Per-workspace surface (remounted per workspace via key) ---

type MobileSurface = 'editor' | 'terminal' | 'files';

function IdeWorkspace({ workspace }: { workspace: Workspace }) {
  const isCompact = useIsCompact();
  const { showToast } = useToast();
  const openFilesState = useIdeEditors(workspace.id);
  const terminals = useProjectTerminals(workspace.id);
  const { dispatch: termDispatch } = terminals;
  const [mobileSurface, setMobileSurface] = useState<MobileSurface>('editor');
  const { panelPos, togglePanelPos, sidebar, tree, terminal } = useIdeLayout();
  const [reveal, setReveal] = useState<{ group: 'terminals' | 'editors'; nonce: number } | null>(null);

  // Voice transport for terminal dictation -- built EXACTLY like ChatPanel's
  // serverSttProps, captureClaim included: omitting it type-checks against a
  // hand-rolled object and silently breaks capture arbitration, which is why
  // the memo is typed as VoiceSocket.
  const {
    startStt, stopStt, sendAudioBinary, sttPeek, sttResult, isConnected,
    checkTurn, turnVerdict, captureClaim,
  } = useSharedChatSocket();
  const serverStt = useMemo<VoiceSocket>(() => ({
    startStt, stopStt, sendAudioBinary, sttPeek, sttResult, isConnected,
    checkTurn, turnVerdict, captureClaim,
  }), [startStt, stopStt, sendAudioBinary, sttPeek, sttResult, isConnected, checkTurn, turnVerdict, captureClaim]);

  // Editor drop target: an internal same-workspace drag opens the file.
  const openFile = openFilesState.openFile;
  const handleEditorDrop = useCallback((payload: FileDragPayload) => {
    const refusal = dragScopeRefusal(payload, { kind: 'workspace', workspaceId: workspace.id });
    if (refusal) {
      showToast('error', refusal);
      return;
    }
    if (payload.type === 'directory') {
      showToast('error', 'Folders cannot be opened in the editor.');
      return;
    }
    openFile({ path: payload.path, name: payload.name });
  }, [workspace.id, openFile, showToast]);
  const editorDrag = useInternalFileDrag(handleEditorDrop);

  // Sidebar terminal click focuses the bottom panel's tab (same lifted state).
  const selectTerminal = useCallback((id: string) => {
    termDispatch({ type: 'setActive', id });
    setMobileSurface('terminal');
  }, [termDispatch]);

  const hLayout = useDefaultLayout({ id: 'ide-h', storage: localStorage, panelIds: ['ide-sidebar', 'ide-center', 'ide-tree'] });
  // Per position: a 30% height below the editor and a 30% width beside it are
  // different preferences, and the user sets each by dragging.
  const vLayout = useDefaultLayout({ id: `ide-v-${panelPos}`, storage: localStorage, panelIds: ['ide-editor', 'ide-terms'] });

  const renderEditorGroup = useCallback((leaf: SplitLeaf<string>) => {
    const groupFiles = openFilesState.filesFor(leaf);
    const groupActive = groupFiles.find(f => f.path === leaf.activeTabId) ?? null;
    return (
      <div
        key={leaf.id}
        data-testid="ide-editor-group"
        data-focused={String(leaf.id === openFilesState.layout.focusedLeafId)}
        onPointerDownCapture={() => openFilesState.focusGroup(leaf.id)}
        className="h-full min-h-0"
        style={leaf.id === openFilesState.layout.focusedLeafId
          ? { boxShadow: 'inset 0 1px 0 var(--ide-accent)' }
          : undefined}
      >
        <FileViewerPanel
          openFiles={groupFiles}
          activeFile={groupActive}
          activeFilePath={leaf.activeTabId}
          closeFile={(path) => openFilesState.closeInGroup(leaf.id, path)}
          updateFile={openFilesState.updateFile}
          setActiveFile={(path) => openFilesState.setActiveInGroup(leaf.id, path)}
          workspaceId={workspace.id}
          actions={
            <>
              <button
                onClick={() => openFilesState.split('row')}
                disabled={!openFilesState.canSplit}
                className="p-1.5 coarse:min-w-11 coarse:min-h-11 coarse:inline-flex coarse:items-center coarse:justify-center relative before:absolute before:content-[''] before:-inset-px text-fg-2 hover:text-fg hover:bg-[var(--nav-hover-bg)] rounded transition-press disabled:opacity-30 disabled:cursor-not-allowed duration-100 active:scale-[0.97]"
                title="Split editor right"
                aria-label="Split editor right"
              >
                <SquareSplitHorizontal className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => openFilesState.split('column')}
                disabled={!openFilesState.canSplit}
                className="p-1.5 coarse:min-w-11 coarse:min-h-11 coarse:inline-flex coarse:items-center coarse:justify-center relative before:absolute before:content-[''] before:-inset-px text-fg-2 hover:text-fg hover:bg-[var(--nav-hover-bg)] rounded transition-press disabled:opacity-30 disabled:cursor-not-allowed duration-100 active:scale-[0.97]"
                title="Split editor down"
                aria-label="Split editor down"
              >
                <SquareSplitVertical className="w-3.5 h-3.5" />
              </button>
            </>
          }
        />
      </div>
    );
  }, [openFilesState, workspace.id]);

  const editorSurface = (
    <div className="h-full flex flex-col relative min-h-0" {...editorDrag.dragProps}>
      {openFilesState.openFiles.length > 0 ? (
        <SplitGroup
          node={openFilesState.layout.root}
          storagePrefix={`ide-editors:${workspace.id}`}
          renderLeaf={renderEditorGroup}
        />
      ) : (
        <div
          className="flex-1 flex flex-col items-center justify-center gap-2 text-center"
          style={{ background: 'var(--ide-editor-bg)' }}
        >
          <FileText className="w-8 h-8 text-[var(--ide-text-faint)]" />
          <p className="text-body text-[var(--ide-text-dim)]">No editor open</p>
          <p className="text-cap text-[var(--ide-text-faint)]">
            {isCompact ? 'Pick a file under Files to open it here' : 'Pick a file in the Explorer, or drag one here to open it'}
          </p>
        </div>
      )}
      {editorDrag.dragOver && (
        <div
          className="absolute inset-2 z-raised pointer-events-none flex items-center justify-center rounded-md text-note"
          style={{
            border: '2px dashed var(--ide-accent)',
            background: 'var(--ide-accent-wash)',
            color: 'var(--ide-accent-text)',
          }}
        >
          Drop to open in editor
        </div>
      )}
    </div>
  );

  const terminalSurface = (visible: boolean, chrome?: boolean) => (
    <IdeTerminalPanel
      terminals={terminals}
      isVisible={visible}
      serverStt={serverStt}
      pos={chrome ? panelPos : undefined}
      collapsed={chrome ? terminal.collapsed : false}
      onExpand={chrome ? terminal.expand : undefined}
      onCollapse={chrome ? terminal.toggle : undefined}
      onTogglePos={chrome ? togglePanelPos : undefined}
    />
  );

  const revealInSidebar = useCallback((group: 'terminals' | 'editors') => {
    setReveal(prev => ({ group, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const leftRailItems: RailItem[] = [
    {
      kind: 'terminals',
      status: terminalRailStatus(terminals.ordered),
      onClick: () => { sidebar.expand(); revealInSidebar('terminals'); },
    },
    {
      kind: 'editors',
      status: editorRailStatus(openFilesState.openFiles),
      onClick: () => { sidebar.expand(); revealInSidebar('editors'); },
    },
  ];
  const rightRailItems: RailItem[] = [
    { kind: 'explorer', status: explorerRailStatus(), onClick: tree.expand },
  ];

  // On a phone a file picked under Files opens on the Editor segment; staying
  // on Files after the tap read as "nothing happened" (CODE-13).
  const openFromTree = useCallback((file: Parameters<typeof openFile>[0]) => {
    openFile(file);
    if (isCompact) setMobileSurface('editor');
  }, [openFile, isCompact]);

  const filesSurface = (
    <FileTreePanel
      workspaceId={workspace.id}
      onFileOpen={openFromTree}
      onCollapse={tree.toggle}
      collapseTitle="Collapse (Ctrl+Alt+B)"
      collapseSide="right"
    />
  );

  const statusBar = (panes?: boolean) => (
    <IdeStatusBar
      workspaceName={workspace.name}
      directory={workspace.directory}
      terminalCount={terminals.ordered.length}
      activeFilePath={openFilesState.activeFilePath}
      isDirty={!!openFilesState.activeFile?.isDirty}
      panes={panes ? {
        sidebarCollapsed: sidebar.collapsed,
        treeCollapsed: tree.collapsed,
        panelCollapsed: terminal.collapsed,
        onToggleSidebar: sidebar.toggle,
        onToggleTree: tree.toggle,
        onTogglePanel: terminal.toggle,
      } : undefined}
    />
  );

  if (isCompact) {
    // Calm segmented control (2026-10-27): the active segment is lifted onto the
    // island's selection grey, never filled with the accent; aria-pressed names it.
    const tabBtn = (surface: MobileSurface, label: string) => (
      <button
        key={surface}
        onClick={() => setMobileSurface(surface)}
        aria-pressed={mobileSurface === surface}
        className="flex-1 h-8 coarse:min-h-11 rounded-md text-body transition-press duration-100 active:scale-[0.97]"
        style={mobileSurface === surface ? {
          color: 'var(--ide-text-bright)',
          background: 'var(--ide-list-inactive-sel)',
          fontWeight: 600,
        } : { color: 'var(--ide-text-dim)' }}
      >
        {label}
      </button>
    );
    // The Terminal segment gives the terminal every row it can (CODE-12): the
    // note and the status bar go while it is on screen (171px of terminal was
    // left under eight rows of chrome on a 393px phone).
    const onTerminal = mobileSurface === 'terminal';
    return (
      <>
        <div className="shrink-0 flex flex-col gap-2 px-3 pt-3 pb-2" style={{ borderBottom: '1px solid var(--ide-border)' }}>
          {/* Say plainly what the phone form gives up. */}
          {!onTerminal && <p
            className="flex items-start gap-2 px-3 py-2 rounded-lg text-cap"
            style={{ background: 'var(--ide-sidebar-bg)', color: 'var(--ide-text-dim)' }}
          >
            <Monitor aria-hidden className="w-3.5 h-3.5 mt-px shrink-0" style={{ color: 'var(--ide-accent-text)' }} />
            <span>Split editors and multi-pane terminals are better on desktop. Here: one terminal at a time with the key bar.</span>
          </p>}
          <div
            role="group"
            aria-label="IDE surface"
            className="flex gap-0.5 p-0.5 rounded-lg"
            style={{ background: 'var(--ide-sidebar-bg)', border: '1px solid var(--ide-border)' }}
          >
            {tabBtn('files', 'Files')}
            {tabBtn('editor', 'Editor')}
            {tabBtn('terminal', 'Terminal')}
          </div>
        </div>
        {/* All three surfaces stay MOUNTED; switching only toggles visibility so
            the terminals never lose their PTYs. (The pb-3 that cleared the chat
            FAB went with the FAB, 2026-10-27.) */}
        <div className="flex-1 min-h-0 relative min-w-0">
          <div className="h-full" style={{ display: mobileSurface === 'editor' ? 'block' : 'none' }}>
            {editorSurface}
          </div>
          <div className="h-full" style={{ display: mobileSurface === 'terminal' ? 'block' : 'none' }}>
            {terminalSurface(mobileSurface === 'terminal')}
          </div>
          <div className="h-full" style={{ display: mobileSurface === 'files' ? 'block' : 'none' }}>
            {filesSurface}
          </div>
        </div>
        {!onTerminal && statusBar()}
      </>
    );
  }

  const vSeparator = 'w-[3px] bg-[var(--ide-border)] hover:bg-[var(--ide-accent)] transition-colors';
  const hSeparator = 'h-[3px] bg-[var(--ide-border)] hover:bg-[var(--ide-accent)] transition-colors';

  return (
    <>
      <div className="flex-1 min-h-0 min-w-0">
        <Group orientation="horizontal" defaultLayout={hLayout.defaultLayout} onLayoutChanged={hLayout.onLayoutChanged}>
          <Panel
            id="ide-sidebar"
            defaultSize="16%"
            minSize="10%"
            maxSize="30%"
            collapsible
            collapsedSize={COLLAPSED_RAIL_PX}
            panelRef={sidebar.ref}
            onResize={sidebar.onResize}
          >
            {sidebar.collapsed ? (
              <IdeRail side="left" items={leftRailItems} />
            ) : (
              <IdeSidebar
                terminals={terminals.ordered}
                activeTerminalId={terminals.state?.activeId ?? null}
                onSelectTerminal={selectTerminal}
                openFiles={openFilesState.openFiles}
                activeFilePath={openFilesState.activeFilePath}
                onSelectFile={openFilesState.setActiveFile}
                onCloseFile={openFilesState.closeFile}
                onCollapse={sidebar.toggle}
                reveal={reveal}
              />
            )}
          </Panel>
          <Separator className={vSeparator} />
          <Panel id="ide-center" minSize="30%">
            {/* ONE Group whose orientation flips: the element tree is identical
                either way, so moving the panel never remounts a TerminalView. */}
            <Group
              orientation={panelPos === 'right' ? 'horizontal' : 'vertical'}
              defaultLayout={vLayout.defaultLayout}
              onLayoutChanged={vLayout.onLayoutChanged}
            >
              <Panel id="ide-editor" minSize="20%">
                {editorSurface}
              </Panel>
              <Separator className={panelPos === 'right' ? vSeparator : hSeparator} />
              <Panel
                id="ide-terms"
                defaultSize="30%"
                minSize="10%"
                collapsible
                collapsedSize={COLLAPSED_STRIP_PX}
                panelRef={terminal.ref}
                onResize={terminal.onResize}
              >
                {terminalSurface(true, true)}
              </Panel>
            </Group>
          </Panel>
          <Separator className={vSeparator} />
          <Panel
            id="ide-tree"
            defaultSize="18%"
            minSize="12%"
            maxSize="40%"
            collapsible
            collapsedSize={COLLAPSED_RAIL_PX}
            panelRef={tree.ref}
            onResize={tree.onResize}
          >
            {tree.collapsed ? <IdeRail side="right" items={rightRailItems} /> : filesSurface}
          </Panel>
        </Group>
      </div>
      {statusBar(true)}
    </>
  );
}
