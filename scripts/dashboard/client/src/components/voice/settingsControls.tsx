import { ChevronDown, ChevronRight, Globe, Laptop, Monitor, Radio, X } from 'lucide-react';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { Button } from '../ui/Button';
import { TOUCH_HIT } from '../ui/touch';

/** A sub-heading inside a group. Sentence case and a size above the field
 *  labels: when both were small uppercase, "INPUT" and "LISTENING" read as the
 *  same level (critique 2026-10-21). */
export function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-sm text-fg font-semibold">
      {children}
    </h3>
  );
}

/**
 * Where a setting takes effect, for every one that is NOT simply shared by all
 * devices. The panel header says once that unmarked settings apply everywhere,
 * so only the exceptions carry a badge. The TEXT carries the meaning (Principle
 * 4: state is never colour alone); the tint only helps the eye.
 */
export type SettingScope = 'shared' | 'device' | 'desk' | 'lease';

const SCOPE_BADGE: Record<SettingScope, { text: string; title: string; icon: typeof Globe; tone: string }> = {
  shared: { text: 'All devices', title: 'Saved on the server; every device uses it.', icon: Globe, tone: 'text-fg-2' },
  device: { text: 'This device', title: 'Stored for this browser only.', icon: Laptop, tone: 'text-info' },
  desk: { text: 'Desk PC', title: 'Runs on the Windows PC that hosts the dashboard.', icon: Monitor, tone: 'text-warn' },
  lease: { text: 'One device at a time', title: 'Only one device listens; turning it on here takes it over.', icon: Radio, tone: 'text-info' },
};

export function ScopeBadge({ scope }: { scope: SettingScope }) {
  const b = SCOPE_BADGE[scope];
  const Icon = b.icon;
  return (
    <span
      title={b.title}
      className="inline-flex items-center gap-1 rounded-full border border-line px-1.5 py-px text-micro font-medium whitespace-nowrap text-fg-2"
    >
      {/* Only the icon takes the tone: status colours are not held to 4.5:1 as
          text in every theme, and the words already say it. */}
      <Icon className={`h-3 w-3 ${b.tone}`} aria-hidden />
      {b.text}
    </span>
  );
}

export function Hint({ children, bad }: { children: React.ReactNode; bad?: boolean }) {
  return (
    <p className={`text-micro ${bad ? 'text-err' : 'text-fg-muted'} mt-1 leading-snug`}>
      {children}
    </p>
  );
}

/** A labelled control with an optional explanation under it -- the shape every
 *  non-checkbox setting in this panel takes. */
export function Field({
  label, hint, children,
}: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="text-xs text-fg-2 mb-1.5 font-medium">
        {label}
      </div>
      {children}
      {hint && <Hint>{hint}</Hint>}
    </div>
  );
}

/**
 * One-of-N buttons. The selected one is `aria-pressed` and drawn with the
 * NEUTRAL pressed look (Button `pressed`: raised surface, firm edge), never an
 * accent fill -- a group of three used to put three accent fills on one screen
 * (SET-07, house rule C1). The row WRAPS rather than squeezing: each label stays
 * on one line, so a long option ("As it is written (notes + reply)") takes its
 * own row on a phone instead of breaking inside a 44px button.
 */
export function ToggleGroup<T extends string>({
  value, options, onChange, groupLabel, disabled,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  /**
   * Names the GROUP, for the case where two of them offer the same option
   * labels on one page -- as the composer's end-of-turn and the wake agent's
   * now do. Without it "Silence timer" is ambiguous to a screen reader and to
   * anything else addressing a control by its name.
   */
  groupLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1" role={groupLabel ? 'group' : undefined} aria-label={groupLabel}>
      {options.map((opt) => (
        <Button
          key={opt.value}
          size="sm"
          variant="secondary"
          pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          disabled={disabled}
          className="flex-1 whitespace-nowrap"
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );
}

/** A show/hide header for a group of secondary controls. `small` is the tighter
 *  variant used inside a section that already has a heading. */
export function Disclosure({
  label, open, onToggle, small,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  small?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={`${TOUCH_HIT} min-h-6 flex items-center gap-1.5 text-fg-muted hover:text-fg-2 transition-colors font-medium active:opacity-70 ${
        small ? 'text-micro' : 'text-xs'
      }`}
    >
      {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
      {label}
    </button>
  );
}

/** A removable value pill (end phrases, cue lines). The remove button is 24px
 *  with a mouse and 44px on a finger; `title` explains a disabled remove. */
export function Chip({
  text, removeLabel, onRemove, disabled, title,
}: {
  text: string;
  removeLabel: string;
  onRemove: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-[var(--bg-input)] py-0.5 pl-2.5 pr-0.5 text-xs text-fg">
      {text}
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={removeLabel}
        title={title}
        className={`${TOUCH_HIT} flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-muted hover:text-fg transition-colors disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

export function SliderField({
  label, value, min, max, step, unit, onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  // The native track draws the line; the input's own box is the hit area --
  // 24px tall with a mouse, 44px on a finger. Narrower than 28rem (a phone, or
  // a docked chat squeezing the pane) the label and value sit ABOVE a
  // full-width track: beside a 9rem label the track was 107px for 59 steps
  // (SET-08). A container query, so it follows the space the slider has.
  return (
    <div className="@container">
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 @md:grid-cols-[9rem_1fr_auto]">
      <span className="text-xs text-fg-2">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="row-start-2 col-span-2 @md:row-start-1 @md:col-span-1 @md:col-start-2 w-full min-w-0 h-6 coarse:h-11 bg-transparent accent-accent cursor-pointer"
      />
      <span className="col-start-2 row-start-1 @md:col-start-3 text-xs text-fg-muted tabular-nums text-right whitespace-nowrap">
        {value}{unit}
      </span>
    </div>
    </div>
  );
}

export function CheckboxField({
  label, checked, disabled, onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={`flex items-center gap-2 group ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <TouchCheckbox checked={checked} disabled={disabled} onChange={onChange} />
      <span className="text-xs text-fg-2 group-hover:text-fg transition-colors">
        {label}
      </span>
    </label>
  );
}
