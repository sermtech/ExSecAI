import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Loader2, type LucideIcon } from 'lucide-react';
import { Icon } from './Icon';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  iconEnd?: LucideIcon;
  loading?: boolean;
  fullWidth?: boolean;
  /** A toggle: sets aria-pressed, and when true swaps the variant for the pressed look. */
  pressed?: boolean;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
};

// Shared with IconButton so the two cannot drift. The before: layer is the
// WebKit hit-test fix (ui/AGENTS.md): a bordered rounded control loses its
// corner pixels unless a square border-box layer makes them its own.
export const CONTROL_BASE =
  'relative inline-flex items-center justify-center rounded-md border font-medium select-none ' +
  "before:absolute before:content-[''] before:-inset-px " +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'transition-press active:scale-[0.97] ' +
  'disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100';

export const VARIANT_CLASS = {
  primary: 'bg-accent text-on-accent border-transparent hover:bg-[var(--accent-primary-hover)]',
  secondary: 'bg-surface text-fg border-line-strong hover:border-[var(--border-focus)]',
  ghost: 'text-fg-2 border-transparent hover:text-fg hover:bg-[var(--nav-hover-bg)]',
  danger: 'text-err border-err/45 hover:bg-err/10',
} as const;

// The ON state of a toggle, shared with IconButton so the two read the same.
// Neutral since the calm redesign (2026-10-27): the accent is reserved for the
// one primary action on a screen, so a pressed toggle reads as a raised
// surface with a firm edge (plus aria-pressed), not as a second accent.
export const PRESSED_CLASS = 'bg-surface-2 text-fg border-line-strong';

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5',
  md: 'h-8 px-3',
  lg: 'h-10 px-4',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  iconEnd,
  loading = false,
  fullWidth = false,
  pressed,
  type = 'button',
  disabled,
  className,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const cls = [
    CONTROL_BASE,
    pressed ? PRESSED_CLASS : VARIANT_CLASS[variant],
    SIZE_CLASS[size],
    'gap-1.5 text-body coarse:min-h-11 coarse:text-note',
    fullWidth && 'w-full justify-center',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const lead = loading ? Loader2 : icon;
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading ? true : undefined}
      // Only when given: a caller's own aria-pressed (in rest) must survive.
      {...(pressed !== undefined && { 'aria-pressed': pressed })}
      className={cls}
    >
      {lead && <Icon icon={lead} className={loading ? 'animate-spin' : undefined} />}
      {children}
      {iconEnd && <Icon icon={iconEnd} />}
    </button>
  );
}
