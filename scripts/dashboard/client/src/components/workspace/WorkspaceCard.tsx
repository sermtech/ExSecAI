import { useNavigate } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { OverflowMenu } from '../ui/OverflowMenu';
import { HOVER_REVEAL } from '../ui/touch';
import type { Workspace } from '../../lib/types/workspace';
import type { WorkspaceActivity } from '../../hooks/useWorkspaceActivity';
import WorkspaceActivityBadge from './WorkspaceActivityBadge';
import { timeAgo } from '../../lib/format';

/**
 * One workspace on /workspaces, drawn as a list ROW (calm redesign 2026-10-27:
 * hairline-separated rows instead of a card grid with coloured top strips). The
 * workspace colour survives as a small dot beside the name. The whole row opens
 * it -- through the name button, whose `after:` layer stretches over the row --
 * and Remove lives in a named "..." menu that sits above that layer. With a
 * mouse the "..." shows on row hover or focus; on touch it is always drawn
 * (Rule H4: Remove was once a hover-only icon, unreachable by a finger).
 */
export default function WorkspaceCard({ workspace, onDelete, activity }: {
  workspace: Workspace;
  onDelete: () => void;
  activity?: WorkspaceActivity;
}) {
  const navigate = useNavigate();
  // Short and relative in the row ("2d ago"); the full date stays in the
  // title. "10/27/2026" took the room a phone needs for the name (CODE-32).
  const opened = new Date(workspace.lastOpenedAt).toLocaleDateString();
  const openedAgo = timeAgo(workspace.lastOpenedAt);

  return (
    <div className="group relative flex items-center gap-3 min-h-11 coarse:min-h-14 px-3 py-1.5 hover:bg-surface-2 transition-colors">
      <span
        aria-hidden
        data-testid="workspace-color-dot"
        className="shrink-0 w-2 h-2 rounded-full"
        style={{ backgroundColor: workspace.color }}
      />
      <button
        type="button"
        aria-label={`Open ${workspace.name}`}
        onClick={() => navigate(`/workspaces/${workspace.id}`)}
        className="min-w-0 flex-1 flex flex-col text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
      >
        <span className="text-body font-medium text-fg truncate" title={workspace.name}>{workspace.name}</span>
        <span className="text-mini text-fg-muted font-mono truncate" title={workspace.directory}>
          {workspace.directory}
        </span>
      </button>

      <WorkspaceActivityBadge activity={activity} />

      <span className="shrink-0 text-mini text-fg-muted font-mono tabular-nums" title={`Last opened ${opened}`}>
        <span className="sr-only">Last opened </span>{openedAgo}
      </span>

      {/* Above the stretched open layer, so the menu is its own target. */}
      <div className={`relative z-sticky shrink-0 ${HOVER_REVEAL}`}>
        <OverflowMenu
          label={workspace.name}
          size="sm"
          actions={[{ label: 'Remove from list', icon: Trash2, onSelect: onDelete, danger: true }]}
        />
      </div>
    </div>
  );
}
