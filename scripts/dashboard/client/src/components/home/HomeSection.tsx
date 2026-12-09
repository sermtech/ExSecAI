import { useId, type ReactNode } from 'react';

/**
 * One Home section: a sentence-case heading, an optional mono count and a
 * muted aside on the right (a link or a fact), then its list.
 */
export function HomeSection({ title, count, aside, live, id, className, children }: {
  title: string;
  count?: number | null;
  aside?: ReactNode;
  /** The ONE pulsing thing on Home: only when something is actually running. */
  live?: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className={className}>
      <div className="flex items-baseline gap-2 mb-2 px-1 lg:px-0 min-w-0">
        <h2 id={headingId} className="text-body max-lg:text-note font-semibold text-fg shrink-0">{title}</h2>
        {count != null && <span className="font-mono tabular-nums text-cap text-fg-muted">{count}</span>}
        {live && (
          <span className="flex items-center gap-1.5 text-cap text-ok self-center">
            <span className="w-1.5 h-1.5 rounded-full bg-current pulse-dot" aria-hidden="true" />
            live
          </span>
        )}
        {aside && <span className="ml-auto min-w-0 truncate text-cap text-fg-muted">{aside}</span>}
      </div>
      {children}
    </section>
  );
}
