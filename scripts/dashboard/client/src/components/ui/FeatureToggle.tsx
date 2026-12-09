import { useId } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ToggleLeft, ToggleRight } from 'lucide-react';
import { Icon } from './Icon';

/**
 * Labelled on/off row: title + description on the left, toggle glyph on the right.
 * The WHOLE ROW is the switch (design system Rule H2): on a touch screen it is at
 * least 44px tall, so the target is the row rather than a 24px glyph. Named by
 * `label`, described by `description`.
 */
export function FeatureToggle({ label, description, enabled, onToggle, icon }: {
  label: string;
  description?: string;
  enabled: boolean;
  onToggle: () => void;
  icon?: LucideIcon;
}) {
  const descId = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      aria-describedby={description ? descId : undefined}
      onClick={onToggle}
      className="w-full flex items-center justify-between gap-3 py-1 coarse:min-h-11 text-left rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <span className="min-w-0 flex items-center gap-2">
        {icon && <Icon icon={icon} size="sm" className="text-fg-2" />}
        <span className="min-w-0">
          <span className="block text-body font-medium text-fg-2">{label}</span>
          {description && <span id={descId} className="block text-xs text-fg-muted">{description}</span>}
        </span>
      </span>
      <span className="shrink-0 transition-press active:scale-95">
        {enabled ? (
          <ToggleRight aria-hidden="true" className="w-6 h-6 text-ok" />
        ) : (
          <ToggleLeft aria-hidden="true" className="w-6 h-6 text-fg-muted" />
        )}
      </span>
    </button>
  );
}
