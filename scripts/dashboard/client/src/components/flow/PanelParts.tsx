import { AlertTriangle, Info, Loader2 } from 'lucide-react';

/**
 * The four states every panel around the graph has: loading, an error (in the
 * server's own words), empty, and an informational note. Shared so a panel
 * cannot forget one -- a blank area reads as "nothing here" whether the request
 * is still running, failed, or really returned nothing.
 */

export function Loading({ what }: { what: string }) {
  return (
    <p role="status" className="flex items-center gap-2 p-3 text-mini text-fg-muted">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />Loading {what}...
    </p>
  );
}

export function ErrorNote({ error, what }: { error: unknown; what?: string }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <p role="alert" className="flex items-start gap-1.5 rounded-md border border-err/30 bg-err/10 p-2 text-mini leading-snug text-err">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{what ? `${what}: ` : ''}{message}</span>
    </p>
  );
}

export function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-line bg-[var(--surface-wash)] p-2.5 text-mini leading-relaxed text-fg-2">
      <Info className="mt-px h-3.5 w-3.5 shrink-0" /><span>{children}</span>
    </p>
  );
}

export function Warning({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 p-2.5 text-mini leading-relaxed text-warn">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /><span>{children}</span>
    </p>
  );
}
