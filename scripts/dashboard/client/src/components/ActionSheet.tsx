import type { ReactNode, ComponentType } from 'react';
import BottomSheet from './ui/BottomSheet';

// --- ActionSheet ---
// The action-list form of ui/BottomSheet: a title and subtitle pinned at the
// top, the actions in the sheet's scrolling body, and a Cancel row. It used to
// be a second hand-rolled sheet with no height cap, so a long list ran off the
// top of the screen exactly like the one LIBA-01 found in BottomSheet; now the
// cap, the drag, Escape, the portal and the focus trap are BottomSheet's.

interface ActionSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: ReactNode;
  children: ReactNode;
}

export function ActionSheet({ open, onClose, title, subtitle, children }: ActionSheetProps) {
  if (!open) return null;
  return (
    <BottomSheet
      label={title ?? 'Actions'}
      onClose={onClose}
      header={(title || subtitle) && (
        <div className="pb-3 border-b border-line">
          {title && <div className="text-note font-semibold text-fg truncate">{title}</div>}
          {subtitle && <div className="text-cap text-fg-muted mt-0.5 flex items-center gap-2 flex-wrap">{subtitle}</div>}
        </div>
      )}
    >
      {/* Rows run edge to edge, as they did before the sheet had padding. */}
      <div className="-mx-4">{children}</div>
      <button onClick={onClose} className="w-full text-center py-4 text-note text-fg-2 active:scale-[0.97] transition-transform duration-100">
        Cancel
      </button>
    </BottomSheet>
  );
}

// --- ActionSheetItem ---
// A single row button inside an ActionSheet.

interface ActionSheetItemProps {
  icon: ComponentType<{ className?: string }>;
  iconBg?: string;    // Tailwind bg class for the icon circle, e.g. 'bg-[var(--accent-subtle)]'
  iconColor?: string; // Tailwind text class for the icon, e.g. 'text-[var(--accent-primary)]'
  label: string;
  /** Extra className on the outer button (e.g. for destructive red text) */
  className?: string;
  onClick: () => void;
}

export function ActionSheetItem({
  icon: Icon,
  iconBg = 'bg-[var(--nav-hover-bg)]',
  iconColor = 'text-fg-2',
  label,
  className = '',
  onClick,
}: ActionSheetItemProps) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-4 px-4 py-[14px] border-b border-line text-note min-h-[52px] active:scale-[0.97] transition-transform duration-100 ${className}`}
    >
      <span className={`w-[34px] h-[34px] rounded-lg flex items-center justify-center flex-shrink-0 ${iconBg}`}>
        <Icon className={`w-4 h-4 ${iconColor}`} />
      </span>
      <span className="text-fg">{label}</span>
    </button>
  );
}
