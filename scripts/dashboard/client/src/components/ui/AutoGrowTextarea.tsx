import { useEffect, useRef } from 'react';

type Props = {
  value: string;
  onChange: (value: string) => void;
  /** Floor height in px (the field never renders shorter than this). */
  minHeight?: number;
  /** Ceiling for the auto-grow in px; past this the field scrolls internally. */
  maxHeight?: number;
  className?: string;
} & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'className' | 'style'>;

/**
 * A textarea that grows to fit its content (up to maxHeight, then scrolls) and
 * can still be dragged taller by the user. Grow-only: typing expands it, a manual
 * drag-taller sticks, and it never shrinks under the user. Mirrors the auto-grow
 * pattern in ChatPanel (measure scrollHeight, cap at a max).
 */
export function AutoGrowTextarea({ value, onChange, minHeight = 96, maxHeight = 400, className = '', ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = Math.min(el.scrollHeight, maxHeight);
    if (fit > el.offsetHeight) el.style.height = `${fit}px`;
  }, [value, maxHeight]);
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ minHeight }}
      className={`resize-y overflow-auto ${className}`}
      {...rest}
    />
  );
}
