import { MoreVertical, type LucideIcon } from 'lucide-react';
import { DropdownMenu } from '../DropdownMenu';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import { DENSE_HIT } from './touch';

export interface ListRowAction {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

// 32px with a mouse, 44px on a finger. The one definition of a menu row --
// exported so a hand-built DropdownMenu panel (a picker, not an action list)
// uses the same row instead of copying it.
export const MENU_ROW =
  'flex w-full items-center gap-2 px-3 min-h-8 coarse:min-h-11 text-body text-left ' +
  'hover:bg-[var(--nav-hover-bg)] transition-colors active:opacity-70 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * The "..." overflow of the row-with-overflow pattern (DESIGN-SYSTEM.md section 9):
 * a named IconButton opening a DropdownMenu of actions. `label` names the ITEM the
 * actions act on; the trigger reads "More actions for <label>" and the menu
 * "Actions for <label>". Renders nothing when there are no actions.
 * Placement is DropdownMenu's: clamped inside the viewport with a mouse, a
 * bottom sheet on a finger (TASKS-03, BUILD-03, LIBB-02).
 * `dense`: the trigger keeps its desktop size on touch (DENSE_HIT); only for a
 * row carrying `data-touch-dense` under an owner ruling in ui/AGENTS.md. Its box
 * is a full 24px (Rule H1 needs no spacing exception, which a 20px trigger
 * failed on /files at 430px) and `-my-0.5` keeps it from heightening the row.
 */
export function OverflowMenu({
  label,
  actions,
  panelClassName = 'w-44',
  size = 'md',
  icon = MoreVertical,
  dense = false,
}: {
  label: string;
  actions: ListRowAction[];
  panelClassName?: string;
  size?: 'sm' | 'md';
  icon?: LucideIcon;
  dense?: boolean;
}) {
  if (actions.length === 0) return null;
  return (
    <DropdownMenu
      title={`Actions for ${label}`}
      panelClassName={panelClassName}
      trigger={dense
        ? (
          <button
            type="button"
            aria-label={`More actions for ${label}`}
            title={`More actions for ${label}`}
            className={`${DENSE_HIT} grid place-items-center w-6 h-6 -my-0.5 rounded-md text-fg-muted hover:bg-[var(--nav-hover-bg)] hover:text-fg-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
          >
            <Icon icon={icon} size="sm" />
          </button>
        )
        : <IconButton icon={icon} label={`More actions for ${label}`} size={size} />}
    >
      {close => actions.map(a => (
        <button
          key={a.label}
          type="button"
          disabled={a.disabled}
          onClick={() => { a.onSelect(); close(); }}
          className={`${MENU_ROW} ${a.danger ? 'text-err' : 'text-fg'}`}
        >
          {a.icon && <Icon icon={a.icon} />}
          <span className="truncate">{a.label}</span>
        </button>
      ))}
    </DropdownMenu>
  );
}
