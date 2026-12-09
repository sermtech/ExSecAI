/**
 * Compact "Phoenix listening..." affordance for the app header. Shows while the
 * always-on Phoenix agent is actively capturing the user's utterance, surfacing
 * the live interim transcript (server-STT partials) so the user can SEE that
 * Phoenix is hearing them. Purely presentational -- Layout owns the active/
 * interim state (phase === 'capture'/'confirm' + the bridge's sttPeek).
 */
interface PhoenixListeningIndicatorProps {
  active: boolean;
  interim: string;
}

export default function PhoenixListeningIndicator({ active, interim }: PhoenixListeningIndicatorProps) {
  if (!active) return null;
  const text = interim.trim() || 'Phoenix listening...';
  return (
    <div
      role="status"
      aria-live="polite"
      title={text}
      className="hidden sm:flex items-center gap-1.5 max-w-[220px] px-2.5 py-1 rounded-md text-xs font-medium border border-[var(--accent-primary)]/30 bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]"
    >
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--accent-primary)] animate-pulse shrink-0" />
      <span className="truncate">{text}</span>
    </div>
  );
}
