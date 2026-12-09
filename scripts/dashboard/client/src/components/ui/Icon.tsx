import type { LucideIcon } from 'lucide-react';

export type IconSize = 'xs' | 'sm' | 'md' | 'lg' | 'auto';

// 'auto' is 16 with a mouse and 20 with a finger (design system section 5).
const SIZE_CLASS: Record<IconSize, string> = {
  xs: 'w-3 h-3',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
  auto: 'w-4 h-4 coarse:w-5 coarse:h-5',
};

export interface IconProps {
  icon: LucideIcon;
  size?: IconSize;
  /** Accessible name. Omit for a decorative icon (hidden from assistive technology). */
  label?: string;
  className?: string;
}

export function Icon({ icon: Glyph, size = 'auto', label, className }: IconProps) {
  const cls = ['shrink-0', SIZE_CLASS[size], className].filter(Boolean).join(' ');
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  return <Glyph className={cls} strokeWidth={size === 'lg' ? 1.75 : 2} {...a11y} />;
}
