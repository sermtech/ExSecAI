import { GitCompare, X } from 'lucide-react';
import AgentChangesPanel from './AgentChangesPanel';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import type { ThreadDiff } from '../../../lib/types/thread';

/**
 * The workspace explorer's right-hand side panel (WorkspaceExplorer, shared by
 * the Agent and Terminal surfaces): the live, revertable workspace
 * Changes diff. File browsing moved to the persistent left rail (AgentFileRail),
 * so this panel is Changes-only. Selecting a file's Edit affordance opens it in
 * the in-app editor modal (onEditFile).
 */

interface AgentSidePanelProps {
  workspaceId: string;
  liveChanges: ThreadDiff | null;
  changedCount: number;
  onEditFile: (path: string) => void;
  onClose: () => void;
  /** Bumped to force the Changes panel to re-fetch (e.g. after an in-app save). */
  changesRefreshNonce?: number;
  /** On phones the panel becomes a full-screen overlay instead of a 400px column. */
  mobile?: boolean;
}

export default function AgentSidePanel({
  workspaceId, liveChanges, changedCount, onEditFile, onClose, changesRefreshNonce, mobile = false,
}: AgentSidePanelProps) {

  const rootClass = mobile
    ? 'fixed inset-0 top-[calc(3.25rem+env(safe-area-inset-top))] z-50 bg-bg flex flex-col min-h-0'
    : 'w-[400px] shrink-0 border-l border-line bg-surface flex flex-col min-h-0 self-stretch';

  return (
    <div className={rootClass}>
      {/* Header */}
      <div className="shrink-0 h-11 coarse:h-12 flex items-center gap-2 pl-4 pr-2 border-b border-line">
        <Icon icon={GitCompare} size="sm" className="text-fg-muted" />
        <span className="text-body font-semibold text-fg">Changes</span>
        {changedCount > 0 && (
          <span className="font-mono tabular-nums text-cap text-fg-muted">{changedCount}</span>
        )}
        <div className="flex-1" />
        <IconButton icon={X} label="Close panel" size="sm" onClick={onClose} />
      </div>

      {/* Body */}
      <AgentChangesPanel workspaceId={workspaceId} liveChanges={liveChanges} onEditFile={onEditFile} refreshNonce={changesRefreshNonce} />
    </div>
  );
}
