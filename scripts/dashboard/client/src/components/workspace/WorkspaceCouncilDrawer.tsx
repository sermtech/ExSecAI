import { useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Users, Plus } from 'lucide-react';
import { useCouncils } from '../../hooks/useCouncils';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { loopInWorkspace } from '../../lib/thread-utils';
import { StatusWord } from '../flow/StatusWord';
import type { CouncilSummary } from '../../lib/types';
import type { Workspace } from '../../lib/types/workspace';

/**
 * The councils attached to this workspace, as a right slide-over -- the sibling
 * of WorkspaceRalphDrawer, and built the same way on purpose.
 *
 * NO EventSource. The council list already rides the multiplexed snapshot topic
 * through useCouncils, and this app has a hard six-connection-per-origin budget
 * that a per-drawer stream would spend for nothing: a drawer LISTS councils, it
 * does not follow a deliberation (that is the council page's own stream).
 *
 * Membership is decided by the SHARED loopInWorkspace helper -- the same
 * normalise-and-compare the Ralph drawer uses -- so "inside this workspace"
 * means one thing across the app. An UNATTACHED council (workspaceDir null) is
 * never in any workspace, which is what keeps the personal councils out of here.
 */

interface WorkspaceCouncilDrawerProps {
  workspace: Workspace;
  open: boolean;
  onClose: () => void;
}

export default function WorkspaceCouncilDrawer({ workspace, open, onClose }: WorkspaceCouncilDrawerProps) {
  const navigate = useNavigate();
  const { data: allCouncils } = useCouncils();

  const drawerRef = useRef<HTMLDivElement>(null);

  // A modal slide-over: its scrim covers the page while it is open, so it gets
  // the trap and an Escape, exactly like its Ralph sibling.
  useFocusTrap(drawerRef, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const workspaceCouncils = useMemo(() => {
    if (!allCouncils) return [];
    return allCouncils.filter((c: CouncilSummary) =>
      !!c.workspaceDir && loopInWorkspace(c.workspaceDir, workspace.directory)
    );
  }, [allCouncils, workspace.directory]);

  return (
    <>
      {open && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-header bg-scrim"
          onClick={onClose}
        />
      )}
      {/* Same geometry as the Ralph drawer: fixed to the viewport below the app
          header, above Layout's z-40. */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal={open || undefined}
        aria-labelledby="council-drawer-title"
        className={`fixed top-12 right-0 bottom-0 w-[320px] z-dropdown bg-surface border-l border-line flex flex-col transition-transform duration-200 ${open ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="h-8 coarse:h-12 flex items-center justify-between px-3 coarse:pr-1 border-b border-line shrink-0">
          <h2 id="council-drawer-title" className="text-note font-semibold text-fg">Councils</h2>
          <IconButton icon={X} label="Close councils drawer" size="sm" onClick={onClose} />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {workspaceCouncils.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 px-4 text-center">
              <Users className="w-8 h-8 text-fg-muted" />
              <p className="text-cap text-fg-muted">No councils in this workspace yet.</p>
            </div>
          ) : (
            <div>
              {workspaceCouncils.map((c: CouncilSummary) => (
                <button
                  key={c.id}
                  onClick={() => navigate(`/councils/${c.id}`)}
                  className="w-full min-h-11 text-left px-3 py-2 flex flex-col justify-center gap-0.5 border-b border-line hover:bg-surface-2 transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="text-body text-fg truncate flex-1" title={c.name}>{c.name}</span>
                    <StatusWord status={c.status} className="shrink-0" />
                  </span>
                  <span className="text-mini text-fg-muted font-mono tabular-nums">
                    {c.panelCount} seats · round {c.currentRound || 0}/{c.rounds}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="px-3 py-2 border-t border-line shrink-0">
          {/* The councils page owns the create form, so the workspace is handed
              over in the URL rather than duplicating the flow in a modal. */}
          <Button variant="primary" icon={Plus} fullWidth onClick={() => navigate(`/councils?new=1&dir=${encodeURIComponent(workspace.directory)}`)}>
            New council
          </Button>
        </div>
      </div>
    </>
  );
}
