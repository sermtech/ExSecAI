import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '../components/ui/IconButton';
import { Button } from '../components/ui/Button';
import WorkspacePageHeader, { type WorkspaceSurface, type WorkspaceDrawer } from '../components/workspace/WorkspacePageHeader';
import { useIsCompact } from '../hooks/useIsMobile';
import { useWorkspace } from '../hooks/useWorkspaces';
import WorkspaceOwnerControl from '../components/workspace/WorkspaceOwnerControl';
import WorkspaceScheduleTab from '../components/workspace/WorkspaceScheduleTab';
import WorkspaceRalphDrawer from '../components/workspace/WorkspaceRalphDrawer';
import WorkspaceCouncilDrawer from '../components/workspace/WorkspaceCouncilDrawer';
import ProjectTerminals from '../components/terminals/ProjectTerminals';
import { useWorkspaceAgent } from '../hooks/useWorkspaceAgent';
import WorkspaceLessonPanel from '../components/workspace/lesson/WorkspaceLessonPanel';
// Lazy: pulls the heavy Excalidraw chunk only when the Draw surface is opened.
const WorkspaceDrawPanel = lazy(() => import('../components/workspace/draw/WorkspaceDrawPanel'));
import AgentLane from '../components/workspace/AgentLane/AgentLane';
import { WorkspaceAgentProvider } from '../components/workspace/WorkspaceAgentContext';
import { WorkspaceFolderContext } from '../components/workspace/workspace-folder-context';
import WorkspaceExplorer from '../components/workspace/WorkspaceExplorer';
import WorkspaceExplorerToggles from '../components/workspace/WorkspaceExplorerToggles';
import { WorkspaceSurfaceContext } from '../components/workspace/workspace-surface-context';
import { useSelectedDir } from '../components/files/useSelectedDir';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useWorkspaceRalphCount } from '../components/workspace/useWorkspaceRalphCount';
import { openChatPanel } from '../lib/chat-open';
import { usePageTitle } from '../hooks/usePageTitle';

/**
 * Workspace Mission Control. The workspace is anchored on the live **Agent**
 * surface (chat + inline isolated-task cards + /@ composer); **Terminal** is a
 * sibling surface. Both sit inside the page's ONE WorkspaceExplorer (file rail,
 * Changes panel, editor, Ctrl+P), so switching between them keeps it in place. The old Threads delegation tab was removed --
 * the Agent reuses the same thread engine for its "Run as isolated task" cards,
 * so a separate Threads UI was redundant. Automations + Ralph loops remain as
 * workspace-wide drawers; the header's Chat button opens the global chat panel
 * (there is no floating chat button anywhere).
 */
export default function WorkspaceMissionPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data: workspace, isLoading, isError } = useWorkspace(id);

  // Workspace surface: 'agent' (live agent, default) | 'terminal' | 'lessons' | 'draw'.
  const [surface, setSurface] = useState<WorkspaceSurface>('agent');
  const [rightDrawer, setRightDrawer] = useState<WorkspaceDrawer | null>(null);
  const isCompact = useIsCompact();
  // Folder selected in the file rail ('' = workspace root). Held here, above the
  // surface switcher, because the rail (in WorkspaceExplorer) sets it and the
  // composers -- the Lessons dock's too -- read it to decide where a dropped OS file is saved. Seeded from
  // the same per-workspace store the rail persists to, so a drop still lands in
  // the folder you were working in when the rail is collapsed (its default on
  // phones) and never mounts to report the selection itself. useSelectedDir
  // re-derives on an id change because this page is NOT remounted when the
  // route param changes, so a lazy initializer would keep the previous
  // workspace's folder and drops would land somewhere never selected here.
  // The context exposes the PERSISTING setter, so a write from any consumer
  // survives a reload, not just the rail's own click handler.
  const { selectedDir, selectDir } = useSelectedDir(id);
  const folderValue = useMemo(
    () => ({ selectedDir, setSelectedDir: selectDir }),
    [selectedDir, selectDir],
  );

  // "Show terminal X" from anywhere on the page (workspace-surface-context.ts):
  // switch to Terminal and hold X as the focus request until the user moves to
  // another terminal, then clear it so asking for X again applies again.
  const [termFocus, setTermFocus] = useState<string | null>(null);
  const showTerminal = useCallback((terminalId: string) => {
    setTermFocus(terminalId);
    setSurface('terminal');
  }, []);
  const onTerminalOnScreen = useCallback((terminalId: string | null) => {
    setTermFocus((held) => (held && held !== terminalId ? null : held));
  }, []);
  const surfaceValue = useMemo(() => ({ showTerminal }), [showTerminal]);

  // The automations drawer is modal while open -- its scrim covers the page --
  // so it takes the trap. The Ralph and council drawers own theirs internally.
  const automationsRef = useRef<HTMLDivElement>(null);
  useFocusTrap(automationsRef, rightDrawer === 'automations');

  // Esc closes whichever right drawer is open.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && rightDrawer !== null) setRightDrawer(null);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [rightDrawer]);

  // Called unconditionally (hooks rule); hook accepts undefined and returns 0.
  const ralphCount = useWorkspaceRalphCount(workspace);
  // The shell header and the tab title name the workspace, not "Workspaces" (CODE-09).
  usePageTitle(workspace?.name);

  // The page does NOT wait for the workspace record (CODE-19). Everything below
  // the header needs only the id, so the agent socket, the threads, the file
  // tree and the terminals start loading at once instead of after this one
  // request -- "Loading workspace..." used to hold a cold phone for 8-13 s
  // while nothing else had begun. Only the header's name and the two drawers
  // wait for the record.
  if (isError || !id || (!isLoading && !workspace)) {
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100dvh-6rem)] gap-3">
        <div className="text-note font-semibold text-fg">Workspace not found</div>
        <Button variant="secondary" size="sm" onClick={() => navigate('/workspaces')}>
          Back to Workspaces
        </Button>
      </div>
    );
  }

  const toggleDrawer = (drawer: WorkspaceDrawer) => setRightDrawer(v => v === drawer ? null : drawer);

  return (
    // Lock the workspace to the viewport so there is NO document scroll: the
    // Agent/Terminal panes scroll INTERNALLY, keeping their header + composer
    // pinned. `-mt-*` cancels the Layout Outlet's top padding (full-bleed only
    // cancels left/right/bottom), and a fixed height + overflow-hidden stops the
    // page from growing past the viewport (which previously dragged the control
    // bar + composer off-screen). Mobile subtracts the bottom nav.
    // The margins cancel Layout's content-column padding EXACTLY (px-4 sm:px-5
    // md:px-8, pt-4 md:pt-6, pb 5.5rem below lg / 2rem at lg, as of the calm
    // redesign 2026-10-27), and the height subtracts the 3.25rem header and the
    // phone tab bar (49px). These numbers mirror Layout.tsx and rot with it:
    // re-measure if the shell padding changes. Left uncancelled, the phone
    // document scrolled and the transcript's scroll-to-bottom carried this
    // page's header out of view on load.
    <div className="h-[calc(100svh-3.25rem-3.0625rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-3.25rem)] -mx-4 sm:-mx-5 md:-mx-8 -mt-4 md:-mt-6 -mb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:-mb-8 flex flex-col relative overflow-hidden">
      {/* Slim header. NOT sticky: this container is fixed-height + overflow-hidden
          (no document scroll -- panes scroll internally), so `sticky top-12` would
          push this first child DOWN 48px and overlap the top of the surface
          (clipping the AgentLane header + file rail toolbar). A normal flow row
          sits flush below the app shell's h-12 header. */}
      <WorkspacePageHeader
        name={workspace?.name ?? null}
        color={workspace?.color ?? 'transparent'}
        directory={workspace?.directory ?? ''}
        surface={surface}
        onSurfaceChange={setSurface}
        rightDrawer={rightDrawer}
        onToggleDrawer={toggleDrawer}
        ralphCount={ralphCount}
        onBack={() => navigate('/workspaces')}
        onOpenChat={() => openChatPanel()}
        compact={isCompact}
      />

      {workspace && <WorkspaceOwnerControl workspace={workspace} />}

      {/* Body fills the remaining (now fixed) page height; the panes scroll
          internally. min-h-0 lets the flex children bound instead of growing.
          WorkspaceAgentProvider wraps every surface here (NOT just the Agent
          one) so the one live workspace-agent socket survives switching
          between Agent/Terminal/Space -- no teardown, no duplicate sockets. */}
      <WorkspaceAgentProvider workspaceId={id}>
        <WorkspaceFolderContext.Provider value={folderValue}>
        <WorkspaceSurfaceContext.Provider value={surfaceValue}>
          <div className="flex-1 min-h-0 flex items-stretch">
            {/* The ONE file explorer (rail, Changes, editor, Ctrl+P), shared by the
                Agent and Terminal surfaces so it survives a switch between them.
                Lessons and Draw do not use it; it hides its chrome there and keeps
                the Terminal surface mounted inside. Keyed on the workspace: the
                route is not remounted on a param change, and an editor open on
                one project's path must not reopen that path in the next. */}
            <WorkspaceExplorer key={id} workspaceId={id} visible={surface === 'agent' || surface === 'terminal'}>
              {/* Agent surface: AgentLane takes the main column. Bounded
                  (flex-col min-h-0 overflow-hidden, like the Terminal pane) so the
                  transcript scrolls INTERNALLY -- otherwise the tall chat grows the
                  page and the document scroll carries the control bar off-screen. */}
              {surface === 'agent' && (
                <main className="flex-1 min-w-0 self-stretch flex flex-col min-h-0 overflow-hidden">
                  <AgentLane workspaceId={id} workspaceName={workspace?.name} />
                </main>
              )}

              {/* Terminal surface: this project's terminals. Kept ALWAYS MOUNTED (just
                  hidden when inactive) so the views stay attached across surface
                  switches. Keyed on the workspace: a param-only navigation does not
                  remount the route, and must never show the previous project's shells. */}
              <main className={`flex-1 min-w-0 self-stretch flex-col min-h-0 overflow-hidden ${surface === 'terminal' ? 'flex' : 'hidden'}`}>
                <WorkspaceTerminals
                  key={id}
                  workspaceId={id}
                  isVisible={surface === 'terminal'}
                  focusTerminalId={termFocus}
                  onFocusedTerminalChange={onTerminalOnScreen}
                />
              </main>
            </WorkspaceExplorer>

            {/* Lessons surface: a course rail + data-driven reading page with the
                reused dockable agent panel (AgentDock). */}
            {surface === 'lessons' && (
              <main className="flex-1 min-w-0 self-stretch flex flex-col min-h-0 overflow-hidden">
                <WorkspaceLessonPanel workspaceId={id} />
              </main>
            )}

            {/* Draw surface: a full Excalidraw editor + a rail of saved drawings. */}
            {surface === 'draw' && (
              <main className="flex-1 min-w-0 self-stretch flex min-h-0 overflow-hidden">
                <Suspense fallback={<div className="flex-1 grid place-items-center text-body text-fg-muted">Loading Draw...</div>}>
                  <WorkspaceDrawPanel workspaceId={id} />
                </Suspense>
              </main>
            )}
          </div>
        </WorkspaceSurfaceContext.Provider>
        </WorkspaceFolderContext.Provider>
      </WorkspaceAgentProvider>

      {/* Automations drawer (right slide-over). */}
      {rightDrawer === 'automations' && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 bg-scrim"
          onClick={() => setRightDrawer(null)}
        />
      )}
      <div
        ref={automationsRef}
        role="dialog"
        aria-modal={rightDrawer === 'automations' || undefined}
        aria-labelledby="automations-drawer-title"
        className={`fixed top-[calc(3.25rem+env(safe-area-inset-top))] right-0 bottom-0 w-[320px] z-50 bg-surface border-l border-line flex flex-col transition-transform duration-200 ${rightDrawer === 'automations' ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="h-8 coarse:h-12 flex items-center justify-between px-3 coarse:pr-1 border-b border-line shrink-0">
          <span id="automations-drawer-title" className="text-body font-semibold text-fg">Automations</span>
          <IconButton icon={X} label="Close automations drawer" size="sm" onClick={() => setRightDrawer(null)} />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">
          <WorkspaceScheduleTab workspaceId={id} />
        </div>
      </div>

      {/* Ralph loops drawer (right slide-over) */}
      {workspace && (
        <WorkspaceRalphDrawer
          workspace={workspace}
          open={rightDrawer === 'ralph'}
          onClose={() => setRightDrawer(null)}
        />
      )}

      {/* Councils attached to this workspace (right slide-over) */}
      {workspace && (
        <WorkspaceCouncilDrawer
          workspace={workspace}
          open={rightDrawer === 'councils'}
          onClose={() => setRightDrawer(null)}
        />
      )}
    </div>
  );
}

/**
 * The Terminal surface. Dictation rides the workspace agent socket, which is
 * already open behind this surface (WorkspaceAgentProvider wraps every surface,
 * not just the Agent one) -- no second connection.
 */
function WorkspaceTerminals({ workspaceId, isVisible, focusTerminalId, onFocusedTerminalChange }: {
  workspaceId: string;
  isVisible: boolean;
  focusTerminalId: string | null;
  onFocusedTerminalChange: (terminalId: string | null) => void;
}) {
  const { voiceSocket } = useWorkspaceAgent();
  return (
    <>
      {/* The explorer's Files / Changes toggles, in a slim strip the page owns
          (the shared terminal component is not this page's to edit). Only while
          on screen: the Agent header carries the same toggles meanwhile. */}
      {isVisible && (
        <div className="shrink-0 h-8 coarse:h-12 flex items-center gap-1.5 coarse:gap-2 px-2 border-b border-line bg-bg">
          <WorkspaceExplorerToggles />
        </div>
      )}
      <div className="flex-1 min-h-0 flex flex-col">
        <ProjectTerminals
          workspaceId={workspaceId}
          isVisible={isVisible}
          serverStt={voiceSocket}
          focusTerminalId={focusTerminalId}
          onFocusedTerminalChange={onFocusedTerminalChange}
        />
      </div>
    </>
  );
}
