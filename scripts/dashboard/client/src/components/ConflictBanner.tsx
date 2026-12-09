import { AlertTriangle } from 'lucide-react';

/**
 * "Something else changed this file while you were editing."
 *
 * Two surfaces raise that and a user should not have to learn it twice, so
 * they are drawn from here: the Workflows poll noticing the server's copy
 * moved (`RemoteChangedNotice`), and a save the server REFUSED because the
 * file moved underneath it (`FileViewerPanel`). The mechanics differ, but what
 * the user is being told and asked does not -- your edits are safe, and you
 * pick.
 *
 * Only the frame differs, which is why it is the caller's: a card sits inside
 * a column and wants a rounded box, a panel banner spans one and wants a
 * single bottom rule.
 */
export default function ConflictBanner({ className = '', message, takeTheirs, keepMine }: {
  /** Frame classes -- border width, rounding, spacing. */
  className?: string;
  message: string;
  /** Discard the draft and adopt what is on disk. */
  takeTheirs: { label: string; onClick: () => void };
  /** Keep the draft; the wording says what that costs on each surface. */
  keepMine: { label: string; onClick: () => void };
}) {
  return (
    <div
      role="status"
      className={`flex items-center gap-2.5 px-3 py-2 text-cap
                  border-warn/30 bg-warn/10 ${className}`}
    >
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-warn" />
      <span className="flex-1 text-fg-2">{message}</span>
      <button
        onClick={takeTheirs.onClick}
        className="px-2 py-1 rounded-md text-mini font-medium bg-surface border border-line hover:bg-surface-2
                   text-fg transition-colors active:scale-[0.97]"
      >
        {takeTheirs.label}
      </button>
      <button
        onClick={keepMine.onClick}
        className="px-2 py-1 rounded-md text-mini font-medium text-fg-2
                   hover:text-fg hover:bg-surface-2 transition-colors active:scale-[0.97]"
      >
        {keepMine.label}
      </button>
    </div>
  );
}
