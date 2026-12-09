import { X } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

/**
 * The line under the chat that offers to discard the chat the header's New left
 * behind. It replaced a toast (2026-11-08): the toast region sits under the app
 * header, so whenever the panel was full width it covered the chat header -- the
 * chat switcher and the menu -- for 7s, then 6s more for Undo. This line takes
 * its own row at the bottom of the chat column and covers nothing; ChatPanel
 * decides when it ends (`offerDiscardOf`).
 */
export function PreviousChatOffer({ title, discarded, onDiscard, onUndo, onKeep }: {
  title: string;
  discarded: boolean;
  onDiscard: () => void;
  onUndo: () => void;
  onKeep: () => void;
}) {
  return (
    <div
      role="status"
      aria-label="Previous chat"
      className="flex items-center gap-2 px-3 py-1 border-t border-line text-sm text-fg-muted"
    >
      <span className="flex-1 min-w-0 truncate">
        {discarded ? `Discarded "${title}"` : `Previous chat "${title}" kept`}
      </span>
      {discarded ? (
        <Button size="sm" variant="ghost" onClick={onUndo}>Undo</Button>
      ) : (
        <>
          <Button size="sm" variant="ghost" onClick={onDiscard}>Discard it</Button>
          <IconButton icon={X} size="sm" label="Keep previous chat" onClick={onKeep} />
        </>
      )}
    </div>
  );
}
