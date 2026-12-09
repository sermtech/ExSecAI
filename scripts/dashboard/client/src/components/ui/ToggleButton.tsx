import { ToggleLeft, ToggleRight } from 'lucide-react';

/**
 * Inline on/off toggle with text labels, used in a card header. `label` names
 * what it toggles: five cards each had a button called only "Enabled". The
 * accessible name keeps the visible state word in it (WCAG 2.5.3, label in name).
 * 44px tall on a touch screen; no background, so the box grows invisibly.
 */
export function ToggleButton({ label, enabled, onChange, labels }: {
  label: string;
  enabled: boolean;
  onChange: () => void;
  labels: { on: string; off: string };
}) {
  const word = enabled ? labels.on : labels.off;
  return (
    <button
      type="button"
      onClick={onChange}
      aria-label={`${label}: ${word}`}
      className="flex items-center gap-2 text-body font-medium coarse:min-h-11 coarse:px-1 rounded-md transition-press active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      {enabled ? (
        <ToggleRight aria-hidden="true" className="w-6 h-6 text-ok" />
      ) : (
        <ToggleLeft aria-hidden="true" className="w-6 h-6 text-fg-muted" />
      )}
      {word}
    </button>
  );
}
