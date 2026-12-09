import type { TerminalActivity } from '../../lib/api/terminal';
import { terminalDot, type TerminalDotKind } from './project-terminals';

// `--pt-*` is set by ProjectTerminals for its palette (app or IDE); outside it
// (the chat navigator) the app tokens apply.
const STYLE: Record<TerminalDotKind, React.CSSProperties> = {
  running: { background: 'var(--pt-accent, var(--accent-primary))' },
  idle: { background: 'var(--pt-faint, var(--text-muted))' },
  failed: { background: 'var(--pt-error, var(--status-error))' },
  stopped: { background: 'transparent', boxShadow: 'inset 0 0 0 1px var(--pt-faint, var(--text-muted))' },
};

/**
 * One terminal's status: running pulses in the accent, idle is muted, failed is
 * red with the exit code on hover, stopped is hollow. `unknown` -- the shell
 * never sent a marker -- draws nothing, because the dashboard never guesses.
 */
export default function TerminalStatusDot({ activity, className = '' }: { activity: TerminalActivity; className?: string }) {
  const dot = terminalDot(activity);
  if (!dot) return null;
  return (
    <span
      data-testid="terminal-dot"
      data-kind={dot.kind}
      title={dot.label}
      aria-label={dot.label}
      role="img"
      className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${dot.kind === 'running' ? 'animate-pulse' : ''} ${className}`}
      style={STYLE[dot.kind]}
    />
  );
}
