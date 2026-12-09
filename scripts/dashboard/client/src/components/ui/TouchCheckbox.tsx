import { Check } from 'lucide-react';

/**
 * A checkbox whose HIT AREA is its own: 24px with a mouse, 44px on a finger
 * (DESIGN-SYSTEM.md Rules H1/H2), the drawn box 14px / 20px inside it. A native
 * `<input type="checkbox">` draws a 13px box that is also its whole hit area, and
 * wrapping it in a label does not help a finger: the label owns those pixels, so
 * the box itself stays a 13px target. Semantics stay a checkbox (`role` +
 * `aria-checked`); a surrounding `<label>` still names it and clicking the label
 * text still toggles it, because a button is a labelable element.
 */
export function TouchCheckbox({ checked, onChange, disabled, className = '', ...rest }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  id?: string;
}) {
  return (
    <button
      {...rest}
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-grid shrink-0 place-items-center rounded-md before:absolute before:inset-0 before:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 fine:h-6 fine:w-6 coarse:h-11 coarse:w-11 ${className}`}
    >
      <span
        aria-hidden="true"
        className={`grid h-3.5 w-3.5 place-items-center rounded-sm border coarse:h-5 coarse:w-5 ${
          checked ? 'border-accent bg-accent text-on-accent' : 'border-line-strong bg-bg'
        }`}
      >
        {checked && <Check className="h-3 w-3 coarse:h-4 coarse:w-4" strokeWidth={3} />}
      </span>
    </button>
  );
}
