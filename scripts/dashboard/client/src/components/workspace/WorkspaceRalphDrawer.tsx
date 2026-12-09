import { useEffect, useMemo, lazy, Suspense, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Repeat2, Plus } from 'lucide-react';
import { useRalphLoops } from '../../hooks/useRalphLoops';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { loopInWorkspace } from '../../lib/thread-utils';
import { StatusWord } from '../flow/StatusWord';
import type { RalphLoop } from '../../lib/types';
import type { Workspace } from '../../lib/types/workspace';

const NewLoopFlow = lazy(() => import('../ralph/NewLoopFlow').then(m => ({ default: m.NewLoopFlow })));

interface WorkspaceRalphDrawerProps {
  workspace: Workspace;
  open: boolean;
  onClose: () => void;
}

export default function WorkspaceRalphDrawer({ workspace, open, onClose }: WorkspaceRalphDrawerProps) {
  const navigate = useNavigate();
  const { data: allLoops } = useRalphLoops();
  const [showNewLoop, setShowNewLoop] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);

  // The drawer is a modal slide-over -- its scrim covers the page -- so it gets
  // the trap, but only while it is open AND the New Loop wizard on top of it is
  // not, since that wizard is a second modal layer with its own trap.
  useFocusTrap(drawerRef, open && !showNewLoop);

  // Escape closes, matching the scrim. A drawer only lists things; there is
  // nothing here to lose.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !showNewLoop) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, showNewLoop, onClose]);

  const workspaceLoops = useMemo(() => {
    if (!allLoops) return [];
    return allLoops.filter((loop: RalphLoop) =>
      loopInWorkspace(loop.directory || '', workspace.directory)
    );
  }, [allLoops, workspace.directory]);

  return (
    <>
      {open && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-header bg-scrim"
          onClick={onClose}
        />
      )}
      {/* Fixed to the viewport (not the page flow) so the drawer overlays the
          full height regardless of document scroll. Below the app header
          (top-12); z above Layout's z-40 header. */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal={open || undefined}
        aria-labelledby="ralph-drawer-title"
        className={`fixed top-12 right-0 bottom-0 w-[320px] z-dropdown bg-surface border-l border-line flex flex-col transition-transform duration-200 ${open ? 'translate-x-0' : 'translate-x-full'}`}
      >
        {/* Header */}
        <div className="h-8 coarse:h-12 flex items-center justify-between px-3 coarse:pr-1 border-b border-line shrink-0">
          <h2 id="ralph-drawer-title" className="text-note font-semibold text-fg">Ralph loops</h2>
          <IconButton icon={X} label="Close Ralph loops drawer" size="sm" onClick={onClose} />
        </div>

        {/* Loop list */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {workspaceLoops.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 px-4 text-center">
              <Repeat2 className="w-8 h-8 text-fg-muted" />
              <p className="text-cap text-fg-muted">No loops in this workspace yet.</p>
            </div>
          ) : (
            <div>
              {workspaceLoops.map((loop: RalphLoop) => (
                <button
                  key={loop.id}
                  onClick={() => navigate(`/ralph-loops/${loop.id}`)}
                  className="w-full min-h-11 text-left px-3 py-2 flex flex-col justify-center gap-0.5 border-b border-line hover:bg-surface-2 transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="text-body text-fg truncate flex-1" title={loop.name}>{loop.name}</span>
                    <StatusWord status={loop.status} className="shrink-0" />
                  </span>
                  <span className="text-mini text-fg-muted">
                    {loop.mode || 'prd'} <span aria-hidden>&middot;</span>{' '}
                    <span className="font-mono tabular-nums">iter {loop.currentIteration || 0}/{loop.maxIterations}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-3 py-2 border-t border-line shrink-0">
          <Button variant="primary" icon={Plus} fullWidth onClick={() => setShowNewLoop(true)}>
            New loop
          </Button>
        </div>
      </div>

      {showNewLoop && (
        <Suspense fallback={null}>
          <NewLoopFlow
            onClose={() => setShowNewLoop(false)}
            defaultDirectory={workspace.directory}
          />
        </Suspense>
      )}
    </>
  );
}

