import { StatusWord } from '../flow/StatusWord';
import { modeLabel } from './ralph-ui';

/** A loop's status: icon + sentence-case word (calm redesign). `label` overrides the word. */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <StatusWord status={status} label={label} />;
}

/** Every mode is the same neutral chip; the word carries the meaning. */
export function ModeBadge({ mode }: { mode: string }) {
  return (
    <span className="inline-flex items-center text-mini font-medium px-1.5 py-0.5 rounded-full bg-surface-2 text-fg-2 whitespace-nowrap">
      {modeLabel(mode)}
    </span>
  );
}

/** The agent is an id, so plain muted mono text rather than a chip. */
export function AgentBadge({ agent }: { agent: string }) {
  return <span className="font-mono text-mini text-fg-muted">{agent}</span>;
}
