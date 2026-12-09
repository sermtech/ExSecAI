import { Icon } from '../ui/Icon';
import { statusMeta, TONE_CLASS } from './status-word';

/**
 * A status as a small icon plus a sentence-case word in its status colour (rules
 * in `status-word.ts`). `iconOnly` keeps the word as the icon's accessible name
 * and tooltip, for a dense card.
 */
export function StatusWord({ status, label, title, className = '', iconOnly = false }: {
  status: string;
  /** Overrides the word (still sentence case by convention). */
  label?: string;
  title?: string;
  className?: string;
  iconOnly?: boolean;
}) {
  const meta = statusMeta(status);
  const word = label ?? meta.word;
  return (
    <span
      title={title ?? (iconOnly ? word : undefined)}
      className={`inline-flex items-center gap-1 whitespace-nowrap text-cap ${TONE_CLASS[meta.tone]} ${className}`}
    >
      <Icon icon={meta.icon} size="xs" label={iconOnly ? word : undefined} />
      {!iconOnly && <span>{word}</span>}
    </span>
  );
}

/**
 * The one count format beside a status word or filter label (BUILD-07):
 * "Failed 9" -- the label, a space, the number in muted mono; no parentheses.
 */
export function StatusCount({ label, count }: { label: string; count: number }) {
  return (
    <>
      {label}{' '}
      <span className="font-mono tabular-nums text-fg-muted">{count}</span>
    </>
  );
}
