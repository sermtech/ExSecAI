import { ArrowLeft, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

/**
 * The way back after a chat link opened a chat IN PLACE (no split view: a phone,
 * or a docked/floating panel). It names the chat the link was in -- "Back to
 * Chief" for a Chief chat -- and sits at the foot of the panel beside the chat
 * notices, within thumb reach and clear of the crowded header. ChatPanel decides
 * when it shows (`backTo`); a split view keeps both chats on screen and needs none.
 */
export function BackToChat({ label, onBack, onDismiss }: { label: string; onBack: () => void; onDismiss: () => void }) {
  return (
    <div className="flex items-center gap-2 px-3 py-1 border-t border-line text-sm">
      <Button size="sm" variant="ghost" onClick={onBack}>
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        {`Back to ${label}`}
      </Button>
      <span className="flex-1" />
      <IconButton icon={X} size="sm" label="Dismiss back link" onClick={onDismiss} />
    </div>
  );
}
