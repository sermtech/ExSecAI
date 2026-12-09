/**
 * Settings-page controls that the design-system primitives do not cover yet
 * (docs/design/DESIGN-SYSTEM.md sections 8-9). Candidates for `components/ui/`
 * once a second page needs them.
 *
 * WHY THE CHECKBOX IS STRETCHED OVER ITS ROW: a native checkbox is a 12-13px box,
 * and a hit area can only be measured on the element itself -- a <label> around
 * it is clickable, but `elementFromPoint` (and a finger landing on a phone's
 * text) hits the label, so the box stayed a 12x12 target. Here the real <input>
 * is absolutely positioned over the WHOLE row with `appearance: none`, so the
 * row's box IS the control's box (44px tall on a touch screen, at least 24 with
 * a mouse), and the visible box beside the text is drawn from the input's
 * `peer-checked` state. It stays a native checkbox or radio: keyboard, form
 * semantics and the label-derived accessible name are unchanged.
 */
import { Check, Trash2 } from 'lucide-react';
import { useId, useState, type ChangeEventHandler, type ReactNode } from 'react';
import { IconButton } from '../ui/IconButton';
import { Field, Input } from '../ui/Field';

export function CheckRow({
  type = 'checkbox',
  checked,
  onChange,
  name,
  value,
  disabled,
  className = '',
  children,
}: {
  type?: 'checkbox' | 'radio';
  checked: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
  name?: string;
  value?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const shape = type === 'radio' ? 'rounded-full' : 'rounded-sm';
  return (
    <label className={`relative flex items-start gap-2.5 min-h-6 py-1 coarse:min-h-11 coarse:py-3 cursor-pointer ${className}`}>
      <input
        type={type}
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        className="peer absolute inset-0 m-0 w-full h-full appearance-none bg-transparent cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      />
      <span
        aria-hidden="true"
        className={`shrink-0 mt-0.5 w-4 h-4 ${shape} border border-line-strong bg-[var(--bg-input)] flex items-center justify-center peer-checked:bg-accent peer-checked:border-accent peer-checked:*:opacity-100 peer-disabled:opacity-50`}
      >
        {type === 'radio'
          ? <span className="w-1.5 h-1.5 rounded-full bg-on-accent opacity-0" />
          : <Check className="w-3 h-3 text-on-accent opacity-0" strokeWidth={3} />}
      </span>
      <span className="min-w-0 peer-disabled:opacity-50">{children}</span>
    </label>
  );
}

/**
 * A small pill toggle (a heartbeat day, a priority, @mention). Ink stays small;
 * on a touch screen the box grows to 44x44, and the square `before:` layer makes
 * the rounded corners the control's own (WebKit hit-tests the rounded shape --
 * ui/AGENTS.md).
 */
export const PILL_TOGGLE =
  "relative before:absolute before:content-[''] before:-inset-px coarse:min-h-11 coarse:min-w-11 " +
  'border transition-press active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** A value chip with a named remove button (a file path, a keyword, a user id). */
export function RemovableChip({ children, removeLabel, onRemove, mono = true }: {
  children: ReactNode;
  removeLabel: string;
  onRemove: () => void;
  mono?: boolean;
}) {
  return (
    <span className={`inline-flex items-center gap-0.5 pl-2 rounded-md bg-[var(--nav-hover-bg)] border border-line text-xs text-fg-2 ${mono ? 'font-mono' : ''}`}>
      {children}
      <IconButton icon={Trash2} label={removeLabel} size="sm" onClick={onRemove} />
    </span>
  );
}

/** What is wrong with a typed number, or null when it is a usable value. */
function numberProblem(text: string, { min, max, integer }: { min?: number; max?: number; integer: boolean }): string | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  if (Number.isNaN(n)) return 'Enter a number';
  if (integer && !Number.isInteger(n)) return 'Whole numbers only';
  if (min !== undefined && n < min) return `Min ${min}`;
  if (max !== undefined && n > max) return `Max ${max}`;
  return null;
}

/**
 * A number setting with a range (calm redesign fix SET-13, 2026-10-27).
 *
 * The old fields refused any keystroke that made the value invalid, so typing
 * "99" into a 1-16 field left "9" with no message, and a field could not be
 * emptied to retype it. Here the user types freely: a valid value reaches the
 * form as it is typed, an out-of-range one is named inline ("Max 16") while it
 * stands, and leaving the field settles it -- an empty field goes back to the
 * form's value, an out-of-range one is clamped to the bound it crossed.
 *
 * With `label` it is a whole `Field` (label, help, error wired by id); without,
 * a bare input named by `aria-label`, with the error under it.
 */
export function NumberField({
  label, help, value, min, max, step, integer = true, disabled, onChange, widthClass = 'w-32', className, ...rest
}: {
  label?: string;
  help?: ReactNode;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  disabled?: boolean;
  onChange: (v: number) => void;
  widthClass?: string;
  className?: string;
  'aria-label'?: string;
}) {
  // null = not editing: show the form's value.
  const [draft, setDraft] = useState<string | null>(null);
  const errorId = useId();
  const text = draft ?? String(value);
  const problem = draft === null ? null : numberProblem(draft, { min, max, integer });

  const input = (
    <Input
      type="number"
      inputMode={integer ? 'numeric' : 'decimal'}
      aria-label={label ? undefined : rest['aria-label']}
      min={min}
      max={max}
      step={step}
      value={text}
      disabled={disabled}
      invalid={!label && !!problem}
      aria-describedby={!label && problem ? errorId : undefined}
      onChange={e => {
        const t = e.target.value;
        setDraft(t);
        if (t.trim() !== '' && numberProblem(t, { min, max, integer }) === null) onChange(Number(t));
      }}
      onBlur={() => {
        if (draft === null) return;
        const n = Number(draft);
        if (draft.trim() !== '' && !Number.isNaN(n)) {
          const clamped = Math.min(max ?? n, Math.max(min ?? n, integer ? Math.round(n) : n));
          if (clamped !== value) onChange(clamped);
        }
        setDraft(null);
      }}
      className={`font-mono ${className ?? ''}`}
    />
  );

  if (label) {
    return (
      <Field label={label} help={help} error={problem}>
        <div className={widthClass}>{input}</div>
      </Field>
    );
  }
  return (
    <div className={widthClass}>
      {input}
      {problem && <p id={errorId} className="text-cap text-err mt-1">{problem}</p>}
    </div>
  );
}
