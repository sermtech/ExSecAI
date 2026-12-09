import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Play, Pause, Square, SkipForward, ArrowUpRight, RotateCcw } from 'lucide-react';
import { useBranchAction, useResetBranch } from '../../hooks/useWorkflows';
import { OverflowMenu, type ListRowAction } from '../ui/OverflowMenu';

interface BranchContextMenuProps {
  branchId: string;
  workflowId: string;
  status: string;
  ralphLoopId?: string | null;
  position: { x: number; y: number };
  onClose: () => void;
}

type BranchAction = { action: 'pause' | 'stop' | 'play' | 'skip' | 'reset'; label: string; icon: typeof Play };

const ACTIONS_BY_STATUS: Record<string, BranchAction[]> = {
  pending: [
    { action: 'play', label: 'Start', icon: Play },
    { action: 'skip', label: 'Skip', icon: SkipForward },
  ],
  running: [
    { action: 'pause', label: 'Pause', icon: Pause },
    { action: 'stop', label: 'Stop', icon: Square },
  ],
  paused: [
    { action: 'play', label: 'Resume', icon: Play },
    { action: 'stop', label: 'Stop', icon: Square },
    { action: 'skip', label: 'Skip', icon: SkipForward },
    { action: 'reset', label: 'Reset', icon: RotateCcw },
  ],
  failed: [
    { action: 'play', label: 'Retry', icon: Play },
    { action: 'skip', label: 'Skip', icon: SkipForward },
    { action: 'reset', label: 'Reset', icon: RotateCcw },
  ],
  stopped: [
    { action: 'play', label: 'Restart', icon: Play },
    { action: 'skip', label: 'Skip', icon: SkipForward },
    { action: 'reset', label: 'Reset', icon: RotateCcw },
  ],
  halted: [
    { action: 'play', label: 'Resume', icon: Play },
    { action: 'skip', label: 'Skip', icon: SkipForward },
  ],
  complete: [
    { action: 'play', label: 'Replay', icon: Play },
    { action: 'reset', label: 'Reset', icon: RotateCcw },
  ],
};

/**
 * The ONE place a branch action is executed and a loop link followed, shared by
 * the right-click menu below and the touch path (`BranchActionsOverflow`).
 */
function useBranchActionRunner(workflowId: string, branchId: string) {
  const navigate = useNavigate();
  const branchAction = useBranchAction();
  const resetBranch = useResetBranch();
  return {
    run(action: BranchAction['action']) {
      if (action === 'reset') resetBranch.mutate({ wfId: workflowId, branchId });
      else branchAction.mutate({ action, wfId: workflowId, branchId });
    },
    openLoop(loopId: string, tab: 'prd' | 'output') {
      localStorage.setItem('ralphLoops.tab', tab);
      navigate(`/ralph-loops/${loopId}`);
    },
  };
}

/**
 * Touch path for the branch context menu. iOS never sends `contextmenu` from a
 * tap, so the right-click menu alone left every branch action unreachable on a
 * phone. This is the same action list, behind a named "..." button that the
 * node's panel shows. Renders nothing when the branch has no actions and no loop.
 */
export function BranchActionsOverflow({ branchId, workflowId, status, ralphLoopId }: {
  branchId: string;
  workflowId: string;
  status: string;
  ralphLoopId?: string | null;
}) {
  const { run, openLoop } = useBranchActionRunner(workflowId, branchId);
  const actions: ListRowAction[] = (ACTIONS_BY_STATUS[status] || []).map(a => ({
    label: a.label,
    icon: a.icon,
    danger: a.action === 'stop',
    onSelect: () => run(a.action),
  }));
  if (ralphLoopId) {
    actions.push(
      { label: 'Open loop', icon: ArrowUpRight, onSelect: () => openLoop(ralphLoopId, 'prd') },
      { label: 'Open output', icon: ArrowUpRight, onSelect: () => openLoop(ralphLoopId, 'output') },
    );
  }
  return <OverflowMenu label={`branch ${branchId}`} actions={actions} />;
}

export default function BranchContextMenu({ branchId, workflowId, status, ralphLoopId, position, onClose }: BranchContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { run, openLoop } = useBranchActionRunner(workflowId, branchId);
  const actions = ACTIONS_BY_STATUS[status] || [];

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [onClose]);

  if (actions.length === 0 && !ralphLoopId) return null;

  return (
    <div
      ref={ref}
      className="fixed z-dropdown min-w-[140px] rounded-lg border border-line bg-surface shadow-lg py-1"
      style={{ left: position.x, top: position.y }}
    >
      <div className="px-3 py-1 text-micro font-mono text-fg-muted border-b border-line mb-1 truncate">
        {branchId}
      </div>
      {actions.map(({ action, label, icon: Icon }) => (
        <button
          key={action}
          onClick={() => { run(action); onClose(); }}
          className="flex items-center gap-2 w-full px-3 py-1.5 text-xs coarse:min-h-11 hover:bg-surface-2 transition-colors active:opacity-70"
        >
          <Icon className={`w-3.5 h-3.5 ${action === 'stop' ? 'text-err' : 'text-fg-muted'}`} />
          <span className={action === 'stop' ? 'text-err' : 'text-fg'}>{label}</span>
        </button>
      ))}
      {ralphLoopId && (
        <>
          {actions.length > 0 && (
            <div className="border-t border-line my-1" />
          )}
          <button onClick={() => { openLoop(ralphLoopId, 'prd'); onClose(); }}
            className="flex items-center gap-2 w-full px-3 py-1.5 text-xs coarse:min-h-11 hover:bg-surface-2 transition-colors active:opacity-70">
            <ArrowUpRight className="w-3.5 h-3.5 text-fg-muted" />
            <span className="text-fg">Open loop</span>
          </button>
          <button onClick={() => { openLoop(ralphLoopId, 'output'); onClose(); }}
            className="flex items-center gap-2 w-full px-3 py-1.5 text-xs coarse:min-h-11 hover:bg-surface-2 transition-colors active:opacity-70">
            <ArrowUpRight className="w-3.5 h-3.5 text-fg-muted" />
            <span className="text-fg">Open output</span>
          </button>
        </>
      )}
    </div>
  );
}
