import type { ReactNode } from 'react';
import { OverflowMenu, type ListRowAction } from './OverflowMenu';

export type { ListRowAction };

/**
 * The row-with-overflow pattern (DESIGN-SYSTEM.md section 9): one primary action
 * stays visible, everything else lives behind a "..." menu.
 */
export function ListRow({
  title,
  subtitle,
  leading,
  primary,
  actions,
  onClick,
  className,
}: {
  title: string;
  subtitle?: ReactNode;
  leading?: ReactNode;
  primary?: ReactNode;
  actions?: ListRowAction[];
  onClick?: () => void;
  className?: string;
}) {
  const text = (
    <>
      <span className="block text-body text-fg truncate" title={title}>{title}</span>
      {subtitle != null && subtitle !== false && <span className="block text-cap text-fg-2 truncate">{subtitle}</span>}
    </>
  );
  const rowCls = [
    'flex items-center gap-3 min-h-12 coarse:min-h-14 px-3 border-t border-line first:border-t-0',
    className,
  ].filter(Boolean).join(' ');

  return (
    <div className={rowCls}>
      {leading}
      {onClick ? (
        <button type="button" onClick={onClick} className="min-w-0 flex-1 self-stretch text-left flex flex-col justify-center">
          {text}
        </button>
      ) : (
        <div className="min-w-0 flex-1">{text}</div>
      )}
      {primary}
      {actions && <OverflowMenu label={title} actions={actions} />}
    </div>
  );
}
