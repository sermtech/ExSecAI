import { OverflowMenu } from '../ui/OverflowMenu';
import type { FileRowAction } from './file-row-actions';

// The two renderings of a file row's ONE action list (built by
// file-row-actions.ts#fileRowActions): the right-click menu and the touch "...".

/** The right-click menu: a fixed panel at the pointer, closed by any click outside. */
export function FileContextMenu({ x, y, actions, onClose }: { x: number; y: number; actions: FileRowAction[]; onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-dropdown" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div data-file-context-menu className="fixed z-dropdown glass rounded-md shadow-lg py-1 min-w-[170px]" style={{ left: x, top: y }}>
        {actions.map(({ label, icon: Icon, onSelect, danger, separatorBefore }) => (
          <div key={label}>
            {separatorBefore && <div className="h-px bg-line my-1" />}
            <button
              onClick={() => { onSelect(); onClose(); }}
              className={`active:scale-[0.97] w-full flex items-center gap-2 px-3 py-1.5 coarse:min-h-11 text-body hover:bg-surface-2 transition-colors ${danger ? 'text-err' : 'text-fg'}`}
            >
              {Icon && <Icon className="w-3.5 h-3.5" />}
              {label}
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * The row's "..." -- shown only on a touch screen (`fine:hidden`): a mouse
 * already has right-click and keeps a clean row. The wrapper swallows the
 * events a row listens for, because the menu is portalled and React bubbles
 * portal events through the component tree: without it, tapping an item would
 * also click (navigate / expand) the row, and Escape would reach its keydown.
 * `dense`: inside a row carrying `data-touch-dense` (the file tree), so the
 * trigger keeps desktop size on touch (ui/touch.ts DENSE_HIT).
 */
export function FileRowOverflow({ name, actions, dense = false }: { name: string; actions: FileRowAction[]; dense?: boolean }) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <span
      data-row-overflow
      className="fine:hidden shrink-0 flex"
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={stop}
      onContextMenu={stop}
      draggable={false}
      onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      <OverflowMenu label={name} actions={actions} dense={dense} />
    </span>
  );
}
