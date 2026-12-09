import type { ButtonHTMLAttributes, Ref } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { CONTROL_BASE, PRESSED_CLASS, VARIANT_CLASS } from './Button';

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & {
  icon: LucideIcon;
  /** Required: becomes both aria-label and title. An icon-only control needs a name. */
  label: string;
  variant?: 'ghost' | 'secondary' | 'primary';
  size?: 'sm' | 'md';
  pressed?: boolean;
  badge?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

const SIZE_CLASS = {
  sm: 'w-7 h-7',
  md: 'w-8 h-8',
} as const;

export function IconButton({
  icon,
  label,
  variant = 'ghost',
  size = 'md',
  pressed,
  badge = false,
  type = 'button',
  className,
  ref,
  ...rest
}: IconButtonProps) {
  const cls = [
    CONTROL_BASE,
    pressed ? PRESSED_CLASS : VARIANT_CLASS[variant],
    SIZE_CLASS[size],
    'coarse:min-w-11 coarse:min-h-11',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      // Only when given: a caller's own aria-pressed (in rest) must survive.
      {...(pressed !== undefined && { 'aria-pressed': pressed })}
      className={cls}
    >
      <Icon icon={icon} />
      {badge && (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-accent"
        />
      )}
    </button>
  );
}
