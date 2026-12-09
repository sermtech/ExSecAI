import { Route, Crosshair, Search, Copy } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { MENU_ROW } from '../ui/OverflowMenu';

interface NodeActionsMenuProps {
  /** Position inside the canvas container, already clamped. */
  x: number;
  y: number;
  nodeId: string;
  nodeName: string;
  onSetPath?: (id: string, name: string) => void;
  onFocus?: (id: string) => void;
  onFindSimilar?: (query: string) => void;
  onClose: () => void;
}

/**
 * Quick actions on one graph node (C-318). A mouse opens it with a right-click,
 * a finger with touch-and-hold (`node-long-press.ts`); the entity panel carries
 * the same actions for anyone who finds neither gesture.
 */
export default function NodeActionsMenu({ x, y, nodeId, nodeName, onSetPath, onFocus, onFindSimilar, onClose }: NodeActionsMenuProps) {
  const items = [
    { label: 'Set path start', icon: Route, run: () => onSetPath?.(nodeId, nodeName) },
    { label: 'Focus here', icon: Crosshair, run: () => onFocus?.(nodeId) },
    { label: 'Find similar', icon: Search, run: () => onFindSimilar?.(nodeName) },
    { label: 'Copy name', icon: Copy, run: () => { navigator.clipboard?.writeText(nodeName).catch(() => {}); } },
  ];
  return (
    <div
      role="menu"
      aria-label={`Actions for ${nodeName}`}
      className="absolute z-dropdown bg-surface border border-line rounded-lg shadow-lg py-1 min-w-44"
      style={{ left: x, top: y }}
    >
      <p className="px-3 pt-1 pb-1.5 text-cap font-semibold text-fg truncate max-w-56">{nodeName}</p>
      {items.map(item => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={`${MENU_ROW} text-fg`}
          onClick={() => { item.run(); onClose(); }}
        >
          <Icon icon={item.icon} size="sm" className="text-fg-muted" />
          {item.label}
        </button>
      ))}
    </div>
  );
}
